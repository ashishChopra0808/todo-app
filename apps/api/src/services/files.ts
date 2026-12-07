import { and, eq, inArray, isNull } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import { AUDIO, RETENTION_DAYS, type AudioDto, type AudioMime, type FileDto } from '@todo/shared';
import type { Db } from '../db/client';
import { files } from '../db/schema';
import { AppError } from '../lib/errors';
import { newId } from '../lib/ids';
import { VOICE_OUTPUT, type AudioConverter } from './audio-convert';
import type { DailyLimits } from './daily-limits';
import type { Storage } from './storage';

type FileRow = typeof files.$inferSelect;
export type AudioKind = 'task_audio' | 'comment_audio';

/**
 * The real type, from the file's first bytes (never trust the browser's label):
 * WebM/Matroska 1A 45 DF A3 · MP4 "ftyp" at offset 4 · Ogg "OggS".
 */
export function sniffAudio(buf: Buffer): AudioMime | null {
  if (buf.length < 12) return null;
  if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) return 'audio/webm';
  if (buf.toString('latin1', 4, 8) === 'ftyp') return 'audio/mp4';
  if (buf.toString('latin1', 0, 4) === 'OggS') return 'audio/ogg';
  return null;
}

const EXT: Record<AudioMime, string> = {
  'audio/webm': 'webm',
  'audio/mp4': 'm4a',
  'audio/ogg': 'ogg',
};

/**
 * Converted recordings get their own key ending, so the backfill can tell them from originals
 * (Safari's originals are .m4a too).
 */
export const CONVERTED_SUFFIX = `-v1.${VOICE_OUTPUT.ext}`;
export const convertedKey = (ownerId: string, fileId: string) =>
  `audio/${ownerId}/${fileId}${CONVERTED_SUFFIX}`;

/**
 * Recordings never change once stored (a new recording gets a new key), so the browser may keep
 * what it downloaded while the same link is in use instead of fetching it again on every replay.
 */
export const AUDIO_CACHE_CONTROL = 'private, max-age=86400, immutable';

const tooLong = () =>
  new AppError('validation_failed', 'Recordings can be up to 2 minutes', {
    fields: { durationMs: 'too_long' },
  });

export function createFileService(
  db: Db,
  storage: Storage,
  limits: DailyLimits,
  opts: { converter?: AudioConverter; log?: FastifyBaseLogger } = {},
) {
  // Batches lookups made in the same turn of the event loop into one query.
  let pending: Map<string, Array<(f: FileRow | null, err?: unknown) => void>> | null = null;
  function loadFile(id: string): Promise<FileRow | null> {
    return new Promise((resolve, reject) => {
      if (!pending) {
        const batch = (pending = new Map());
        setImmediate(() => {
          pending = null;
          db.select()
            .from(files)
            .where(and(inArray(files.id, [...batch.keys()]), isNull(files.deletedAt)))
            .then(
              (rows) => {
                const byId = new Map(rows.map((r) => [r.id, r]));
                for (const [k, waiters] of batch) for (const w of waiters) w(byId.get(k) ?? null);
              },
              (err: unknown) => {
                for (const waiters of batch.values()) for (const w of waiters) w(null, err);
              },
            );
        });
      }
      const waiters = pending.get(id) ?? [];
      waiters.push((f, err) => (err ? reject(err) : resolve(f)));
      pending.set(id, waiters);
    });
  }

  return {
    async uploadAudio(
      ownerId: string,
      kind: AudioKind,
      buf: Buffer,
      durationMs: number | null,
    ): Promise<FileDto> {
      if (buf.length > AUDIO.maxBytes)
        throw new AppError('file_too_large', 'Recordings must be 5 MB or smaller');
      const mime = sniffAudio(buf);
      if (!mime) throw new AppError('unsupported_file', 'This is not a supported recording');
      // The browser measures the length; it's capped here too (the recorder stops at 2 min).
      if (durationMs !== null && (durationMs < 0 || durationMs > AUDIO.maxMs + 2_000))
        throw tooLong();
      await limits.consume('voiceUploads', ownerId);
      const id = newId();

      // Small, seekable AAC for every browser (see audio-convert.ts). If that isn't possible,
      // the recording is kept as uploaded, exactly as before: an upload never fails for this.
      const converted = opts.converter
        ? await opts.converter.convert(buf, mime)
        : ({ ok: false, reason: 'disabled' } as const);
      if (!converted.ok && converted.reason !== 'disabled')
        opts.log?.warn(
          { fileId: id, mime, sizeBytes: buf.length, reason: converted.reason },
          'recording kept as uploaded (not converted)',
        );
      const stored = converted.ok
        ? {
            key: convertedKey(ownerId, id),
            body: converted.audio.body,
            mime: converted.audio.mime,
            // Measured from the audio itself, which the browser's figure can't be trusted for.
            durationMs: converted.audio.durationMs,
          }
        : {
            key: `audio/${ownerId}/${id}.${EXT[mime]}`,
            body: buf,
            mime,
            durationMs: durationMs === null ? null : Math.round(durationMs),
          };
      if (stored.durationMs !== null && stored.durationMs > AUDIO.maxMs + 2_000) throw tooLong();

      await storage.put(stored.key, stored.body, stored.mime, {
        cacheControl: AUDIO_CACHE_CONTROL,
      });
      await db.insert(files).values({
        id,
        ownerId,
        kind,
        storageKey: stored.key,
        mimeType: stored.mime,
        sizeBytes: stored.body.length,
        durationMs: stored.durationMs,
        status: 'ready',
      });
      return {
        id,
        kind,
        mimeType: stored.mime,
        sizeBytes: stored.body.length,
        durationMs: stored.durationMs,
      };
    },

    /**
     * A recording the user uploaded and may now attach (to a task or a comment).
     * Someone else's file id, or a file of the wrong kind, is refused.
     */
    async claimable(ownerId: string, fileId: string, kind: AudioKind): Promise<FileRow> {
      const f = await db.query.files.findFirst({
        where: and(eq(files.id, fileId), eq(files.ownerId, ownerId), isNull(files.deletedAt)),
      });
      if (!f || f.kind !== kind)
        throw new AppError('validation_failed', 'Recording not found', {
          fields: { audioFileId: 'invalid' },
        });
      return f;
    },

    /**
     * The player's data. Callers must already have checked the viewer can see the task/comment.
     * Lookups asked for together (a list of tasks or comments) go to the database as one query.
     */
    async audioDto(fileId: string | null): Promise<AudioDto | null> {
      if (!fileId) return null;
      const f = await loadFile(fileId);
      if (!f) return null;
      return {
        id: f.id,
        url: await storage.signedUrl(f.storageKey),
        mimeType: f.mimeType,
        durationMs: f.durationMs,
      };
    },

    /** Hidden with its task/comment; purged with the 180-day rule. */
    async hide(fileId: string | null) {
      if (!fileId) return;
      await db
        .update(files)
        .set({
          deletedAt: new Date(),
          purgeAfter: new Date(Date.now() + RETENTION_DAYS * 864e5),
        })
        .where(and(eq(files.id, fileId), isNull(files.deletedAt)));
    },
  };
}
export type FileService = ReturnType<typeof createFileService>;

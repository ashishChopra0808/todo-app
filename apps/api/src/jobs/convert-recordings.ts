import { and, desc, eq, inArray, isNull, notLike } from 'drizzle-orm';
import type { Db } from '../db/client';
import { files } from '../db/schema';
import type { AudioConverter } from '../services/audio-convert';
import { AUDIO_CACHE_CONTROL, CONVERTED_SUFFIX, sniffAudio } from '../services/files';
import type { Storage } from '../services/storage';

export interface ConvertSummary {
  converted: number;
  failed: number;
  missing: number;
  bytesBefore: number;
  bytesAfter: number;
}

/**
 * One-time: converts recordings uploaded before conversion existed (see audio-convert.ts).
 * Newest first, one at a time, so it can run next to live traffic and be stopped and re-run:
 * converted files are recognised by their key and skipped.
 *
 * The originals are kept unless `deleteOriginals` is set, so nothing is lost if a converted
 * file turns out wrong. Re-running with `deleteOriginals` doesn't find them again (their rows
 * already point at the converted file); delete the old keys by hand if wanted.
 */
export async function convertExistingRecordings(opts: {
  db: Db;
  storage: Storage;
  converter: AudioConverter;
  deleteOriginals?: boolean;
  dryRun?: boolean;
  limit?: number;
  onProgress?: (line: string) => void;
}): Promise<ConvertSummary & { pending: number }> {
  const { db, storage, converter } = opts;
  const say = opts.onProgress ?? (() => undefined);
  const where = and(
    inArray(files.kind, ['task_audio', 'comment_audio']),
    isNull(files.deletedAt),
    notLike(files.storageKey, `%${CONVERTED_SUFFIX}`),
  );
  const rows = await db
    .select({ id: files.id, storageKey: files.storageKey, sizeBytes: files.sizeBytes })
    .from(files)
    .where(where)
    .orderBy(desc(files.createdAt))
    .limit(opts.limit ?? 100_000);

  const sum: ConvertSummary = {
    converted: 0,
    failed: 0,
    missing: 0,
    bytesBefore: 0,
    bytesAfter: 0,
  };
  if (opts.dryRun) return { ...sum, pending: rows.length };

  for (const [i, row] of rows.entries()) {
    const tag = `[${i + 1}/${rows.length}] ${row.id}`;
    const body = await storage.get(row.storageKey);
    const mime = body && sniffAudio(body);
    if (!body || !mime) {
      sum.missing++;
      say(`${tag} skipped: file missing or not a recording`);
      continue;
    }
    const r = await converter.convert(body, mime);
    if (!r.ok) {
      sum.failed++;
      say(`${tag} kept as is: ${r.reason}`);
      if (r.reason === 'ffmpeg_missing' || r.reason === 'disabled') break;
      continue;
    }
    const key = row.storageKey.replace(/\.[^./]+$/, '') + CONVERTED_SUFFIX;
    await storage.put(key, r.audio.body, r.audio.mime, { cacheControl: AUDIO_CACHE_CONTROL });
    // Only if the row still points at the file we read (nothing changed it meanwhile).
    const updated = await db
      .update(files)
      .set({
        storageKey: key,
        mimeType: r.audio.mime,
        sizeBytes: r.audio.body.length,
        durationMs: r.audio.durationMs,
      })
      .where(and(eq(files.id, row.id), eq(files.storageKey, row.storageKey)))
      .returning({ id: files.id });
    if (!updated.length) {
      await storage.remove(key).catch(() => undefined);
      say(`${tag} skipped: changed while converting`);
      continue;
    }
    if (opts.deleteOriginals) await storage.remove(row.storageKey).catch(() => undefined);
    sum.converted++;
    sum.bytesBefore += body.length;
    sum.bytesAfter += r.audio.body.length;
    say(
      `${tag} ${Math.round(body.length / 1024)} KB → ${Math.round(r.audio.body.length / 1024)} KB`,
    );
  }
  return { ...sum, pending: rows.length - sum.converted };
}

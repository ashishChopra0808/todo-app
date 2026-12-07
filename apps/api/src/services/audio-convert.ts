import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AUDIO, type AudioMime } from '@todo/shared';

/**
 * Recordings as browsers make them play badly on phones:
 * - Chrome/Android WebM has no duration and no seek index, so the player can't show the length
 *   and dragging the slider (or resuming) downloads the file again from the start.
 * - Safari's MP4 is fragmented, and some iPhones can't play WebM at all.
 * - Browsers record at ~128 kbps, four times what speech needs.
 *
 * So every upload is converted once to the same small format every browser plays and can seek:
 * AAC in MP4 (.m4a), mono, 40 kbps, index at the front ("faststart") so playback starts on the
 * first bytes. Two minutes ≈ 600 KB, down from ~1.9 MB.
 */
export const VOICE_OUTPUT = {
  mime: 'audio/mp4' as const,
  ext: 'm4a',
  bitrate: '40k',
  rate: '24000',
};

export interface ConvertedAudio {
  body: Buffer;
  mime: typeof VOICE_OUTPUT.mime;
  /** Measured from the converted file, so it no longer relies on the browser's figure. */
  durationMs: number;
}

/** Why a file was kept as uploaded (for logs; never contains user data). */
export type NotConverted = 'disabled' | 'ffmpeg_missing' | 'timeout' | 'decode_failed' | 'no_audio';

export type ConvertResult =
  { ok: true; audio: ConvertedAudio } | { ok: false; reason: NotConverted };

export interface AudioConverter {
  convert(input: Buffer, mime: AudioMime): Promise<ConvertResult>;
}

/** ffmpeg's demuxer for each sniffed type. Forcing it means ffmpeg never guesses from content. */
const DEMUXER: Record<AudioMime, string> = {
  'audio/webm': 'matroska',
  'audio/mp4': 'mov',
  'audio/ogg': 'ogg',
};
const IN_EXT: Record<AudioMime, string> = {
  'audio/webm': 'webm',
  'audio/mp4': 'mp4',
  'audio/ogg': 'ogg',
};

/** A 2-minute recording converts in about a second; anything slower is stuck or hostile. */
const TIMEOUT_MS = 30_000;
/** Conversions at once per process, so a burst of uploads can't take every CPU. */
const MAX_PARALLEL = 2;
/** Hard stop a little past the 2-minute limit (ffmpeg -t, in seconds). */
const MAX_SECONDS = Math.ceil(AUDIO.maxMs / 1000) + 5;

function run(cmd: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      cmd,
      args,
      { timeout: TIMEOUT_MS, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024, windowsHide: true },
      (err, stdout) => (err ? reject(err) : resolve(stdout)),
    );
  });
}

export function ffmpegArgs(inPath: string, mime: AudioMime, outPath: string): string[] {
  return [
    '-hide_banner',
    '-nostdin',
    '-loglevel',
    'error',
    // Only local files: a crafted file can't make ffmpeg open URLs or other inputs.
    '-protocol_whitelist',
    'file',
    '-f',
    DEMUXER[mime],
    '-i',
    inPath,
    '-map',
    '0:a:0',
    '-vn',
    '-sn',
    '-dn',
    '-map_metadata',
    '-1',
    '-t',
    String(MAX_SECONDS),
    '-ac',
    '1',
    '-ar',
    VOICE_OUTPUT.rate,
    '-c:a',
    'aac',
    '-b:a',
    VOICE_OUTPUT.bitrate,
    '-threads',
    '1',
    '-movflags',
    '+faststart',
    '-f',
    'mp4',
    '-y',
    outPath,
  ];
}

export function createAudioConverter(opts: {
  enabled: boolean;
  ffmpegPath: string;
  ffprobePath: string;
}): AudioConverter {
  let active = 0;
  const queue: Array<() => void> = [];
  const acquire = () =>
    active < MAX_PARALLEL
      ? (active++, Promise.resolve())
      : new Promise<void>((r) => queue.push(() => (active++, r())));
  const release = () => {
    active--;
    queue.shift()?.();
  };

  async function durationOf(path: string): Promise<number | null> {
    try {
      const out = await run(opts.ffprobePath, [
        '-v',
        'error',
        '-show_entries',
        'format=duration',
        '-of',
        'default=noprint_wrappers=1:nokey=1',
        path,
      ]);
      const s = Number(out.trim());
      return Number.isFinite(s) && s > 0 ? Math.round(s * 1000) : null;
    } catch {
      return null;
    }
  }

  return {
    async convert(input, mime) {
      if (!opts.enabled) return { ok: false, reason: 'disabled' };
      await acquire();
      const dir = await mkdtemp(join(tmpdir(), 'todo-audio-'));
      try {
        const inPath = join(dir, `in.${IN_EXT[mime]}`);
        const outPath = join(dir, `out.${VOICE_OUTPUT.ext}`);
        await writeFile(inPath, input);
        await run(opts.ffmpegPath, ffmpegArgs(inPath, mime, outPath));
        const body = await readFile(outPath);
        const durationMs = await durationOf(outPath);
        // No audio decoded (e.g. a file that only starts like a recording): keep the original.
        if (body.length < 100 || durationMs === null) return { ok: false, reason: 'no_audio' };
        return { ok: true, audio: { body, mime: VOICE_OUTPUT.mime, durationMs } };
      } catch (err) {
        const e = err as NodeJS.ErrnoException & { killed?: boolean };
        const reason =
          e.code === 'ENOENT' ? 'ffmpeg_missing' : e.killed ? 'timeout' : 'decode_failed';
        return { ok: false, reason };
      } finally {
        release();
        await rm(dir, { recursive: true, force: true }).catch(() => undefined);
      }
    },
  };
}

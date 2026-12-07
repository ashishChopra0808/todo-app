import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Whether ffmpeg is installed. CI installs it, so there the conversion tests always run. */
export const hasFfmpeg = (() => {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    execFileSync('ffprobe', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();
export const skipWithoutFfmpeg = !hasFfmpeg && !process.env.CI;

/**
 * A recording made the way Chrome's MediaRecorder makes one: stereo Opus at 128 kbps in a "live"
 * WebM, with no duration and no seek index.
 */
export function chromeStyleWebm(seconds: number): Buffer {
  const out = join(mkdtempSync(join(tmpdir(), 'todo-rec-')), 'rec.webm');
  execFileSync('ffmpeg', [
    ...['-hide_banner', '-loglevel', 'error', '-y'],
    ...['-f', 'lavfi', '-i', `sine=frequency=300:duration=${seconds}`],
    ...['-ac', '2', '-c:a', 'libopus', '-b:a', '128k'],
    ...['-f', 'webm', '-live', '1', '-cluster_time_limit', '1000', out],
  ]);
  return readFileSync(out);
}

/** ffprobe's view of a file: codec, channels and duration in ms (null when unknown). */
export function probe(buf: Buffer) {
  const p = join(mkdtempSync(join(tmpdir(), 'todo-probe-')), 'f');
  writeFileSync(p, buf);
  const out = execFileSync('ffprobe', [
    ...['-v', 'error', '-select_streams', 'a:0'],
    ...['-show_entries', 'stream=codec_name,channels:format=duration'],
    ...['-of', 'json', p],
  ]).toString();
  const j = JSON.parse(out) as {
    streams: Array<{ codec_name: string; channels: number }>;
    format: { duration?: string };
  };
  const d = Number(j.format.duration);
  return {
    codec: j.streams[0]?.codec_name,
    channels: j.streams[0]?.channels,
    durationMs: Number.isFinite(d) ? Math.round(d * 1000) : null,
  };
}

/** MP4 that can start playing from its first bytes: the index (moov) comes before the audio. */
export const isFaststart = (buf: Buffer) => {
  const moov = buf.indexOf('moov');
  const mdat = buf.indexOf('mdat');
  return buf.toString('latin1', 4, 8) === 'ftyp' && moov > 0 && moov < mdat;
};

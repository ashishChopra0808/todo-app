import { describe, expect, it } from 'vitest';
import { createAudioConverter, ffmpegArgs } from '../src/services/audio-convert';
import { chromeStyleWebm, isFaststart, probe, skipWithoutFfmpeg } from './recordings';

const converter = (over: Partial<Parameters<typeof createAudioConverter>[0]> = {}) =>
  createAudioConverter({ enabled: true, ffmpegPath: 'ffmpeg', ffprobePath: 'ffprobe', ...over });

describe('recording conversion', () => {
  it('never lets ffmpeg guess the format or open anything but the local file', () => {
    const args = ffmpegArgs('/tmp/in.webm', 'audio/webm', '/tmp/out.m4a');
    expect(args.join(' ')).toContain('-protocol_whitelist file -f matroska -i /tmp/in.webm');
    expect(ffmpegArgs('/i', 'audio/mp4', '/o')).toContain('mov');
    expect(ffmpegArgs('/i', 'audio/ogg', '/o')).toContain('ogg');
    expect(args).toContain('+faststart');
  });

  it('reports why a file was kept as uploaded', async () => {
    const buf = Buffer.alloc(100);
    expect(await converter({ enabled: false }).convert(buf, 'audio/webm')).toEqual({
      ok: false,
      reason: 'disabled',
    });
    expect(
      await converter({ ffmpegPath: 'no-such-ffmpeg-here' }).convert(buf, 'audio/webm'),
    ).toEqual({ ok: false, reason: 'ffmpeg_missing' });
  });

  it.skipIf(skipWithoutFfmpeg)(
    'turns a Chrome recording into small, seekable mono AAC with a known length',
    async () => {
      const webm = chromeStyleWebm(20);
      expect(probe(webm).durationMs).toBeNull(); // the bug: the player can't tell the length

      const r = await converter().convert(webm, 'audio/webm');
      if (!r.ok) throw new Error(r.reason);
      expect(r.audio.mime).toBe('audio/mp4');
      expect(isFaststart(r.audio.body)).toBe(true);
      expect(probe(r.audio.body)).toMatchObject({ codec: 'aac', channels: 1 });
      expect(Math.abs(r.audio.durationMs - 20_000)).toBeLessThan(150);
      // 40 kbps instead of ~128: well under half the size.
      expect(r.audio.body.length).toBeLessThan(webm.length / 2);
    },
  );

  it.skipIf(skipWithoutFfmpeg)('refuses bytes that only look like a recording', async () => {
    const fake = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(2000, 7)]);
    expect(await converter().convert(fake, 'audio/webm')).toEqual({
      ok: false,
      reason: 'decode_failed',
    });
  });
});

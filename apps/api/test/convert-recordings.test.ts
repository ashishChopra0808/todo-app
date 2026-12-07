import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { files } from '../src/db/schema';
import { convertExistingRecordings } from '../src/jobs/convert-recordings';
import { createAudioConverter } from '../src/services/audio-convert';
import { CONVERTED_SUFFIX } from '../src/services/files';
import { signUpWithEmail, useApp, type Client } from './helpers';
import { chromeStyleWebm, isFaststart, skipWithoutFfmpeg } from './recordings';

// Uploads are stored as they come, as they were before conversion existed.
const ctx = useApp({ AUDIO_CONVERT: 'false' });

async function upload(c: Client, buf: Buffer) {
  const b = '----todotest';
  const body = Buffer.concat([
    Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="kind"\r\n\r\ntask_audio\r\n`),
    Buffer.from(
      `--${b}\r\nContent-Disposition: form-data; name="file"; filename="rec"\r\nContent-Type: audio/webm\r\n\r\n`,
    ),
    buf,
    Buffer.from(`\r\n--${b}--\r\n`),
  ]);
  const res = await c.post('/api/v1/files', body, {
    'content-type': `multipart/form-data; boundary=${b}`,
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json() as { id: string; mimeType: string };
}

describe('converting existing recordings', () => {
  it.skipIf(skipWithoutFfmpeg)(
    'converts old recordings once, keeps the originals, and skips what it cannot read',
    async () => {
      const asha = await signUpWithEmail(ctx);
      const real = await upload(asha, chromeStyleWebm(5));
      expect(real.mimeType).toBe('audio/webm');
      const fake = await upload(
        asha,
        Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(2000, 7)]),
      );
      const before = (await ctx.deps.db.query.files.findFirst({ where: eq(files.id, real.id) }))!;

      const run = (dryRun = false) =>
        convertExistingRecordings({
          db: ctx.deps.db,
          storage: ctx.deps.storage,
          converter: createAudioConverter({
            enabled: true,
            ffmpegPath: 'ffmpeg',
            ffprobePath: 'ffprobe',
          }),
          dryRun,
        });

      expect(await run(true)).toMatchObject({ pending: 2, converted: 0 });
      expect(await run()).toMatchObject({ converted: 1, failed: 1, pending: 1 });

      const after = (await ctx.deps.db.query.files.findFirst({ where: eq(files.id, real.id) }))!;
      expect(after).toMatchObject({ mimeType: 'audio/mp4' });
      expect(after.storageKey.endsWith(CONVERTED_SUFFIX)).toBe(true);
      expect(Math.abs(after.durationMs! - 5000)).toBeLessThan(150);
      expect(isFaststart((await ctx.deps.storage.get(after.storageKey))!)).toBe(true);
      // The original is still there, untouched.
      expect(await ctx.deps.storage.get(before.storageKey)).not.toBeNull();
      // The undecodable one stays as it was.
      const f = await ctx.deps.db.query.files.findFirst({ where: eq(files.id, fake.id) });
      expect(f!.mimeType).toBe('audio/webm');

      // A second run only retries the undecodable file.
      expect(await run(true)).toMatchObject({ pending: 1 });
    },
  );
});

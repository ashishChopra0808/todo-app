import { S3Client, GetObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { describe, expect, it } from 'vitest';
import { stableSigning } from '../src/services/storage';

const s3 = new S3Client({
  region: 'auto',
  endpoint: 'https://acct.r2.cloudflarestorage.com',
  forcePathStyle: true,
  credentials: { accessKeyId: 'k', secretAccessKey: 's' },
});
const sign = (now: number) =>
  getSignedUrl(
    s3,
    new GetObjectCommand({ Bucket: 'b', Key: 'audio/u/f.webm' }),
    stableSigning(900, now),
  );

describe('signed playback links', () => {
  const t0 = Date.UTC(2026, 11, 4, 10, 0, 0);

  it('are identical within a 5-minute window, so reloading a screen keeps the player going', async () => {
    expect(await sign(t0 + 1_000)).toBe(await sign(t0 + 299_000));
    expect(await sign(t0 + 299_000)).not.toBe(await sign(t0 + 300_000));
  });

  it('always last at least the asked time, and at most 5 minutes more', () => {
    for (const offset of [0, 1_000, 299_999]) {
      const { signingDate, expiresIn } = stableSigning(900, t0 + offset);
      const expires = signingDate!.getTime() + expiresIn * 1000;
      expect(expires - (t0 + offset)).toBeGreaterThanOrEqual(900_000);
      expect(expires - (t0 + offset)).toBeLessThanOrEqual(1_200_000);
    }
  });

  it('keep 7-day links (data export) within the S3 limit', () => {
    expect(stableSigning(7 * 24 * 3600)).toEqual({ expiresIn: 7 * 24 * 3600 });
  });
});

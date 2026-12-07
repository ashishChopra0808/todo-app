import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { createHmac } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, normalize } from 'node:path';
import type { Config } from '../config';
import { safeEqual } from '../lib/crypto';

/** Files are private. Reads go through signed URLs that expire (default 15 minutes). */
export interface Storage {
  put(
    key: string,
    body: Buffer,
    contentType: string,
    opts?: { cacheControl?: string },
  ): Promise<void>;
  /** The file's bytes, or null if it doesn't exist. */
  get(key: string): Promise<Buffer | null>;
  remove(key: string): Promise<void>;
  signedUrl(key: string, ttlSeconds?: number): Promise<string>;
}

const DEFAULT_TTL = 15 * 60;
const BUCKET_SECONDS = 5 * 60;
const MAX_PRESIGN_SECONDS = 7 * 24 * 60 * 60; // the S3 (SigV4) limit

/**
 * The same link for the same file for 5 minutes at a time: signed as of the start of the current
 * 5-minute window, and valid for `ttl` seconds after the end of it. Reloading a screen then
 * doesn't hand the player a new link (which would restart it), and the browser can reuse what it
 * already downloaded. Every link still lasts at least `ttl`, and at most `ttl` + 5 minutes.
 */
export function stableSigning(ttl: number, now = Date.now()) {
  if (ttl + BUCKET_SECONDS > MAX_PRESIGN_SECONDS) return { expiresIn: ttl };
  const start = Math.floor(now / (BUCKET_SECONDS * 1000)) * BUCKET_SECONDS * 1000;
  return { signingDate: new Date(start), expiresIn: ttl + BUCKET_SECONDS };
}

export function createStorage(
  config: Config,
): Storage & { readLocal?: (token: string) => Promise<{ body: Buffer; key: string } | null> } {
  if (config.STORAGE_DRIVER === 's3') {
    const s3 = new S3Client({
      region: config.S3_REGION,
      endpoint: config.S3_ENDPOINT,
      forcePathStyle: true,
      credentials: {
        accessKeyId: config.S3_ACCESS_KEY_ID ?? '',
        secretAccessKey: config.S3_SECRET_ACCESS_KEY ?? '',
      },
    });
    const Bucket = config.S3_BUCKET;
    return {
      async put(key, body, contentType, opts) {
        await s3.send(
          new PutObjectCommand({
            Bucket,
            Key: key,
            Body: body,
            ContentType: contentType,
            ...(opts?.cacheControl ? { CacheControl: opts.cacheControl } : {}),
          }),
        );
      },
      async get(key) {
        try {
          const res = await s3.send(new GetObjectCommand({ Bucket, Key: key }));
          return res.Body ? Buffer.from(await res.Body.transformToByteArray()) : null;
        } catch (err) {
          if ((err as { name?: string }).name === 'NoSuchKey') return null;
          throw err;
        }
      },
      async remove(key) {
        await s3.send(new DeleteObjectCommand({ Bucket, Key: key }));
      },
      signedUrl(key, ttl = DEFAULT_TTL) {
        return getSignedUrl(s3, new GetObjectCommand({ Bucket, Key: key }), stableSigning(ttl));
      },
    };
  }

  // Local driver (dev/test): files on disk, served by /api/v1/files/local/:token with an HMAC token.
  const root = config.LOCAL_STORAGE_DIR;
  const pathFor = (key: string) => {
    const p = normalize(join(root, key));
    if (!p.startsWith(normalize(root))) throw new Error('invalid key');
    return p;
  };
  const sign = (payload: string) =>
    createHmac('sha256', config.BETTER_AUTH_SECRET).update(payload).digest('base64url');
  return {
    async put(key, body) {
      const p = pathFor(key);
      await mkdir(dirname(p), { recursive: true });
      await writeFile(p, body);
    },
    async get(key) {
      try {
        return await readFile(pathFor(key));
      } catch {
        return null;
      }
    },
    async remove(key) {
      await rm(pathFor(key), { force: true });
    },
    async signedUrl(key, ttl = DEFAULT_TTL) {
      const payload = Buffer.from(JSON.stringify({ k: key, e: Date.now() + ttl * 1000 })).toString(
        'base64url',
      );
      return `/api/v1/files/local/${payload}.${sign(payload)}`;
    },
    async readLocal(token) {
      const [payload, sig] = token.split('.');
      if (!payload || !sig || !safeEqual(sig, sign(payload))) return null;
      const { k, e } = JSON.parse(Buffer.from(payload, 'base64url').toString()) as {
        k: string;
        e: number;
      };
      if (Date.now() > e) return null;
      try {
        return { key: k, body: await readFile(pathFor(k)) };
      } catch {
        return null;
      }
    },
  };
}

import { generateKeyPairSync, sign } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createAccessVerifier } from './cf-access';
import {
  base32Decode,
  base32Encode,
  newBackupCodes,
  normaliseBackupCode,
  otpauthUrl,
  totpCode,
  verifyTotp,
} from './totp';

// RFC 6238 appendix B: the SHA-1 secret is the ASCII string "12345678901234567890".
const RFC_SECRET = base32Encode(Buffer.from('12345678901234567890'));

describe('TOTP', () => {
  it('matches the RFC 6238 test vectors (last 6 digits)', () => {
    const cases: Array<[number, string]> = [
      [59, '287082'],
      [1111111109, '081804'],
      [1111111111, '050471'],
      [1234567890, '005924'],
      [2000000000, '279037'],
    ];
    for (const [seconds, code] of cases)
      expect(totpCode(RFC_SECRET, Math.floor(seconds / 30))).toBe(code);
  });

  it('base32 round-trips', () => {
    const buf = Buffer.from([0, 1, 2, 250, 251, 252, 253, 254, 255, 9]);
    expect(base32Decode(base32Encode(buf))).toEqual(buf);
  });

  it('accepts one step of clock drift, refuses reuse and garbage', () => {
    const now = 1_800_000_000_000;
    const step = Math.floor(now / 30_000);
    expect(verifyTotp(RFC_SECRET, totpCode(RFC_SECRET, step), { now })).toBe(step);
    expect(verifyTotp(RFC_SECRET, totpCode(RFC_SECRET, step - 1), { now })).toBe(step - 1);
    expect(verifyTotp(RFC_SECRET, totpCode(RFC_SECRET, step - 2), { now })).toBeNull();
    expect(verifyTotp(RFC_SECRET, totpCode(RFC_SECRET, step), { now, lastStep: step })).toBeNull();
    expect(verifyTotp(RFC_SECRET, 'abcdef', { now })).toBeNull();
  });

  it('builds an otpauth link and readable backup codes', () => {
    expect(otpauthUrl({ issuer: 'ToDo admin', account: 'a@b.c', secret: 'ABC' })).toBe(
      'otpauth://totp/ToDo%20admin%3Aa%40b.c?secret=ABC&issuer=ToDo+admin&algorithm=SHA1&digits=6&period=30',
    );
    const codes = newBackupCodes(10);
    expect(new Set(codes).size).toBe(10);
    for (const c of codes) expect(c).toMatch(/^[a-z2-9]{4}-[a-z2-9]{4}$/);
    expect(normaliseBackupCode('K7WQ3MZP')).toBe('k7wq-3mzp');
  });
});

describe('Cloudflare Access token check', () => {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'k1', kty: 'RSA' };
  const team = 'myteam.cloudflareaccess.com';
  const now = 1_800_000_000_000;
  const token = (claims: Record<string, unknown>, kid = 'k1') => {
    const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const head = enc({ alg: 'RS256', kid, typ: 'JWT' });
    const body = enc({
      aud: ['aud-tag'],
      iss: `https://${team}`,
      exp: now / 1000 + 600,
      email: 'Owner@Example.com',
      ...claims,
    });
    const sig = sign('RSA-SHA256', Buffer.from(`${head}.${body}`), privateKey).toString(
      'base64url',
    );
    return `${head}.${body}.${sig}`;
  };
  const verifier = createAccessVerifier({
    teamDomain: team,
    aud: 'aud-tag',
    fetchKeys: async () => [jwk],
    now: () => now,
  });

  it('accepts a valid token and returns the email', async () => {
    expect(await verifier(token({}))).toBe('owner@example.com');
  });

  it('refuses wrong audience, issuer, expired, unknown key, tampered or missing tokens', async () => {
    expect(await verifier(token({ aud: ['other'] }))).toBeNull();
    expect(await verifier(token({ iss: 'https://evil.example' }))).toBeNull();
    expect(await verifier(token({ exp: now / 1000 - 1 }))).toBeNull();
    expect(await verifier(token({}, 'k2'))).toBeNull();
    const t = token({});
    const [h, , s] = t.split('.');
    const forged = Buffer.from(
      JSON.stringify({
        aud: ['aud-tag'],
        iss: `https://${team}`,
        exp: now / 1000 + 600,
        email: 'x@y.z',
      }),
    ).toString('base64url');
    expect(await verifier(`${h}.${forged}.${s}`)).toBeNull();
    expect(await verifier(undefined)).toBeNull();
    expect(await verifier('a.b')).toBeNull();
  });
});

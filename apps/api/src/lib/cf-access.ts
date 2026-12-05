import { createPublicKey, verify, type JsonWebKeyInput, type KeyObject } from 'node:crypto';

type JsonWebKey = JsonWebKeyInput['key'];

/**
 * Verifies Cloudflare Access tokens (the Cf-Access-Jwt-Assertion header Access adds to every
 * request it lets through). Checks the RS256 signature against the team's published keys,
 * the audience tag, the issuer and the expiry. Returns the signed-in email, or null.
 */

export interface AccessVerifierOptions {
  teamDomain: string;
  aud: string;
  /** Injected in tests. */
  fetchKeys?: () => Promise<JsonWebKey[]>;
  now?: () => number;
}

type Jwk = JsonWebKey & { kid?: string; kty?: string };

const b64url = (s: string) => Buffer.from(s, 'base64url');

export function createAccessVerifier(opts: AccessVerifierOptions) {
  const team = opts.teamDomain.replace(/^https?:\/\//, '').replace(/\/$/, '');
  const issuer = `https://${team}`;
  const fetchKeys =
    opts.fetchKeys ??
    (async () => {
      const res = await fetch(`${issuer}/cdn-cgi/access/certs`);
      if (!res.ok) throw new Error(`Access certs: ${res.status}`);
      return ((await res.json()) as { keys: JsonWebKey[] }).keys;
    });
  const now = opts.now ?? Date.now;

  let keys = new Map<string, KeyObject>();
  let fetchedAt = 0;

  async function keyFor(kid: string): Promise<KeyObject | undefined> {
    const stale = now() - fetchedAt > 60 * 60 * 1000;
    // Refetch when the cache is old, or for an unknown key id (rotation) at most once a minute.
    if (stale || (!keys.has(kid) && now() - fetchedAt > 60 * 1000)) {
      const list = (await fetchKeys()) as Jwk[];
      keys = new Map(
        list
          .filter((k) => k.kid && k.kty === 'RSA')
          .map((k) => [k.kid!, createPublicKey({ key: k, format: 'jwk' })]),
      );
      fetchedAt = now();
    }
    return keys.get(kid);
  }

  return async function verifyAccessToken(token: string | undefined): Promise<string | null> {
    if (!token || token.length > 8192) return null;
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const [h, p, sig] = parts as [string, string, string];
    let header: { alg?: string; kid?: string };
    let payload: {
      aud?: string | string[];
      iss?: string;
      exp?: number;
      nbf?: number;
      email?: string;
    };
    try {
      header = JSON.parse(b64url(h).toString('utf8'));
      payload = JSON.parse(b64url(p).toString('utf8'));
    } catch {
      return null;
    }
    if (header.alg !== 'RS256' || !header.kid) return null;
    let key: KeyObject | undefined;
    try {
      key = await keyFor(header.kid);
    } catch {
      return null;
    }
    if (!key) return null;
    const ok = verify('RSA-SHA256', Buffer.from(`${h}.${p}`), key, b64url(sig));
    if (!ok) return null;
    const auds = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
    if (!auds.includes(opts.aud)) return null;
    if (payload.iss !== issuer) return null;
    const t = now() / 1000;
    if (typeof payload.exp !== 'number' || payload.exp < t) return null;
    if (typeof payload.nbf === 'number' && payload.nbf > t + 60) return null;
    return typeof payload.email === 'string' ? payload.email.toLowerCase() : null;
  };
}
export type AccessVerifier = ReturnType<typeof createAccessVerifier>;

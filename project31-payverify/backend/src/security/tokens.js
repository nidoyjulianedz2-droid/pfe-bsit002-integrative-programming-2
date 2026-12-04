// Short-lived signed access tokens (JWT compact form, HS256 only).
// Purpose: integrity and expiry of the caller's identity and role claim. Tokens are not encrypted,
// so they carry no personal data beyond an opaque user id and role.
import crypto from 'node:crypto';

const b64url = (buf) => Buffer.from(buf).toString('base64url');
const HEADER = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
export const ISSUER = 'payverify-api';
export const AUDIENCE = 'payverify-web';

export class TokenError extends Error {
  constructor(code) { super(code); this.code = code; }
}

export function signToken({ sub, role }, key, ttlSeconds, now = Date.now()) {
  const iat = Math.floor(now / 1000);
  const payload = { sub, role, iss: ISSUER, aud: AUDIENCE, iat, exp: iat + ttlSeconds, jti: crypto.randomUUID() };
  const body = `${HEADER}.${b64url(JSON.stringify(payload))}`;
  const sig = crypto.createHmac('sha256', key).update(body).digest('base64url');
  return { token: `${body}.${sig}`, expiresAt: new Date(payload.exp * 1000).toISOString(), jti: payload.jti };
}

export function verifyToken(token, key, now = Date.now(), skewSeconds = 30) {
  const parts = String(token || '').split('.');
  if (parts.length !== 3) throw new TokenError('TOKEN_MALFORMED');
  const [h, p, s] = parts;
  let header, payload;
  try {
    header = JSON.parse(Buffer.from(h, 'base64url').toString('utf8'));
    payload = JSON.parse(Buffer.from(p, 'base64url').toString('utf8'));
  } catch {
    throw new TokenError('TOKEN_MALFORMED');
  }
  // Reject "alg: none" and algorithm-confusion attempts: only HS256 is accepted.
  if (!header || header.alg !== 'HS256') throw new TokenError('TOKEN_INVALID');
  const expected = crypto.createHmac('sha256', key).update(`${h}.${p}`).digest();
  const given = Buffer.from(s, 'base64url');
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) {
    throw new TokenError('TOKEN_INVALID');
  }
  const nowSec = Math.floor(now / 1000);
  if (payload.iss !== ISSUER || payload.aud !== AUDIENCE) throw new TokenError('TOKEN_INVALID');
  if (typeof payload.exp !== 'number' || nowSec > payload.exp + skewSeconds) throw new TokenError('TOKEN_EXPIRED');
  if (typeof payload.iat !== 'number' || payload.iat > nowSec + skewSeconds) throw new TokenError('TOKEN_INVALID');
  return payload;
}

// Message authentication for outbound status notifications (API -> notification service).
// Signature = HMAC-SHA256(key, "<timestamp>.<raw body>"), sent as "v1=<hex>".
// The receiver rejects: bad/missing signature (altered message), timestamps outside the
// tolerance window (replayed message), and processes each eventId at most once.
import crypto from 'node:crypto';

export const SIGNATURE_HEADER = 'x-pv-signature';
export const TIMESTAMP_HEADER = 'x-pv-timestamp';
export const EVENT_HEADER = 'x-pv-event-id';

export function signBody(rawBody, key, timestampSec = Math.floor(Date.now() / 1000)) {
  const mac = crypto.createHmac('sha256', key).update(`${timestampSec}.${rawBody}`).digest('hex');
  return { timestamp: String(timestampSec), signature: `v1=${mac}` };
}

export function verifySignedBody({ rawBody, timestamp, signature }, key, { nowSec = Math.floor(Date.now() / 1000), toleranceSec = 300 } = {}) {
  if (!timestamp || !signature) return { ok: false, reason: 'SIGNATURE_MISSING' };
  const ts = Number(timestamp);
  if (!Number.isInteger(ts)) return { ok: false, reason: 'TIMESTAMP_INVALID' };
  if (Math.abs(nowSec - ts) > toleranceSec) return { ok: false, reason: 'TIMESTAMP_OUT_OF_WINDOW' };
  const expected = Buffer.from(signBody(rawBody, key, ts).signature);
  const given = Buffer.from(String(signature));
  if (expected.length !== given.length || !crypto.timingSafeEqual(expected, given)) {
    return { ok: false, reason: 'SIGNATURE_MISMATCH' };
  }
  return { ok: true };
}

// Protection of the payment reference at rest.
//  - fingerprint(): keyed HMAC-SHA256 of the normalized reference. Lets the service detect duplicates
//    without comparing plaintext and without a plain hash that could be brute-forced offline.
//  - encrypt()/decrypt(): AES-256-GCM (authenticated encryption). Only an assigned verifier needs the
//    full reference, so it is decrypted only on that request path. Tampered ciphertext fails to decrypt.
//  - Stored format: v1.<keyId>.<iv b64url>.<tag b64url>.<ciphertext b64url>
import crypto from 'node:crypto';

export function normalizeReference(raw) {
  return String(raw ?? '').trim().toUpperCase();
}

export function fingerprint(reference, fingerprintKey) {
  return crypto.createHmac('sha256', fingerprintKey).update(normalizeReference(reference)).digest('hex');
}

export function last4(reference) {
  return normalizeReference(reference).slice(-4);
}

export function encryptReference(reference, keyRing, aad) {
  const key = keyRing.keys.get(keyRing.activeId);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(aad));
  const ct = Buffer.concat([cipher.update(normalizeReference(reference), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return ['v1', keyRing.activeId, iv.toString('base64url'), tag.toString('base64url'), ct.toString('base64url')].join('.');
}

export function decryptReference(stored, keyRing, aad) {
  const [ver, keyId, ivB, tagB, ctB] = String(stored).split('.');
  if (ver !== 'v1') throw new Error('Unsupported ciphertext version');
  const key = keyRing.keys.get(keyId);
  if (!key) throw new Error('Unknown encryption key id');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivB, 'base64url'));
  decipher.setAAD(Buffer.from(aad));
  decipher.setAuthTag(Buffer.from(tagB, 'base64url'));
  return Buffer.concat([decipher.update(Buffer.from(ctB, 'base64url')), decipher.final()]).toString('utf8');
}

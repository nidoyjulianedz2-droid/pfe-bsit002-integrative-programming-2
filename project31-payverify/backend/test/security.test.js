// Security tests: authentication (AU-*), authorization (AZ-*), cryptographic controls (CR-*),
// message authentication (MS-*), and safe logging / data minimization (DM-*).
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { startHarness, rnd } from './helpers.js';
import { signToken, verifyToken } from '../src/security/tokens.js';
import { encryptReference, decryptReference, fingerprint } from '../src/security/reference-protection.js';
import { signBody, verifySignedBody } from '../src/security/message-signing.js';
import { hashPassword, verifyPassword } from '../src/security/passwords.js';
import { loadConfig } from '../src/config.js';

describe('Authentication', () => {
  let h;
  before(async () => { h = await startHarness(); });
  after(() => h.close());

  test('AU-01 valid login returns a short-lived bearer token', async () => {
    const r = await h.call('POST', '/api/v1/auth/login', { body: { username: 'student1', password: h.password } });
    assert.equal(r.status, 200);
    assert.equal(r.body.tokenType, 'Bearer');
    assert.equal(r.body.user.role, 'STUDENT');
    assert.ok(Date.parse(r.body.expiresAt) - Date.now() <= 900_000 + 1000);
  });

  test('AU-02 wrong password and unknown user return the same generic 401', async () => {
    const a = await h.call('POST', '/api/v1/auth/login', { body: { username: 'student1', password: 'wrong-password' } }); // scan:allow deliberately wrong value
    const b = await h.call('POST', '/api/v1/auth/login', { body: { username: 'nobody', password: 'wrong-password' } }); // scan:allow deliberately wrong value
    assert.equal(a.status, 401);
    assert.equal(b.status, 401);
    assert.equal(a.body.error.message, b.body.error.message);
  });

  test('AU-03 missing token -> 401 UNAUTHENTICATED', async () => {
    const r = await h.call('GET', '/api/v1/submissions');
    assert.equal(r.status, 401);
    assert.equal(r.body.error.code, 'UNAUTHENTICATED');
  });

  test('AU-04 altered token (payload role changed to STAFF) -> 401', async () => {
    const t = await h.login('student1');
    const [hd, p, s] = t.split('.');
    const claims = JSON.parse(Buffer.from(p, 'base64url').toString());
    claims.role = 'STAFF';
    const forged = `${hd}.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.${s}`;
    const r = await h.call('GET', '/api/v1/alerts', { token: forged });
    assert.equal(r.status, 401);
  });

  test('AU-05 expired token -> 401 TOKEN_EXPIRED', async () => {
    const user = h.ctx.db.prepare(`SELECT id, role FROM users WHERE username='student1'`).get();
    const { token } = signToken({ sub: user.id, role: user.role }, h.ctx.cfg.tokenSigningKey, 60, Date.now() - 3600_000);
    const r = await h.call('GET', '/api/v1/submissions', { token });
    assert.equal(r.status, 401);
    assert.equal(r.body.error.code, 'TOKEN_EXPIRED');
  });

  test('AU-06 token signed with a different (invalid) key -> 401', async () => {
    const user = h.ctx.db.prepare(`SELECT id, role FROM users WHERE username='student1'`).get();
    const { token } = signToken({ sub: user.id, role: user.role }, crypto.randomBytes(32), 600);
    const r = await h.call('GET', '/api/v1/submissions', { token });
    assert.equal(r.status, 401);
  });

  test('AU-07 "alg: none" token -> 401', async () => {
    const user = h.ctx.db.prepare(`SELECT id FROM users WHERE username='staff1'`).get();
    const hd = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
    const p = Buffer.from(JSON.stringify({ sub: user.id, role: 'STAFF', iss: 'payverify-api', aud: 'payverify-web', iat: 1, exp: 9999999999 })).toString('base64url');
    const r = await h.call('GET', '/api/v1/alerts', { token: `${hd}.${p}.` });
    assert.equal(r.status, 401);
  });

  test('AU-08 logout revokes the token', async () => {
    const t = await h.login('student2');
    assert.equal((await h.call('POST', '/api/v1/auth/logout', { token: t })).status, 204);
    assert.equal((await h.call('GET', '/api/v1/me', { token: t })).status, 401);
  });

  test('AU-09 deactivated account is refused even with an unexpired token', async () => {
    const t = await h.login('verifier2');
    h.ctx.db.prepare(`UPDATE users SET active=0 WHERE username='verifier2'`).run();
    const r = await h.call('GET', '/api/v1/queue', { token: t });
    h.ctx.db.prepare(`UPDATE users SET active=1 WHERE username='verifier2'`).run();
    assert.equal(r.status, 401);
  });
});

describe('Authorization (role-based, server-side)', () => {
  let h, s1, s2, v1, v2, st;
  before(async () => {
    h = await startHarness();
    [s1, s2, v1, v2, st] = await Promise.all(['student1', 'student2', 'verifier1', 'verifier2', 'staff1'].map((u) => h.login(u)));
  });
  after(() => h.close());

  test('AZ-01 student cannot read the verifier queue -> 403', async () => {
    assert.equal((await h.call('GET', '/api/v1/queue', { token: s1 })).status, 403);
  });
  test('AZ-02 verifier cannot submit a payment reference -> 403', async () => {
    assert.equal((await h.submit(v1)).status, 403);
  });
  test('AZ-03 student and verifier cannot use staff endpoints -> 403', async () => {
    assert.equal((await h.call('GET', '/api/v1/alerts', { token: s1 })).status, 403);
    assert.equal((await h.call('GET', '/api/v1/notifications/dead-letters', { token: v1 })).status, 403);
    assert.equal((await h.call('GET', '/api/v1/metrics', { token: v1 })).status, 403);
  });
  test("AZ-04 student cannot read another student's submission -> 404 (no existence leak)", async () => {
    const c = await h.submit(s1);
    const r = await h.call('GET', `/api/v1/submissions/${c.body.id}`, { token: s2 });
    assert.equal(r.status, 404);
  });
  test('AZ-05 verifier cannot view or decide an item assigned to another verifier -> 403', async () => {
    const c = await h.submit(s1);
    h.assign();
    const inV1 = (await h.call('GET', '/api/v1/queue', { token: v1 })).body.items.some((i) => i.id === c.body.id);
    const other = inV1 ? v2 : v1;
    assert.equal((await h.call('GET', `/api/v1/queue/${c.body.id}`, { token: other })).status, 403);
    const d = await h.call('POST', `/api/v1/queue/${c.body.id}/decision`, { token: other, body: { decision: 'VERIFY', version: 2 } });
    assert.equal(d.status, 403);
    assert.equal(d.body.error.code, 'NOT_ASSIGNEE');
  });
  test('AZ-06 staff cannot submit on behalf of a student -> 403', async () => {
    assert.equal((await h.submit(st)).status, 403);
  });
});

describe('Cryptographic controls (unit)', () => {
  const ring = { activeId: 'k1', keys: new Map([['k1', crypto.randomBytes(32)]]) };

  test('CR-01 AES-256-GCM round trip of the reference', () => {
    const ct = encryptReference('gc-12345678', ring, 'sub-1');
    assert.ok(!ct.includes('GC-12345678'));
    assert.equal(decryptReference(ct, ring, 'sub-1'), 'GC-12345678');
  });
  test('CR-02 altered ciphertext fails authentication', () => {
    const ct = encryptReference('GC-12345678', ring, 'sub-1').split('.');
    const body = Buffer.from(ct[4], 'base64url');
    body[0] ^= 0x01;
    ct[4] = body.toString('base64url');
    assert.throws(() => decryptReference(ct.join('.'), ring, 'sub-1'));
  });
  test('CR-03 ciphertext moved to another record (different AAD) fails', () => {
    const ct = encryptReference('GC-12345678', ring, 'sub-1');
    assert.throws(() => decryptReference(ct, ring, 'sub-2'));
  });
  test('CR-04 key rotation: records under the old key still decrypt; new records use the new key', () => {
    const oldCt = encryptReference('GC-11112222', ring, 'a');
    const rotated = { activeId: 'k2', keys: new Map([['k2', crypto.randomBytes(32)], ['k1', ring.keys.get('k1')]]) };
    assert.equal(decryptReference(oldCt, rotated, 'a'), 'GC-11112222');
    assert.equal(encryptReference('GC-33334444', rotated, 'b').split('.')[1], 'k2');
  });
  test('CR-05 fingerprint is keyed: same reference + different key gives a different value', () => {
    assert.equal(fingerprint('gc-1234 5678'.replace(' ', ''), Buffer.alloc(32, 1)), fingerprint('GC-12345678', Buffer.alloc(32, 1)));
    assert.notEqual(fingerprint('GC-12345678', Buffer.alloc(32, 1)), fingerprint('GC-12345678', Buffer.alloc(32, 2)));
  });
  test('CR-06 passwords are stored as salted scrypt hashes', () => {
    const a = hashPassword('correct horse');
    const b = hashPassword('correct horse');
    assert.notEqual(a, b);
    assert.ok(verifyPassword('correct horse', a));
    assert.ok(!verifyPassword('wrong', a));
  });
  test('CR-07 service refuses to start with a placeholder or short secret', () => {
    const base = { TOKEN_SIGNING_KEY: rnd(), REF_ENCRYPTION_KEYS: `k1:${rnd()}`, REF_FINGERPRINT_KEY: rnd(), NOTIFY_SIGNING_KEY: rnd() };
    assert.doesNotThrow(() => loadConfig(base));
    assert.throws(() => loadConfig({ ...base, TOKEN_SIGNING_KEY: 'CHANGE_ME' }), /TOKEN_SIGNING_KEY/);
    assert.throws(() => loadConfig({ ...base, NOTIFY_SIGNING_KEY: Buffer.alloc(8).toString('base64') }), /NOTIFY_SIGNING_KEY/);
    assert.throws(() => loadConfig({ ...base, REF_ENCRYPTION_KEYS: 'k1:short' }), /32 bytes/);
    assert.throws(() => loadConfig({ ...base, NODE_ENV: 'production' }), /TLS_CERT_FILE/);
  });
  test('CR-08 token verification rejects wrong audience', () => {
    const key = crypto.randomBytes(32);
    const { token } = signToken({ sub: 'x', role: 'STUDENT' }, key, 60);
    const [hd, p] = token.split('.');
    const claims = JSON.parse(Buffer.from(p, 'base64url'));
    claims.aud = 'other-app';
    const p2 = Buffer.from(JSON.stringify(claims)).toString('base64url');
    const sig = crypto.createHmac('sha256', key).update(`${hd}.${p2}`).digest('base64url');
    assert.throws(() => verifyToken(`${hd}.${p2}.${sig}`, key), /TOKEN_INVALID/);
  });
});

describe('Message authentication of notifications', () => {
  let h;
  before(async () => { h = await startHarness(); });
  after(() => h.close());
  const url = () => h.ctx.cfg.notify.url;
  const body = JSON.stringify({ eventId: crypto.randomUUID(), submissionId: 'x', status: 'VERIFIED', recipientChannel: 'EMAIL_SIM' });

  test('MS-01 correctly signed message is accepted', async () => {
    const { timestamp, signature } = signBody(body, h.ctx.cfg.notify.signingKey);
    const r = await fetch(url(), { method: 'POST', headers: { 'x-pv-timestamp': timestamp, 'x-pv-signature': signature }, body });
    assert.equal(r.status, 202);
  });
  test('MS-02 altered message body is rejected (SIGNATURE_MISMATCH)', async () => {
    const { timestamp, signature } = signBody(body, h.ctx.cfg.notify.signingKey);
    const r = await fetch(url(), { method: 'POST', headers: { 'x-pv-timestamp': timestamp, 'x-pv-signature': signature }, body: body.replace('VERIFIED', 'REJECTED') });
    assert.equal(r.status, 401);
    assert.equal((await r.json()).error, 'SIGNATURE_MISMATCH');
  });
  test('MS-03 replayed message with an old timestamp is rejected (TIMESTAMP_OUT_OF_WINDOW)', async () => {
    const old = Math.floor(Date.now() / 1000) - 3600;
    const { timestamp, signature } = signBody(body, h.ctx.cfg.notify.signingKey, old);
    const r = await fetch(url(), { method: 'POST', headers: { 'x-pv-timestamp': timestamp, 'x-pv-signature': signature }, body });
    assert.equal(r.status, 401);
    assert.equal((await r.json()).error, 'TIMESTAMP_OUT_OF_WINDOW');
  });
  test('MS-04 message signed with the wrong key is rejected', async () => {
    const { timestamp, signature } = signBody(body, crypto.randomBytes(32));
    const r = await fetch(url(), { method: 'POST', headers: { 'x-pv-timestamp': timestamp, 'x-pv-signature': signature }, body });
    assert.equal(r.status, 401);
  });
  test('MS-05 duplicate delivery of the same eventId is processed once', async () => {
    const b = JSON.stringify({ eventId: crypto.randomUUID(), submissionId: 'y', status: 'VERIFIED', recipientChannel: 'EMAIL_SIM' });
    const send = () => { const s = signBody(b, h.ctx.cfg.notify.signingKey); return fetch(url(), { method: 'POST', headers: { 'x-pv-timestamp': s.timestamp, 'x-pv-signature': s.signature }, body: b }); };
    assert.equal((await send()).status, 202);
    const second = await send();
    assert.equal(second.status, 200);
    assert.equal((await second.json()).duplicate, true);
  });
  test('MS-06 verifySignedBody rejects a missing signature', () => {
    assert.equal(verifySignedBody({ rawBody: '{}', timestamp: null, signature: null }, Buffer.alloc(32)).reason, 'SIGNATURE_MISSING');
  });
});

describe('Data minimization and safe logging', () => {
  let h, s1, v1, v2;
  before(async () => {
    h = await startHarness();
    [s1, v1, v2] = await Promise.all(['student1', 'verifier1', 'verifier2'].map((u) => h.login(u)));
  });
  after(() => h.close());

  test('DM-01 full reference, password and tokens never appear in logs; reference is encrypted at rest', async () => {
    const body = h.submission({ reference: 'MAYA-55667788-ZX' });
    const c = await h.submit(s1, body);
    h.assign();
    const owner = (await h.call('GET', '/api/v1/queue', { token: v1 })).body.items.some((i) => i.id === c.body.id) ? v1 : v2;
    await h.call('GET', `/api/v1/queue/${c.body.id}`, { token: owner });
    const all = h.logs.join('\n');
    assert.ok(!all.includes('MAYA-55667788-ZX'), 'full reference not logged');
    assert.ok(!all.includes(h.password), 'password not logged');
    assert.ok(!all.includes(s1), 'token not logged');
    const row = h.ctx.db.prepare('SELECT ref_ciphertext FROM submissions WHERE id=?').get(c.body.id);
    assert.ok(!row.ref_ciphertext.includes('MAYA-55667788-ZX'));
  });

  test('DM-02 student responses never include ciphertext, fingerprint, verifier id or full reference', async () => {
    const c = await h.submit(s1, h.submission({ reference: 'BDO-99887766' }));
    const text = JSON.stringify(c.body);
    for (const leak of ['BDO-99887766', 'ref_ciphertext', 'fingerprint', 'assignedTo', 'studentId']) assert.ok(!text.includes(leak), leak);
  });

  test('DM-03 unexpected server error returns a generic message with a correlation id only', async () => {
    const orig = h.ctx.db.prepare;
    const r = await (async () => {
      h.ctx.db.prepare = () => { throw new Error('SQLITE internal detail /var/secret/path'); };
      try { return await h.call('GET', '/api/v1/me', { token: s1 }); } finally { h.ctx.db.prepare = orig; }
    })();
    assert.equal(r.status, 500);
    assert.equal(r.body.error.code, 'INTERNAL_ERROR');
    assert.ok(!r.text.includes('SQLITE'));
    assert.ok(r.body.error.correlationId);
  });
});

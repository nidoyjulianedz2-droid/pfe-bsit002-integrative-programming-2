// Week 15 hardening and reliability tests (HT-*). Written against the Week 13-14 baseline first;
// the failures they exposed are recorded in docs/defect-log.md and evidence/week15/.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { startHarness } from './helpers.js';

describe('Hardening', () => {
  let h, s1, v1, v2;
  before(async () => {
    h = await startHarness({ LOGIN_MAX_FAILURES: '5', LOGIN_LOCKOUT_SECONDS: '60', MAX_BODY_BYTES: '4096' });
    [s1, v1, v2] = await Promise.all(['student1', 'verifier1', 'verifier2'].map((u) => h.login(u)));
  });
  after(() => h.close());

  test('HT-01 repeated failed logins are throttled (429 + Retry-After), even if the next attempt has the right password', async () => {
    for (let i = 0; i < 5; i++) {
      const r = await h.call('POST', '/api/v1/auth/login', { body: { username: 'student2', password: `bad-${i}` } });
      assert.equal(r.status, 401);
    }
    const blocked = await h.call('POST', '/api/v1/auth/login', { body: { username: 'student2', password: h.password } });
    assert.equal(blocked.status, 429);
    assert.equal(blocked.body.error.code, 'RATE_LIMITED');
    assert.ok(Number(blocked.headers.get('retry-after')) > 0);
    const other = await h.call('POST', '/api/v1/auth/login', { body: { username: 'student1', password: h.password } });
    assert.equal(other.status, 200, 'other accounts are not affected');
  });

  test('HT-02 oversized request body is refused with 413 before parsing', async () => {
    const big = JSON.stringify({ ...h.submission(), padding: 'x'.repeat(10_000) });
    const r = await h.call('POST', '/api/v1/submissions', { token: s1, raw: big, headers: { 'content-type': 'application/json', 'idempotency-key': crypto.randomUUID() } });
    assert.equal(r.status, 413);
    assert.equal(r.body.error.code, 'PAYLOAD_TOO_LARGE');
  });

  test('HT-03 JSON endpoints refuse other content types with 415', async () => {
    const r = await h.call('POST', '/api/v1/submissions', { token: s1, raw: JSON.stringify(h.submission()), headers: { 'content-type': 'text/plain', 'idempotency-key': crypto.randomUUID() } });
    assert.equal(r.status, 415);
    assert.equal(r.body.error.code, 'UNSUPPORTED_MEDIA_TYPE');
  });

  test('HT-04 API responses carry security headers and are not cached', async () => {
    const r = await h.call('GET', '/api/v1/submissions', { token: s1 });
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(r.headers.get('cache-control'), 'no-store');
    assert.equal(r.headers.get('x-frame-options'), 'DENY');
    assert.equal(r.headers.get('referrer-policy'), 'no-referrer');
    assert.match(r.headers.get('content-security-policy') || '', /default-src 'none'/);
  });

  test('HT-05 CORS allows only configured origins', async () => {
    const ok = await h.call('OPTIONS', '/api/v1/submissions', { headers: { origin: 'http://localhost:5000', 'access-control-request-method': 'POST' } });
    assert.equal(ok.headers.get('access-control-allow-origin'), 'http://localhost:5000');
    const bad = await h.call('OPTIONS', '/api/v1/submissions', { headers: { origin: 'https://evil.example', 'access-control-request-method': 'POST' } });
    assert.equal(bad.headers.get('access-control-allow-origin'), null);
  });

  test('HT-06 crash recovery: a notification left in SENDING by a crashed worker is reclaimed after its lease and delivered', async () => {
    const c = await h.submit(s1);
    h.assign();
    const owner = (await h.call('GET', '/api/v1/queue', { token: v1 })).body.items.some((i) => i.id === c.body.id) ? v1 : v2;
    await h.call('POST', `/api/v1/queue/${c.body.id}/decision`, { token: owner, body: { decision: 'VERIFY', version: 2 } });
    // Simulate a worker that claimed the row and then crashed before recording the outcome.
    h.ctx.db.prepare(`UPDATE notification_outbox SET status='SENDING', attempts=1, lease_until=? WHERE submission_id=?`).run(new Date(Date.now() - 1000).toISOString(), c.body.id);
    await h.drainNotifications(20);
    const row = h.ctx.db.prepare('SELECT status FROM notification_outbox WHERE submission_id=?').get(c.body.id);
    assert.equal(row.status, 'SENT', 'stuck SENDING row must not be silently lost');
  });

  test('HT-07 concurrent identical submissions with one Idempotency-Key create exactly one record', async () => {
    const key = crypto.randomUUID();
    const body = h.submission();
    const results = await Promise.all(Array.from({ length: 5 }, () => h.submit(s1, body, key)));
    const ids = new Set(results.map((r) => r.body.id));
    assert.equal(ids.size, 1);
    assert.equal(results.filter((r) => r.status === 201).length, 1);
  });

  test('HT-08 double-clicked decision: one succeeds, the other gets 409 and no second notification is queued', async () => {
    const c = await h.submit(s1);
    h.assign();
    const owner = (await h.call('GET', '/api/v1/queue', { token: v1 })).body.items.some((i) => i.id === c.body.id) ? v1 : v2;
    const send = () => h.call('POST', `/api/v1/queue/${c.body.id}/decision`, { token: owner, body: { decision: 'VERIFY', version: 2 } });
    const [a, b] = await Promise.all([send(), send()]);
    assert.deepEqual([a.status, b.status].sort(), [200, 409]);
    const n = h.ctx.db.prepare('SELECT COUNT(*) c FROM notification_outbox WHERE submission_id=?').get(c.body.id).c;
    assert.equal(n, 1);
  });
});

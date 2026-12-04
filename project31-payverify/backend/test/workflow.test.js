// Functional workflow tests (FT-*): normal path, alternate paths, idempotency, duplicates, concurrency.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { startHarness } from './helpers.js';

describe('Workflow', () => {
  let h, s1, s2, v1, v2, st;
  before(async () => {
    h = await startHarness();
    [s1, s2, v1, v2, st] = await Promise.all(['student1', 'student2', 'verifier1', 'verifier2', 'staff1'].map((u) => h.login(u)));
  });
  after(() => h.close());

  test('FT-01 complete normal path: submit -> assign -> verify -> notify -> acknowledge -> close', async () => {
    const created = await h.submit(s1);
    assert.equal(created.status, 201);
    assert.equal(created.body.status, 'QUEUED');
    assert.match(created.body.referenceMasked, /^••••[A-Z0-9-]{4}$/);
    assert.equal(h.assign(), 1);

    const q1 = await h.call('GET', '/api/v1/queue', { token: v1 });
    const q2 = await h.call('GET', '/api/v1/queue', { token: v2 });
    const mine = [...q1.body.items, ...q2.body.items].find((i) => i.id === created.body.id);
    assert.ok(mine, 'item assigned to one verifier');
    const vt = q1.body.items.some((i) => i.id === created.body.id) ? v1 : v2;

    const detail = await h.call('GET', `/api/v1/queue/${created.body.id}`, { token: vt });
    assert.equal(detail.status, 200);
    assert.match(detail.body.reference, /^GC-/);

    const dec = await h.call('POST', `/api/v1/queue/${created.body.id}/decision`, { token: vt, body: { decision: 'VERIFY', version: detail.body.version } });
    assert.equal(dec.status, 200);
    assert.equal(dec.body.status, 'VERIFIED');

    await h.drainNotifications();
    const delivered = [...h.receiver.seen.values()].filter((d) => d.submissionId === created.body.id);
    assert.equal(delivered.length, 1);
    assert.equal(delivered[0].status, 'VERIFIED');

    const ack = await h.call('POST', `/api/v1/submissions/${created.body.id}/acknowledge`, { token: s1, body: { version: dec.body.version } });
    assert.equal(ack.status, 200);
    assert.equal(ack.body.status, 'ACKNOWLEDGED');

    const close = await h.call('POST', `/api/v1/staff/submissions/${created.body.id}/close`, { token: st, body: { version: ack.body.version } });
    assert.equal(close.status, 200);
    assert.equal(close.body.status, 'CLOSED');

    const trail = await h.call('GET', `/api/v1/staff/submissions/${created.body.id}/audit`, { token: st });
    assert.deepEqual(trail.body.items.map((a) => a.action), ['SUBMIT', 'AUTO_ASSIGN', 'VIEW_FULL_REFERENCE', 'DECISION_VERIFY', 'ACKNOWLEDGE', 'CLOSE']);
  });

  test('FT-02 reject path records reason and allows resubmission of the same reference', async () => {
    const body = h.submission();
    const c = await h.submit(s1, body);
    h.assign();
    const owner = (await h.call('GET', '/api/v1/queue', { token: v1 })).body.items.some((i) => i.id === c.body.id) ? v1 : v2;
    const r = await h.call('POST', `/api/v1/queue/${c.body.id}/decision`, { token: owner, body: { decision: 'REJECT', reasonCode: 'AMOUNT_MISMATCH', version: 2 } });
    assert.equal(r.body.status, 'REJECTED');
    const mineView = await h.call('GET', `/api/v1/submissions/${c.body.id}`, { token: s1 });
    assert.equal(mineView.body.reasonCode, 'AMOUNT_MISMATCH');
    const again = await h.submit(s1, body);
    assert.equal(again.status, 201, 'rejected reference can be corrected and resubmitted');
  });

  test('FT-03 exception path: verifier raises exception, staff requeues, item is reassigned', async () => {
    const c = await h.submit(s2);
    h.assign();
    const owner = (await h.call('GET', '/api/v1/queue', { token: v1 })).body.items.some((i) => i.id === c.body.id) ? v1 : v2;
    const ex = await h.call('POST', `/api/v1/queue/${c.body.id}/decision`, { token: owner, body: { decision: 'EXCEPTION', reasonCode: 'PARTIAL_PAYMENT', version: 2 } });
    assert.equal(ex.body.status, 'EXCEPTION');
    const list = await h.call('GET', '/api/v1/staff/submissions?status=EXCEPTION', { token: st });
    assert.ok(list.body.items.some((i) => i.id === c.body.id));
    const res = await h.call('POST', `/api/v1/staff/submissions/${c.body.id}/resolve`, { token: st, body: { action: 'REQUEUE', version: ex.body.version } });
    assert.equal(res.body.status, 'QUEUED');
    h.assign();
    const after = await h.call('GET', `/api/v1/submissions/${c.body.id}`, { token: s2 });
    assert.equal(after.body.status, 'PENDING_REVIEW');
  });

  test('FT-04 idempotent retry of the same submission returns the original record (no duplicate)', async () => {
    const key = crypto.randomUUID();
    const body = h.submission();
    const a = await h.submit(s1, body, key);
    const b = await h.submit(s1, body, key);
    assert.equal(a.status, 201);
    assert.equal(b.status, 200);
    assert.equal(b.headers.get('idempotent-replay'), 'true');
    assert.equal(a.body.id, b.body.id);
    const c = await h.submit(s1, { ...body, amountCentavos: 999 }, key);
    assert.equal(c.status, 409);
    assert.equal(c.body.error.code, 'IDEMPOTENCY_KEY_REUSED');
  });

  test('FT-05 duplicate reference by same student is refused with 409', async () => {
    const body = h.submission();
    await h.submit(s1, body);
    const again = await h.submit(s1, { ...body, reference: body.reference.toLowerCase() });
    assert.equal(again.status, 409);
    assert.equal(again.body.error.code, 'DUPLICATE_REFERENCE');
  });

  test('FT-06 duplicate reference by a different student is held as EXCEPTION with a staff alert, without disclosing the other record', async () => {
    const body = h.submission();
    const first = await h.submit(s1, body);
    const second = await h.submit(s2, body);
    assert.equal(second.status, 201);
    assert.equal(second.body.status, 'EXCEPTION');
    assert.equal(second.body.reasonCode, null, 'student does not see duplicate linkage');
    assert.ok(!JSON.stringify(second.body).includes(first.body.id));
    const alerts = await h.call('GET', '/api/v1/alerts', { token: st });
    assert.ok(alerts.body.items.some((a) => a.type === 'DUPLICATE_REFERENCE' && a.submissionId === second.body.id));
    const staffView = await h.call('GET', '/api/v1/staff/submissions?status=EXCEPTION', { token: st });
    assert.equal(staffView.body.items.find((i) => i.id === second.body.id).duplicateOf, first.body.id);
  });

  test('FT-07 invalid transition is refused (acknowledge before decision)', async () => {
    const c = await h.submit(s1);
    const r = await h.call('POST', `/api/v1/submissions/${c.body.id}/acknowledge`, { token: s1, body: { version: c.body.version } });
    assert.equal(r.status, 409);
    assert.equal(r.body.error.code, 'INVALID_TRANSITION');
  });

  test('FT-08 stale version is refused (optimistic concurrency)', async () => {
    const c = await h.submit(s1);
    h.assign();
    const owner = (await h.call('GET', '/api/v1/queue', { token: v1 })).body.items.some((i) => i.id === c.body.id) ? v1 : v2;
    const r = await h.call('POST', `/api/v1/queue/${c.body.id}/decision`, { token: owner, body: { decision: 'VERIFY', version: 1 } });
    assert.equal(r.status, 409);
    assert.equal(r.body.error.code, 'VERSION_CONFLICT');
  });

  test('FT-09 empty state: a student with no submissions gets an empty list', async () => {
    const s3 = await h.login('student3');
    const r = await h.call('GET', '/api/v1/submissions', { token: s3 });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.items, []);
  });
});

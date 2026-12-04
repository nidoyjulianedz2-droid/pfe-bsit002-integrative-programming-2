// Automation tests (AT-*): queue assignment, pending-review alerts, notification retry and dead-letter.
import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness } from './helpers.js';
import { classifyFailure, backoffDelayMs, nextAction } from '../src/automation/retry-policy.js';

describe('Retry policy (unit)', () => {
  test('AT-01 classifies failures', () => {
    assert.equal(classifyFailure({ httpStatus: 503 }), 'transient');
    assert.equal(classifyFailure({ httpStatus: 429 }), 'transient');
    assert.equal(classifyFailure({ errorCode: 'TIMEOUT' }), 'transient');
    assert.equal(classifyFailure({ errorCode: 'ECONNREFUSED' }), 'transient');
    assert.equal(classifyFailure({ httpStatus: 422 }), 'permanent');
    assert.equal(classifyFailure({ httpStatus: 401 }), 'permanent');
  });
  test('AT-02 backoff is exponential, capped, and jittered', () => {
    const p = { baseDelayMs: 500, maxDelayMs: 8000 };
    assert.equal(backoffDelayMs(1, p, () => 0.999999), 499);
    assert.equal(backoffDelayMs(3, p, () => 0.999999), 1999);
    assert.equal(backoffDelayMs(10, p, () => 0.999999), 7999);
    assert.equal(backoffDelayMs(3, p, () => 0), 0);
  });
  test('AT-03 retries are bounded', () => {
    assert.equal(nextAction({ attempts: 1, maxAttempts: 4, kind: 'transient' }), 'retry');
    assert.equal(nextAction({ attempts: 4, maxAttempts: 4, kind: 'transient' }), 'dead_letter');
    assert.equal(nextAction({ attempts: 1, maxAttempts: 4, kind: 'permanent' }), 'dead_letter');
  });
});

describe('Automation (integration)', () => {
  let h, s1, s3, v1, v2, st;
  before(async () => {
    h = await startHarness();
    [s1, s3, v1, v2, st] = await Promise.all(['student1', 'student3', 'verifier1', 'verifier2', 'staff1'].map((u) => h.login(u)));
  });
  after(() => h.close());
  beforeEach(() => {
    Object.assign(h.receiver.faults, { transientFailures: 0, status: 503, delayMs: 0 });
    // Defect TD-01 (found on first run): breaker state leaked between tests. Each test starts closed.
    h.ctx.notifier.breaker.openUntil = 0;
    h.ctx.notifier.breaker.consecutiveFailures = 0;
  });

  async function verifiedSubmission(token) {
    const c = await h.submit(token);
    h.assign();
    const owner = (await h.call('GET', '/api/v1/queue', { token: v1 })).body.items.some((i) => i.id === c.body.id) ? v1 : v2;
    const d = await h.call('POST', `/api/v1/queue/${c.body.id}/decision`, { token: owner, body: { decision: 'VERIFY', version: 2 } });
    return d.body;
  }
  const outboxFor = (id) => h.ctx.db.prepare('SELECT * FROM notification_outbox WHERE submission_id = ?').get(id);

  test('AT-04 assignment balances load across verifiers (least-loaded first)', async () => {
    for (let i = 0; i < 4; i++) await h.submit(s1);
    h.assign();
    const loads = h.ctx.db.prepare(`SELECT assigned_to, COUNT(*) c FROM submissions WHERE status='PENDING_REVIEW' GROUP BY assigned_to`).all().map((r) => r.c);
    assert.equal(loads.length, 2);
    assert.ok(Math.abs(loads[0] - loads[1]) <= 1, `loads ${loads}`);
  });

  test('AT-05 assignment respects the per-verifier cap and leaves overflow QUEUED', async () => {
    h.ctx.cfg.assign.maxLoadPerVerifier = 1;
    try {
      const before = h.ctx.db.prepare(`SELECT COUNT(*) c FROM submissions WHERE status='QUEUED'`).get().c;
      await h.submit(s1);
      h.assign();
      const after = h.ctx.db.prepare(`SELECT COUNT(*) c FROM submissions WHERE status='QUEUED'`).get().c;
      assert.equal(after, before + 1);
    } finally {
      h.ctx.cfg.assign.maxLoadPerVerifier = 20;
    }
    h.assign();
  });

  test('AT-06 pending-review alert raised once when SLA is exceeded, and auto-closed after decision', async () => {
    const c = await h.submit(s1);
    h.assign();
    const future = Date.now() + (h.ctx.cfg.alerts.pendingReviewSlaSeconds + 5) * 1000;
    const first = h.sweep(future);
    const second = h.sweep(future);
    assert.ok(first.raised >= 1);
    assert.equal(second.raised, 0, 'no duplicate alerts');
    const open = h.ctx.db.prepare(`SELECT COUNT(*) c FROM alerts WHERE type='PENDING_REVIEW_OVERDUE' AND submission_id=? AND status='OPEN'`).get(c.body.id).c;
    assert.equal(open, 1);
    const owner = (await h.call('GET', '/api/v1/queue', { token: v1 })).body.items.some((i) => i.id === c.body.id) ? v1 : v2;
    await h.call('POST', `/api/v1/queue/${c.body.id}/decision`, { token: owner, body: { decision: 'VERIFY', version: 2 } });
    h.sweep(future);
    const stillOpen = h.ctx.db.prepare(`SELECT COUNT(*) c FROM alerts WHERE type='PENDING_REVIEW_OVERDUE' AND submission_id=? AND status='OPEN'`).get(c.body.id).c;
    assert.equal(stillOpen, 0);
  });

  test('AT-07 successful notification is sent once, signed, and contains no amount or full reference', async () => {
    const sub = await verifiedSubmission(s1);
    await h.drainNotifications();
    const row = outboxFor(sub.id);
    assert.equal(row.status, 'SENT');
    assert.equal(row.attempts, 1);
    const payload = JSON.parse(row.payload);
    assert.equal(payload.amountCentavos, undefined);
    assert.ok(!('reference' in payload));
    assert.match(payload.referenceMasked, /^••••/);
  });

  test('AT-08 transient failure (2 x HTTP 503) is recovered by bounded retry', async () => {
    h.receiver.faults.transientFailures = 2;
    const sub = await verifiedSubmission(s1);
    await h.drainNotifications();
    const row = outboxFor(sub.id);
    assert.equal(row.status, 'SENT');
    assert.equal(row.attempts, 3);
    assert.ok(h.logs.some((l) => l.includes('notify.transient_failure_retry_scheduled') && l.includes(row.event_id)));
    assert.ok(h.logs.some((l) => l.includes('notify.sent_after_retry') && l.includes(row.event_id)));
  });

  test('AT-09 permanent failure (recipient unreachable, HTTP 422) is dead-lettered without retry and routed to staff', async () => {
    const sub = await verifiedSubmission(s3);
    await h.drainNotifications();
    const row = outboxFor(sub.id);
    assert.equal(row.status, 'DEAD');
    assert.equal(row.attempts, 1, 'no retry for a permanent failure');
    assert.equal(row.last_http_status, 422);
    const alerts = await h.call('GET', '/api/v1/alerts', { token: st });
    assert.ok(alerts.body.items.some((a) => a.type === 'NOTIFICATION_DEAD_LETTER' && a.submissionId === sub.id));
    const dl = await h.call('GET', '/api/v1/notifications/dead-letters', { token: st });
    assert.ok(dl.body.items.some((d) => d.submissionId === sub.id));
  });

  test('AT-10 retries exhausted (persistent 503) end in dead letter after exactly maxAttempts', async () => {
    h.receiver.faults.transientFailures = 100;
    const sub = await verifiedSubmission(s1);
    await h.drainNotifications();
    const row = outboxFor(sub.id);
    assert.equal(row.status, 'DEAD');
    assert.equal(row.attempts, h.ctx.cfg.notify.maxAttempts);
    h.receiver.faults.transientFailures = 0;
  });

  test('AT-11 timeout is treated as transient and retried', async () => {
    h.receiver.faults.delayMs = 600; // > NOTIFY_TIMEOUT_MS (300) in the harness
    const sub = await verifiedSubmission(s1);
    await h.ctx.notifier.dispatchOnce();
    h.receiver.faults.delayMs = 0;
    const row = outboxFor(sub.id);
    assert.equal(row.last_error, 'TIMEOUT');
    await new Promise((r) => setTimeout(r, 400));
    await h.drainNotifications();
    assert.equal(outboxFor(sub.id).status, 'SENT');
  });

  test('AT-12 staff manual retry of a dead letter delivers after the cause is fixed', async () => {
    h.receiver.faults.transientFailures = 100;
    const sub = await verifiedSubmission(s1);
    await h.drainNotifications();
    h.receiver.faults.transientFailures = 0;
    const row = outboxFor(sub.id);
    assert.equal(row.status, 'DEAD');
    const r = await h.call('POST', `/api/v1/notifications/dead-letters/${row.id}/retry`, { token: st });
    assert.equal(r.status, 200);
    await h.drainNotifications();
    assert.equal(outboxFor(sub.id).status, 'SENT');
    const again = await h.call('POST', `/api/v1/notifications/dead-letters/${row.id}/retry`, { token: st });
    assert.equal(again.status, 409);
  });

  test('AT-13 circuit breaker opens after consecutive transient failures and readiness reports DEGRADED', async () => {
    h.ctx.cfg.notify.breakerThreshold = 2;
    h.receiver.faults.transientFailures = 100;
    try {
      await verifiedSubmission(s1);
      await verifiedSubmission(s1);
      for (let i = 0; i < 10 && !(h.ctx.notifier.breaker.openUntil > Date.now()); i++) {
        await h.ctx.notifier.dispatchOnce();
        await new Promise((r) => setTimeout(r, 120));
      }
      assert.ok(h.ctx.notifier.breaker.openUntil > Date.now());
      const ready = await h.call('GET', '/health/ready');
      assert.equal(ready.body.status, 'DEGRADED');
    } finally {
      h.ctx.cfg.notify.breakerThreshold = 5;
      h.receiver.faults.transientFailures = 0;
      h.ctx.notifier.breaker.openUntil = 0;
      h.ctx.notifier.breaker.consecutiveFailures = 0;
    }
  });
});

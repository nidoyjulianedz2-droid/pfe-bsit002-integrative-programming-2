// Notification outbox dispatcher (safe status notification).
// Reads due PENDING rows from notification_outbox, signs and POSTs each to the notification service,
// and records the outcome:
//   2xx                      -> SENT
//   transient (5xx/429/timeout/network) -> retry with exponential backoff + full jitter, max NOTIFY_MAX_ATTEMPTS
//   permanent (other 4xx) or attempts exhausted -> DEAD (dead letter) + HIGH alert for staff (human action)
// A simple circuit breaker pauses dispatch after N consecutive transient failures.
import { audit, raiseAlert } from '../db.js';
import { signBody, SIGNATURE_HEADER, TIMESTAMP_HEADER, EVENT_HEADER } from '../security/message-signing.js';
import { classifyFailure, backoffDelayMs, nextAction } from './retry-policy.js';

export function createNotifier(ctx, { random = Math.random, fetchImpl = fetch } = {}) {
  const { db, cfg, log } = ctx;
  const n = cfg.notify;
  const breaker = { consecutiveFailures: 0, openUntil: 0 };
  const stats = { sent: 0, retried: 0, deadLettered: 0, attempts: 0 };
  let running = false;

  async function send(row) {
    const rawBody = row.payload;
    const { timestamp, signature } = signBody(rawBody, n.signingKey);
    try {
      const res = await fetchImpl(n.url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          [TIMESTAMP_HEADER]: timestamp,
          [SIGNATURE_HEADER]: signature,
          [EVENT_HEADER]: row.event_id,
          'x-correlation-id': row.correlation_id || '',
        },
        body: rawBody,
        signal: AbortSignal.timeout(n.timeoutMs),
      });
      await res.text().catch(() => '');
      return { ok: res.status >= 200 && res.status < 300, httpStatus: res.status };
    } catch (err) {
      const code = err?.name === 'TimeoutError' ? 'TIMEOUT' : (err?.cause?.code || err?.code || 'NETWORK_ERROR');
      return { ok: false, errorCode: code };
    }
  }

  async function processRow(row) {
    const nowIso = new Date().toISOString();
    const claim = db.prepare(`UPDATE notification_outbox SET status='SENDING', attempts=attempts+1, lease_until=?, updated_at=?
                              WHERE id=? AND status='PENDING'`)
      .run(new Date(Date.now() + n.leaseMs).toISOString(), nowIso, row.id);
    if (claim.changes !== 1) return;
    const attempt = row.attempts + 1;
    const base = { correlationId: row.correlation_id, eventId: row.event_id, submissionId: row.submission_id, attempt, maxAttempts: n.maxAttempts };
    stats.attempts += 1;
    const t0 = performance.now();
    const result = await send(row);
    const durationMs = Math.round(performance.now() - t0);
    const t = new Date().toISOString();

    if (result.ok) {
      db.prepare(`UPDATE notification_outbox SET status='SENT', lease_until=NULL, last_http_status=?, last_error=NULL, updated_at=? WHERE id=?`)
        .run(result.httpStatus, t, row.id);
      breaker.consecutiveFailures = 0;
      stats.sent += 1;
      log.info(attempt > 1 ? 'notify.sent_after_retry' : 'notify.sent', { ...base, httpStatus: result.httpStatus, durationMs, outcome: 'SENT' });
      return;
    }

    const kind = classifyFailure(result);
    const action = nextAction({ attempts: attempt, maxAttempts: n.maxAttempts, kind });
    if (kind === 'transient') breaker.consecutiveFailures += 1;
    const errorLabel = result.errorCode || `HTTP_${result.httpStatus}`;

    if (action === 'retry') {
      const delayMs = backoffDelayMs(attempt, n, random);
      db.prepare(`UPDATE notification_outbox SET status='PENDING', lease_until=NULL, next_attempt_at=?, last_error=?, last_http_status=?, updated_at=? WHERE id=?`)
        .run(new Date(Date.now() + delayMs).toISOString(), errorLabel, result.httpStatus ?? null, t, row.id);
      stats.retried += 1;
      log.warn('notify.transient_failure_retry_scheduled', { ...base, failureKind: kind, error: errorLabel, durationMs, retryInMs: delayMs });
    } else {
      db.prepare(`UPDATE notification_outbox SET status='DEAD', lease_until=NULL, last_error=?, last_http_status=?, updated_at=? WHERE id=?`)
        .run(errorLabel, result.httpStatus ?? null, t, row.id);
      raiseAlert(db, { type: 'NOTIFICATION_DEAD_LETTER', submissionId: row.submission_id, severity: 'HIGH', detail: { eventId: row.event_id, error: errorLabel, attempts: attempt } });
      audit(db, { submissionId: row.submission_id, actorRole: 'SYSTEM', action: 'NOTIFICATION_DEAD_LETTER', detail: { eventId: row.event_id, error: errorLabel, failureKind: kind, attempts: attempt }, correlationId: row.correlation_id });
      stats.deadLettered += 1;
      log.error('notify.dead_lettered_for_human_action', { ...base, failureKind: kind, error: errorLabel, durationMs, routedTo: 'STAFF_ALERT_QUEUE' });
    }

    if (breaker.consecutiveFailures >= n.breakerThreshold && breaker.openUntil < Date.now()) {
      breaker.openUntil = Date.now() + n.breakerCooldownMs;
      log.warn('notify.circuit_opened', { consecutiveFailures: breaker.consecutiveFailures, cooldownMs: n.breakerCooldownMs });
    }
  }

  async function dispatchOnce({ batch = 20 } = {}) {
    if (running) return 0;
    if (breaker.openUntil > Date.now()) return 0;
    running = true;
    try {
      if (breaker.openUntil && breaker.openUntil <= Date.now()) {
        log.info('notify.circuit_half_open', {});
        breaker.openUntil = 0;
        breaker.consecutiveFailures = 0;
      }
      // Hardening H-06 (Week 15): reclaim rows left in SENDING by a crashed or stopped worker once
      // their lease has expired. The attempt already counted stays counted, so retries remain bounded.
      const reclaimed = db.prepare(`UPDATE notification_outbox SET status='PENDING', lease_until=NULL, next_attempt_at=?, last_error='LEASE_EXPIRED', updated_at=?
                                    WHERE status='SENDING' AND lease_until < ?`).run(new Date().toISOString(), new Date().toISOString(), new Date().toISOString());
      if (reclaimed.changes) log.warn('notify.lease_reclaimed_after_worker_interruption', { rows: Number(reclaimed.changes) });
      const due = db.prepare(`SELECT * FROM notification_outbox WHERE status='PENDING' AND next_attempt_at <= ? ORDER BY next_attempt_at LIMIT ?`)
        .all(new Date().toISOString(), batch);
      for (const row of due) {
        if (breaker.openUntil > Date.now()) break;
        await processRow(row);
      }
      return due.length;
    } finally {
      running = false;
    }
  }

  return { dispatchOnce, stats, breaker };
}

export function retryDeadLetter(ctx, { staff, id, correlationId }) {
  const { db } = ctx;
  const row = db.prepare(`SELECT * FROM notification_outbox WHERE id = ?`).get(id);
  if (!row) return null;
  if (row.status !== 'DEAD') return { conflict: true, row };
  const t = new Date().toISOString();
  db.prepare(`UPDATE notification_outbox SET status='PENDING', attempts=0, next_attempt_at=?, updated_at=? WHERE id=?`).run(t, t, id);
  db.prepare(`UPDATE alerts SET status='ACKNOWLEDGED', acknowledged_by=?, acknowledged_at=? WHERE type='NOTIFICATION_DEAD_LETTER' AND submission_id=? AND status='OPEN'`).run(staff.id, t, row.submission_id);
  audit(db, { submissionId: row.submission_id, actorId: staff.id, actorRole: staff.role, action: 'DEAD_LETTER_RETRY', detail: { eventId: row.event_id }, correlationId });
  return { row: db.prepare(`SELECT * FROM notification_outbox WHERE id = ?`).get(id) };
}

export function resolveDeadLetter(ctx, { staff, id, correlationId }) {
  const { db } = ctx;
  const row = db.prepare(`SELECT * FROM notification_outbox WHERE id = ?`).get(id);
  if (!row) return null;
  if (row.status !== 'DEAD') return { conflict: true, row };
  const t = new Date().toISOString();
  db.prepare(`UPDATE notification_outbox SET status='RESOLVED', updated_at=? WHERE id=?`).run(t, id);
  db.prepare(`UPDATE alerts SET status='ACKNOWLEDGED', acknowledged_by=?, acknowledged_at=? WHERE type='NOTIFICATION_DEAD_LETTER' AND submission_id=? AND status='OPEN'`).run(staff.id, t, row.submission_id);
  audit(db, { submissionId: row.submission_id, actorId: staff.id, actorRole: staff.role, action: 'DEAD_LETTER_RESOLVED_MANUALLY', detail: { eventId: row.event_id }, correlationId });
  return { row: db.prepare(`SELECT * FROM notification_outbox WHERE id = ?`).get(id) };
}

export function toDeadLetterView(row) {
  const p = JSON.parse(row.payload);
  return {
    id: row.id,
    eventId: row.event_id,
    submissionId: row.submission_id,
    status: row.status,
    notifiedStatus: p.status,
    referenceMasked: p.referenceMasked,
    attempts: row.attempts,
    lastError: row.last_error,
    lastHttpStatus: row.last_http_status,
    updatedAt: row.updated_at,
  };
}

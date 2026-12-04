// Submission use-cases. HTTP handlers call these; these call the database.
// Every status change: (1) checks the state machine, (2) uses optimistic concurrency (version),
// (3) writes an audit event, and (4) writes any notification to the outbox in the SAME transaction
// (transactional outbox), so a status change is never committed without its notification record.
import crypto from 'node:crypto';
import { tx, audit, raiseAlert } from '../db.js';
import { STATUS, assertTransition, NOTIFY_ON } from './states.js';
import { encryptReference, decryptReference, fingerprint, last4 } from '../security/reference-protection.js';

export class DomainError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message);
    this.status = status;
    this.code = code;
    Object.assign(this, extra);
  }
}

const nowIso = () => new Date().toISOString();

// Fields a student may see about their own submission (no ciphertext, fingerprint, or verifier identity).
export function toStudentView(row) {
  return {
    id: row.id,
    referenceMasked: `••••${row.ref_last4}`,
    channel: row.channel,
    amountCentavos: row.amount_centavos,
    paidOn: row.paid_on,
    purpose: row.purpose,
    status: row.status,
    outcome: row.outcome,
    reasonCode: row.status === STATUS.EXCEPTION ? null : row.reason_code,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function toStaffView(row) {
  return {
    ...toStudentView(row),
    reasonCode: row.reason_code,
    remark: row.remark,
    studentId: row.student_id,
    assignedTo: row.assigned_to,
    duplicateOf: row.duplicate_of,
  };
}

function requestHash(value) {
  return crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

export function enqueueNotification(db, sub, newStatus, correlationId) {
  if (!NOTIFY_ON.includes(newStatus)) return null;
  const recipient = db.prepare('SELECT id, notify_channel FROM users WHERE id = ?').get(sub.student_id);
  const eventId = crypto.randomUUID();
  // Safe status notification: status + masked reference only. No amount, no full reference, no remark.
  const payload = {
    eventId,
    type: 'SUBMISSION_STATUS_CHANGED',
    recipientId: recipient.id,
    recipientChannel: recipient.notify_channel,
    submissionId: sub.id,
    status: newStatus,
    referenceMasked: `••••${sub.ref_last4}`,
    occurredAt: nowIso(),
  };
  const t = nowIso();
  db.prepare(`INSERT INTO notification_outbox (event_id, submission_id, recipient_id, payload, status, attempts, next_attempt_at, correlation_id, created_at, updated_at)
              VALUES (?,?,?,?, 'PENDING', 0, ?, ?, ?, ?)`)
    .run(eventId, sub.id, recipient.id, JSON.stringify(payload), t, correlationId, t, t);
  return eventId;
}

function changeStatus(db, sub, to, { actor, correlationId, set = {}, action, detail }) {
  assertTransition(sub.status, to);
  const t = nowIso();
  const cols = Object.keys(set);
  const sql = `UPDATE submissions SET status = ?, version = version + 1, updated_at = ?${cols.map((c) => `, ${c} = ?`).join('')}
               WHERE id = ? AND version = ?`;
  const r = db.prepare(sql).run(to, t, ...cols.map((c) => set[c]), sub.id, sub.version);
  if (r.changes !== 1) throw new DomainError(409, 'VERSION_CONFLICT', 'This record was changed by someone else. Reload and try again.');
  audit(db, { submissionId: sub.id, actorId: actor?.id, actorRole: actor?.role, action, fromStatus: sub.status, toStatus: to, detail, correlationId });
  enqueueNotification(db, sub, to, correlationId);
  return db.prepare('SELECT * FROM submissions WHERE id = ?').get(sub.id);
}

export function createSubmission(ctx, { student, value, idempotencyKey, correlationId }) {
  const { db, cfg, log } = ctx;
  const hash = requestHash(value);
  return tx(db, () => {
    const prior = db.prepare('SELECT * FROM submissions WHERE student_id = ? AND idempotency_key = ?').get(student.id, idempotencyKey);
    if (prior) {
      if (prior.request_hash !== hash) {
        throw new DomainError(409, 'IDEMPOTENCY_KEY_REUSED', 'This Idempotency-Key was already used for a different submission.');
      }
      return { row: prior, replayed: true };
    }
    const fp = fingerprint(value.reference, cfg.refFingerprintKey);
    // Duplicate detection: an active (not rejected) submission with the same keyed fingerprint.
    const dup = db.prepare(`SELECT id, student_id, status FROM submissions
                            WHERE ref_fingerprint = ? AND status != 'REJECTED' AND COALESCE(outcome,'') != 'REJECTED'
                            ORDER BY created_at LIMIT 1`).get(fp);
    if (dup && dup.student_id === student.id) {
      throw new DomainError(409, 'DUPLICATE_REFERENCE', 'You already submitted this payment reference.', { existingId: dup.id });
    }
    const id = crypto.randomUUID();
    const t = nowIso();
    const status = dup ? STATUS.EXCEPTION : STATUS.QUEUED;
    db.prepare(`INSERT INTO submissions (id, student_id, ref_ciphertext, ref_fingerprint, ref_last4, channel, amount_centavos, paid_on, purpose,
                  status, reason_code, duplicate_of, idempotency_key, request_hash, version, created_at, updated_at)
                VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,1,?,?)`)
      .run(id, student.id, encryptReference(value.reference, cfg.refKeyRing, id), fp, last4(value.reference), value.channel,
        value.amountCentavos, value.paidOn, value.purpose, status, dup ? 'DUPLICATE_REFERENCE' : null, dup ? dup.id : null,
        idempotencyKey, hash, t, t);
    audit(db, { submissionId: id, actorId: student.id, actorRole: student.role, action: 'SUBMIT', toStatus: status, correlationId });
    if (dup) {
      // Another student's active submission has the same reference: hold for human review.
      // The student is not told whose submission matched (privacy).
      audit(db, { submissionId: id, action: 'DUPLICATE_DETECTED', toStatus: status, detail: { duplicateOf: dup.id }, correlationId });
      raiseAlert(db, { type: 'DUPLICATE_REFERENCE', submissionId: id, severity: 'HIGH', detail: { duplicateOf: dup.id } });
      log.warn('submission.duplicate_reference', { correlationId, submissionId: id, duplicateOf: dup.id });
    }
    const row = db.prepare('SELECT * FROM submissions WHERE id = ?').get(id);
    log.info('submission.created', { correlationId, submissionId: id, status, refLast4: row.ref_last4 });
    return { row, replayed: false };
  });
}

export function listOwn(ctx, studentId) {
  return ctx.db.prepare('SELECT * FROM submissions WHERE student_id = ? ORDER BY created_at DESC LIMIT 100').all(studentId);
}

export function getOwn(ctx, studentId, id) {
  const row = ctx.db.prepare('SELECT * FROM submissions WHERE id = ? AND student_id = ?').get(id, studentId);
  // 404 (not 403) for other students' records so IDs cannot be probed.
  if (!row) throw new DomainError(404, 'NOT_FOUND', 'Submission not found.');
  return row;
}

export function acknowledge(ctx, { student, id, version, correlationId }) {
  return tx(ctx.db, () => {
    const sub = getOwn(ctx, student.id, id);
    if (sub.version !== version) throw new DomainError(409, 'VERSION_CONFLICT', 'This record was changed. Reload and try again.');
    return changeStatus(ctx.db, sub, STATUS.ACKNOWLEDGED, { actor: student, correlationId, action: 'ACKNOWLEDGE' });
  });
}

export function listQueue(ctx, verifierId) {
  return ctx.db.prepare(`SELECT * FROM submissions WHERE assigned_to = ? AND status = 'PENDING_REVIEW' ORDER BY assigned_at ASC`).all(verifierId);
}

function getAssigned(ctx, verifier, id) {
  const sub = ctx.db.prepare('SELECT * FROM submissions WHERE id = ?').get(id);
  if (!sub) throw new DomainError(404, 'NOT_FOUND', 'Submission not found.');
  if (sub.assigned_to !== verifier.id) throw new DomainError(403, 'NOT_ASSIGNEE', 'This item is not assigned to you.');
  return sub;
}

export function getForReview(ctx, { verifier, id, correlationId }) {
  const sub = getAssigned(ctx, verifier, id);
  // The verifier needs the full reference to match against the payment record. Every decryption is audited.
  const reference = decryptReference(sub.ref_ciphertext, ctx.cfg.refKeyRing, sub.id);
  audit(ctx.db, { submissionId: sub.id, actorId: verifier.id, actorRole: verifier.role, action: 'VIEW_FULL_REFERENCE', correlationId });
  return { ...toStaffView(sub), reference };
}

export function decide(ctx, { verifier, id, value, correlationId }) {
  return tx(ctx.db, () => {
    const sub = getAssigned(ctx, verifier, id);
    if (sub.version !== value.version) throw new DomainError(409, 'VERSION_CONFLICT', 'This record was changed. Reload and try again.');
    const map = { VERIFY: STATUS.VERIFIED, REJECT: STATUS.REJECTED, EXCEPTION: STATUS.EXCEPTION };
    const to = map[value.decision];
    const set = { reason_code: value.reasonCode, remark: value.remark };
    if (to === STATUS.VERIFIED || to === STATUS.REJECTED) set.outcome = to;
    const row = changeStatus(ctx.db, sub, to, { actor: verifier, correlationId, set, action: `DECISION_${value.decision}`, detail: { reasonCode: value.reasonCode } });
    if (to === STATUS.EXCEPTION) raiseAlert(ctx.db, { type: 'EXCEPTION_RAISED', submissionId: sub.id, severity: 'WARNING', detail: { reasonCode: value.reasonCode } });
    ctx.log.info('submission.decided', { correlationId, submissionId: id, decision: value.decision, status: to });
    return row;
  });
}

export function listByStatus(ctx, status) {
  return ctx.db.prepare('SELECT * FROM submissions WHERE status = ? ORDER BY updated_at ASC LIMIT 200').all(status);
}

export function resolveException(ctx, { staff, id, value, correlationId }) {
  return tx(ctx.db, () => {
    const sub = ctx.db.prepare('SELECT * FROM submissions WHERE id = ?').get(id);
    if (!sub) throw new DomainError(404, 'NOT_FOUND', 'Submission not found.');
    if (sub.version !== value.version) throw new DomainError(409, 'VERSION_CONFLICT', 'This record was changed. Reload and try again.');
    const to = value.action === 'REQUEUE' ? STATUS.QUEUED : STATUS.REJECTED;
    const set = value.action === 'REQUEUE'
      ? { assigned_to: null, assigned_at: null, reason_code: null, remark: value.remark }
      : { outcome: STATUS.REJECTED, reason_code: value.reasonCode, remark: value.remark };
    const row = changeStatus(ctx.db, sub, to, { actor: staff, correlationId, set, action: `RESOLVE_${value.action}` });
    ctx.db.prepare(`UPDATE alerts SET status='ACKNOWLEDGED', acknowledged_by=?, acknowledged_at=? WHERE submission_id=? AND status='OPEN' AND type IN ('DUPLICATE_REFERENCE','EXCEPTION_RAISED')`)
      .run(staff.id, nowIso(), id);
    return row;
  });
}

export function closeSubmission(ctx, { staff, id, version, correlationId }) {
  return tx(ctx.db, () => {
    const sub = ctx.db.prepare('SELECT * FROM submissions WHERE id = ?').get(id);
    if (!sub) throw new DomainError(404, 'NOT_FOUND', 'Submission not found.');
    if (sub.version !== version) throw new DomainError(409, 'VERSION_CONFLICT', 'This record was changed. Reload and try again.');
    return changeStatus(ctx.db, sub, STATUS.CLOSED, { actor: staff, correlationId, action: 'CLOSE' });
  });
}

export function auditTrail(ctx, id) {
  return ctx.db.prepare('SELECT action, actor_role AS actorRole, from_status AS fromStatus, to_status AS toStatus, at FROM audit_events WHERE submission_id = ? ORDER BY id').all(id);
}

// Queue assignment automation.
// Trigger: event-driven kick right after a submission or requeue, plus a periodic sweep as a safety
// net for missed kicks (hybrid trigger). Rule: oldest QUEUED item goes to the active verifier with the
// lowest current PENDING_REVIEW load (ties -> username order), never above ASSIGN_MAX_LOAD.
// Compare-and-set on (status, version) makes double assignment impossible even if two runs overlap.
import { tx, audit } from '../db.js';

export function runAssignment(ctx, { correlationId = null, limit = 50 } = {}) {
  const { db, cfg, log } = ctx;
  let assigned = 0;
  const queued = db.prepare(`SELECT id, version, status, student_id, ref_last4 FROM submissions WHERE status = 'QUEUED' ORDER BY created_at ASC LIMIT ?`).all(limit);
  for (const sub of queued) {
    const ok = tx(db, () => {
      const verifier = db.prepare(`
        SELECT u.id, u.username, COUNT(s.id) AS load
        FROM users u LEFT JOIN submissions s ON s.assigned_to = u.id AND s.status = 'PENDING_REVIEW'
        WHERE u.role = 'VERIFIER' AND u.active = 1
        GROUP BY u.id HAVING load < ?
        ORDER BY load ASC, u.username ASC LIMIT 1`).get(cfg.assign.maxLoadPerVerifier);
      if (!verifier) return false;
      const t = new Date().toISOString();
      const r = db.prepare(`UPDATE submissions SET status='PENDING_REVIEW', assigned_to=?, assigned_at=?, version=version+1, updated_at=?
                            WHERE id=? AND status='QUEUED' AND version=?`).run(verifier.id, t, t, sub.id, sub.version);
      if (r.changes !== 1) return null; // someone else changed it; skip
      audit(db, { submissionId: sub.id, actorRole: 'SYSTEM', action: 'AUTO_ASSIGN', fromStatus: 'QUEUED', toStatus: 'PENDING_REVIEW', detail: { assignee: verifier.id }, correlationId });
      log.info('automation.assign', { correlationId, submissionId: sub.id, assignee: verifier.username, loadBefore: verifier.load });
      return true;
    });
    if (ok === false) {
      log.warn('automation.assign_capacity_reached', { correlationId, waiting: queued.length - assigned });
      break;
    }
    if (ok) assigned += 1;
  }
  return assigned;
}

// Pending-review alert automation (scheduled sweep).
// Any item in PENDING_REVIEW longer than PENDING_REVIEW_SLA_SECONDS raises ONE open
// PENDING_REVIEW_OVERDUE alert for staff (deduplicated by a partial unique index).
import { raiseAlert, audit } from '../db.js';

export function runPendingSweep(ctx, { correlationId = null, now = Date.now() } = {}) {
  const { db, cfg, log } = ctx;
  const cutoff = new Date(now - cfg.alerts.pendingReviewSlaSeconds * 1000).toISOString();
  const overdue = db.prepare(`SELECT id, assigned_to, assigned_at FROM submissions WHERE status = 'PENDING_REVIEW' AND assigned_at <= ?`).all(cutoff);
  let raised = 0;
  for (const s of overdue) {
    const ageSeconds = Math.round((now - Date.parse(s.assigned_at)) / 1000);
    if (raiseAlert(db, { type: 'PENDING_REVIEW_OVERDUE', submissionId: s.id, severity: 'WARNING', detail: { assignee: s.assigned_to, ageSeconds } })) {
      raised += 1;
      audit(db, { submissionId: s.id, actorRole: 'SYSTEM', action: 'ALERT_PENDING_OVERDUE', detail: { ageSeconds }, correlationId });
      log.warn('automation.pending_review_overdue', { correlationId, submissionId: s.id, ageSeconds, slaSeconds: cfg.alerts.pendingReviewSlaSeconds });
    }
  }
  // Close overdue alerts whose item has since left PENDING_REVIEW.
  db.prepare(`UPDATE alerts SET status='ACKNOWLEDGED', acknowledged_by='SYSTEM', acknowledged_at=?
              WHERE type='PENDING_REVIEW_OVERDUE' AND status='OPEN'
                AND submission_id IN (SELECT id FROM submissions WHERE status != 'PENDING_REVIEW')`).run(new Date(now).toISOString());
  return { checked: overdue.length, raised };
}

// Persistence: SQLite through Node's built-in node:sqlite module (single file, WAL mode).
// All SQL uses bound parameters. Only minimized payment data is stored:
//   no payer name, no account number, no receipt image; the reference is stored encrypted
//   plus a keyed fingerprint (duplicate detection) and its last 4 characters (display).
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('STUDENT','VERIFIER','STAFF')),
  password_hash TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  notify_channel TEXT,               -- NULL = no contact channel on file (notification will fail permanently)
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS submissions (
  id TEXT PRIMARY KEY,
  student_id TEXT NOT NULL REFERENCES users(id),
  ref_ciphertext TEXT NOT NULL,
  ref_fingerprint TEXT NOT NULL,
  ref_last4 TEXT NOT NULL,
  channel TEXT NOT NULL,
  amount_centavos INTEGER NOT NULL,
  paid_on TEXT NOT NULL,
  purpose TEXT NOT NULL,
  status TEXT NOT NULL,
  outcome TEXT,                       -- VERIFIED or REJECTED once decided
  reason_code TEXT,
  remark TEXT,
  assigned_to TEXT REFERENCES users(id),
  assigned_at TEXT,
  duplicate_of TEXT,
  idempotency_key TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (student_id, idempotency_key)
);
CREATE INDEX IF NOT EXISTS ix_sub_status ON submissions(status, created_at);
CREATE INDEX IF NOT EXISTS ix_sub_fp ON submissions(ref_fingerprint);
CREATE INDEX IF NOT EXISTS ix_sub_assignee ON submissions(assigned_to, status);
CREATE INDEX IF NOT EXISTS ix_sub_student ON submissions(student_id, created_at);

CREATE TABLE IF NOT EXISTS audit_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  submission_id TEXT,
  actor_id TEXT,
  actor_role TEXT,
  action TEXT NOT NULL,
  from_status TEXT,
  to_status TEXT,
  detail TEXT,
  correlation_id TEXT,
  at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_audit_sub ON audit_events(submission_id, id);

CREATE TABLE IF NOT EXISTS notification_outbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id TEXT NOT NULL UNIQUE,
  submission_id TEXT NOT NULL,
  recipient_id TEXT NOT NULL,
  payload TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('PENDING','SENDING','SENT','DEAD','RESOLVED')),
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TEXT NOT NULL,
  lease_until TEXT,
  last_error TEXT,
  last_http_status INTEGER,
  correlation_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_outbox_due ON notification_outbox(status, next_attempt_at);

CREATE TABLE IF NOT EXISTS alerts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  type TEXT NOT NULL,
  submission_id TEXT,
  severity TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('OPEN','ACKNOWLEDGED')),
  detail TEXT,
  created_at TEXT NOT NULL,
  acknowledged_by TEXT,
  acknowledged_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_alert_open ON alerts(type, submission_id) WHERE status = 'OPEN';
`;

export function openDb(file) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  db.exec(SCHEMA);
  const v = db.prepare('SELECT MAX(version) AS v FROM schema_migrations').get().v;
  if (!v) db.prepare('INSERT INTO schema_migrations(version, applied_at) VALUES (1, ?)').run(new Date().toISOString());
  return db;
}

export function tx(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function audit(db, { submissionId = null, actorId = null, actorRole = null, action, fromStatus = null, toStatus = null, detail = null, correlationId = null }) {
  db.prepare(`INSERT INTO audit_events (submission_id, actor_id, actor_role, action, from_status, to_status, detail, correlation_id, at)
              VALUES (?,?,?,?,?,?,?,?,?)`)
    .run(submissionId, actorId, actorRole, action, fromStatus, toStatus, detail ? JSON.stringify(detail) : null, correlationId, new Date().toISOString());
}

export function raiseAlert(db, { type, submissionId = null, severity = 'WARNING', detail = null }) {
  // Partial unique index keeps at most one OPEN alert per (type, submission).
  const r = db.prepare(`INSERT OR IGNORE INTO alerts (type, submission_id, severity, status, detail, created_at)
                        VALUES (?,?,?,'OPEN',?,?)`)
    .run(type, submissionId, severity, detail ? JSON.stringify(detail) : null, new Date().toISOString());
  return r.changes > 0;
}

// Week 16 recovery and rollback rehearsal (repeatable, controlled data, throwaway keys).
// Drill 1 - dependency outage + process crash:
//   notification service fails (503) -> retries -> circuit opens -> readiness DEGRADED -> API killed with SIGKILL
//   -> dependency restored -> API restarted on the same database -> leases reclaimed -> every notification SENT.
// Drill 2 - failed release + rollback:
//   backup (VACUUM INTO) -> "release N+1" started with a broken configuration -> fails closed (exit 78)
//   -> rollback to release N configuration -> ready again -> data verified against the backup.
// Drill 3 - destructive change + restore from backup:
//   simulated bad migration deletes outbox rows -> verification query detects it -> stop -> restore backup
//   -> restart -> counts and integrity_check match the backup.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { openDb } from '../src/db.js';
import { seed } from './seed.js';
import { startReceiver } from '../src/notify-sim/receiver.js';
import { createLogger } from '../src/logger.js';

const outDir = path.resolve(process.argv[2] || '../evidence/week16');
const backendDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pv-drill-'));
const rnd = () => crypto.randomBytes(32).toString('base64');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const timeline = [];
const t0 = Date.now();
const step = (event, detail = {}) => { const e = { tPlusMs: Date.now() - t0, at: new Date().toISOString(), event, ...detail }; timeline.push(e); console.log(JSON.stringify(e)); };

const notifyKey = rnd();
const simLines = [];
const receiver = await startReceiver({ signingKey: Buffer.from(notifyKey, 'base64'), log: createLogger({ service: 'notify-sim', sink: (l) => simLines.push(l) }), port: 0 });
const dbFile = path.join(tmp, 'drill.db');
const password = crypto.randomBytes(12).toString('base64url');
{ const db = openDb(dbFile); seed(db, password); db.close(); }
const port = 19500 + Math.floor(Math.random() * 400);
const releaseN = {
  PATH: process.env.PATH, NODE_ENV: 'development', BUILD_ID: 'release-N (week15-hardened)', HOST: '127.0.0.1', PORT: String(port), DB_FILE: dbFile, LOG_LEVEL: 'info',
  TOKEN_SIGNING_KEY: rnd(), REF_ENCRYPTION_KEYS: `k1:${rnd()}`, REF_FINGERPRINT_KEY: rnd(), NOTIFY_SIGNING_KEY: notifyKey,
  NOTIFY_URL: `http://127.0.0.1:${receiver.port}/notify`, NOTIFY_BASE_DELAY_MS: '200', NOTIFY_MAX_DELAY_MS: '1000', NOTIFY_MAX_ATTEMPTS: '10',
  NOTIFY_POLL_MS: '100', NOTIFY_LEASE_MS: '1500', NOTIFY_BREAKER_THRESHOLD: '3', NOTIFY_BREAKER_COOLDOWN_MS: '1500', ASSIGN_POLL_MS: '200',
};
const apiLog = fs.createWriteStream(path.join(outDir, `recovery-drill-api-logs-${new Date(t0).toISOString().replace(/[:.]/g, '-')}.jsonl`));
function startApi(env) {
  const p = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'src/server.js'], { cwd: backendDir, env, stdio: ['ignore', 'pipe', 'pipe'] });
  p.stdout.on('data', (d) => apiLog.write(d));
  p.stderr.on('data', (d) => apiLog.write(d));
  return p;
}
const base = `http://127.0.0.1:${port}`;
async function call(method, p, { token, body, headers = {} } = {}) {
  try {
    const r = await fetch(base + p, { method, headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(3000) });
    const t = await r.text();
    return { status: r.status, body: t ? JSON.parse(t) : null };
  } catch (e) { return { status: 0, error: e.cause?.code || e.name }; }
}
async function waitReady(ms = 10000, want = ['UP', 'DEGRADED']) {
  const end = Date.now() + ms;
  while (Date.now() < end) { const r = await call('GET', '/health/ready'); if (r.status === 200 && want.includes(r.body.status)) return r.body.status; await sleep(100); }
  return null;
}
const counts = (file) => {
  const db = new DatabaseSync(file, { readOnly: true });
  const c = {
    submissions: db.prepare('SELECT COUNT(*) c FROM submissions').get().c,
    outbox: db.prepare('SELECT COUNT(*) c FROM notification_outbox').get().c,
    audit: db.prepare('SELECT COUNT(*) c FROM audit_events').get().c,
    integrity: db.prepare('PRAGMA integrity_check').get().integrity_check,
  };
  db.close();
  return c;
};

// ===================== Drill 1 =====================
let api = startApi(releaseN);
step('drill1.api_started', { release: releaseN.BUILD_ID, ready: await waitReady() });
const login = async (u) => (await call('POST', '/api/v1/auth/login', { body: { username: u, password } })).body.accessToken;
const [s1, s2, v1, v2, st] = [await login('student1'), await login('student2'), await login('verifier1'), await login('verifier2'), await login('staff1')];
receiver.faults.transientFailures = 100000; receiver.faults.status = 503;
step('drill1.dependency_outage_injected', { notificationService: 'HTTP 503 on every call' });
const today = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
const ids = [];
for (let i = 0; i < 6; i++) {
  const c = await call('POST', '/api/v1/submissions', { token: i % 2 ? s2 : s1, body: { reference: `DR-${Date.now().toString().slice(-6)}${i}0001`, channel: 'MAYA', amountCentavos: 120000, paidOn: today, purpose: 'TUITION' }, headers: { 'idempotency-key': crypto.randomUUID() } });
  ids.push(c.body.id);
}
await sleep(500);
for (const v of [v1, v2]) {
  for (const it of (await call('GET', '/api/v1/queue', { token: v })).body.items) {
    await call('POST', `/api/v1/queue/${it.id}/decision`, { token: v, body: { decision: 'VERIFY', version: it.version } });
  }
}
step('drill1.items_verified', { submissions: ids.length });
let degraded = null;
for (let i = 0; i < 50 && !degraded; i++) { const r = await call('GET', '/health/ready'); if (r.body?.status === 'DEGRADED') degraded = r.body; else await sleep(100); }
const m1 = (await call('GET', '/api/v1/metrics', { token: st })).body;
step('drill1.health_during_outage', { readiness: degraded, outbox: m1.notifications.outbox, dispatcher: m1.notifications.dispatcher });
api.kill('SIGKILL');
await new Promise((r) => api.once('exit', r));
const crashState = counts(dbFile);
const dbc = new DatabaseSync(dbFile, { readOnly: true });
const outboxAtCrash = Object.fromEntries(dbc.prepare('SELECT status, COUNT(*) c FROM notification_outbox GROUP BY status').all().map((r) => [r.status, r.c]));
dbc.close();
step('drill1.api_killed_SIGKILL', { dbAfterCrash: crashState, outboxAtCrash });
receiver.faults.transientFailures = 0;
step('drill1.dependency_restored');
const restartAt = Date.now();
api = startApi(releaseN);
const readyAfter = await waitReady();
step('drill1.api_restarted_same_database', { ready: readyAfter, restartToReadyMs: Date.now() - restartAt });
let allSent = false;
for (let i = 0; i < 200 && !allSent; i++) {
  const db = new DatabaseSync(dbFile, { readOnly: true });
  const pending = db.prepare(`SELECT COUNT(*) c FROM notification_outbox WHERE status != 'SENT'`).get().c;
  db.close();
  allSent = pending === 0;
  if (!allSent) await sleep(100);
}
const delivered = [...receiver.seen.values()].filter((d) => ids.includes(d.submissionId)).length;
step('drill1.recovered', { allNotificationsSent: allSent, distinctDeliveredForDrillItems: delivered, expected: ids.length, restartToAllSentMs: Date.now() - restartAt, submissionsBeforeCrash: crashState.submissions, submissionsAfterRecovery: counts(dbFile).submissions });

// ===================== Drill 2 =====================
const backupFile = path.join(tmp, 'backup-before-release-N+1.db');
{ const db = new DatabaseSync(dbFile); db.exec(`VACUUM INTO '${backupFile}'`); db.close(); }
const backupCounts = counts(backupFile);
step('drill2.backup_taken', { method: 'VACUUM INTO', backupCounts });
api.kill('SIGTERM');
await new Promise((r) => api.once('exit', r));
const badRelease = { ...releaseN, BUILD_ID: 'release-N+1 (bad config)', REF_ENCRYPTION_KEYS: 'k1:CHANGE_ME' };
const bad = startApi(badRelease);
const badExit = await new Promise((r) => bad.once('exit', (code) => r(code)));
step('drill2.release_N+1_failed_closed', { exitCode: badExit, readyProbe: (await call('GET', '/health/ready')).status === 0 ? 'no listener (refused)' : 'unexpected' });
const rbAt = Date.now();
api = startApi(releaseN);
const rbReady = await waitReady();
step('drill2.rolled_back_to_release_N', { ready: rbReady, rollbackToReadyMs: Date.now() - rbAt, dataAfterRollback: counts(dbFile), matchesBackup: JSON.stringify(counts(dbFile)) === JSON.stringify(backupCounts) });

// ===================== Drill 3 =====================
api.kill('SIGTERM');
await new Promise((r) => api.once('exit', r));
{ const db = new DatabaseSync(dbFile); db.exec(`DELETE FROM notification_outbox WHERE id % 2 = 0`); db.close(); }
const damaged = counts(dbFile);
step('drill3.destructive_change_applied', { simulated: 'bad migration deleted half of notification_outbox', afterDamage: damaged, detectedByVerification: damaged.outbox !== backupCounts.outbox });
const restoreAt = Date.now();
for (const f of [dbFile, `${dbFile}-wal`, `${dbFile}-shm`]) fs.rmSync(f, { force: true });
fs.copyFileSync(backupFile, dbFile);
api = startApi(releaseN);
const rsReady = await waitReady();
const restored = counts(dbFile);
step('drill3.restored_from_backup', { ready: rsReady, restoreToReadyMs: Date.now() - restoreAt, restored, matchesBackup: JSON.stringify(restored) === JSON.stringify(backupCounts) });
api.kill('SIGTERM');
await new Promise((r) => api.once('exit', r));
await new Promise((r) => receiver.server.close(r));
apiLog.end();

const summary = {
  generatedAt: new Date().toISOString(), node: process.version, environment: 'Linux build sandbox, single host, SQLite file database, fictional data',
  results: {
    drill1_crash_during_dependency_outage: timeline.find((e) => e.event === 'drill1.recovered'),
    drill2_failed_release_rollback: timeline.find((e) => e.event === 'drill2.rolled_back_to_release_N'),
    drill3_restore_from_backup: timeline.find((e) => e.event === 'drill3.restored_from_backup'),
  },
  timeline,
};
fs.writeFileSync(path.join(outDir, `recovery-drill-${new Date(t0).toISOString().replace(/[:.]/g, '-')}.json`), JSON.stringify(summary, null, 2));
fs.rmSync(tmp, { recursive: true, force: true });
const ok = summary.results.drill1_crash_during_dependency_outage?.allNotificationsSent && summary.results.drill2_failed_release_rollback?.matchesBackup && summary.results.drill3_restore_from_backup?.matchesBackup;
console.log(ok ? 'ALL DRILLS PASSED' : 'DRILL FAILURE');
process.exit(ok ? 0 : 1);

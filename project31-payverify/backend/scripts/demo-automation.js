// Week 13 automation evidence run (repeatable).
// Starts the real API + simulated notification service with real automation loops, using fictional
// data and throwaway random keys (never written to disk), then drives five controlled scenarios:
//   S1 success            - submit -> auto-assign -> verify -> notification SENT on attempt 1
//   S2 transient failure  - notification service returns 503 twice -> recovered by retry on attempt 3
//   S3 permanent failure  - recipient has no contact channel -> HTTP 422 -> dead letter -> staff alert
//   S4 duplicate reference- second student reuses a reference -> held as EXCEPTION + alert
//   S5 pending-review SLA - item left unreviewed past the SLA -> one overdue alert
// Output: evidence/<dir>/automation-run-<stamp>.jsonl (structured logs) and automation-summary-<stamp>.json
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '../src/config.js';
import { createLogger } from '../src/logger.js';
import { startServer } from '../src/server.js';
import { startReceiver } from '../src/notify-sim/receiver.js';
import { seed } from './seed.js';

const outDir = path.resolve(process.argv[2] || '../evidence/week13');
fs.mkdirSync(outDir, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const logPath = path.join(outDir, `automation-run-${stamp}.jsonl`);
const logStream = fs.createWriteStream(logPath);
const lines = [];
const sink = (line) => { lines.push(line); logStream.write(line + '\n'); };
const rnd = () => crypto.randomBytes(32).toString('base64');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const notifyKey = rnd();
const receiver = await startReceiver({ signingKey: Buffer.from(notifyKey, 'base64'), log: createLogger({ service: 'notify-sim', sink, buildId: 'demo' }), port: 0 });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pv-demo-'));
const cfg = loadConfig({
  NODE_ENV: 'development', BUILD_ID: process.env.BUILD_ID || 'demo-automation', PORT: '0', DB_FILE: path.join(tmp, 'demo.db'), LOG_LEVEL: 'info',
  TOKEN_SIGNING_KEY: rnd(), REF_ENCRYPTION_KEYS: `k1:${rnd()}`, REF_FINGERPRINT_KEY: rnd(), NOTIFY_SIGNING_KEY: notifyKey,
  NOTIFY_URL: `http://127.0.0.1:${receiver.port}/notify`,
  NOTIFY_BASE_DELAY_MS: '200', NOTIFY_MAX_DELAY_MS: '2000', NOTIFY_POLL_MS: '100', NOTIFY_MAX_ATTEMPTS: '4', NOTIFY_TIMEOUT_MS: '2000',
  ASSIGN_POLL_MS: '500', ALERT_SWEEP_MS: '500', PENDING_REVIEW_SLA_SECONDS: '3',
});
const log = createLogger({ level: 'info', sink, buildId: cfg.buildId });
const srv = await startServer({ cfg, log });
const password = crypto.randomBytes(12).toString('base64url');
seed(srv.ctx.db, password);

async function call(method, p, { token, body, headers = {} } = {}) {
  const h = { 'content-type': 'application/json', 'x-correlation-id': headers.cid || crypto.randomUUID(), ...headers };
  delete h.cid;
  if (token) h.authorization = `Bearer ${token}`;
  const r = await fetch(srv.baseUrl + p, { method, headers: h, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text();
  return { status: r.status, body: t ? JSON.parse(t) : null };
}
const login = async (u) => (await call('POST', '/api/v1/auth/login', { body: { username: u, password } })).body.accessToken;
const today = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
const sub = (ref) => ({ reference: ref, channel: 'GCASH', amountCentavos: 250000, paidOn: today, purpose: 'TUITION' });
const tokens = Object.fromEntries(await Promise.all(['student1', 'student2', 'student3', 'verifier1', 'verifier2', 'staff1'].map(async (u) => [u, await login(u)])));
const outbox = (id) => srv.ctx.db.prepare('SELECT status, attempts, last_error, last_http_status, event_id FROM notification_outbox WHERE submission_id=?').get(id);

async function waitFor(fn, ms = 15000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = await fn(); if (v) return v; await sleep(100); }
  throw new Error('timed out waiting for condition');
}
async function submitAndVerify(student, ref, cid) {
  const c = await call('POST', '/api/v1/submissions', { token: tokens[student], body: sub(ref), headers: { 'idempotency-key': crypto.randomUUID(), cid } });
  const assigned = await waitFor(async () => {
    for (const v of ['verifier1', 'verifier2']) {
      const q = await call('GET', '/api/v1/queue', { token: tokens[v] });
      const it = q.body.items.find((i) => i.id === c.body.id);
      if (it) return { v, it };
    }
    return null;
  });
  const d = await call('POST', `/api/v1/queue/${c.body.id}/decision`, { token: tokens[assigned.v], body: { decision: 'VERIFY', version: assigned.it.version }, headers: { cid } });
  return { id: c.body.id, assignee: assigned.v, decisionStatus: d.body.status };
}

const results = [];
function record(id, name, expected, actual, pass, extra = {}) {
  results.push({ id, name, expected, actual, result: pass ? 'PASS' : 'FAIL', ...extra });
  log.info('demo.scenario_result', { scenario: id, result: pass ? 'PASS' : 'FAIL', expected, actual });
}

// S1
{
  const cid = 'demo-s1-success';
  const r = await submitAndVerify('student1', 'GC-77001234-01', cid);
  const ob = await waitFor(() => { const o = outbox(r.id); return o && o.status === 'SENT' ? o : null; });
  record('S1', 'Normal path with notification', 'auto-assigned, VERIFIED, notification SENT on attempt 1', `assigned to ${r.assignee}, ${r.decisionStatus}, notification ${ob.status} on attempt ${ob.attempts}`, ob.attempts === 1, { correlationId: cid, eventId: ob.event_id });
}
// S2
{
  const cid = 'demo-s2-transient';
  await fetch(`http://127.0.0.1:${receiver.port}/__faults`, { method: 'POST', body: JSON.stringify({ transientFailures: 2, status: 503 }) });
  const r = await submitAndVerify('student2', 'GC-77001234-02', cid);
  const ob = await waitFor(() => { const o = outbox(r.id); return o && o.status === 'SENT' ? o : null; });
  record('S2', 'Transient failure recovered by retry', '2 x HTTP 503, then SENT on attempt 3', `notification ${ob.status} on attempt ${ob.attempts}; retry-scheduled log events for this eventId: ${lines.filter((l) => l.includes('notify.transient_failure_retry_scheduled') && l.includes(ob.event_id)).length}`, ob.attempts === 3, { correlationId: cid, eventId: ob.event_id });
}
// S3
{
  const cid = 'demo-s3-permanent';
  const r = await submitAndVerify('student3', 'GC-77001234-03', cid);
  const ob = await waitFor(() => { const o = outbox(r.id); return o && o.status === 'DEAD' ? o : null; });
  const alerts = await call('GET', '/api/v1/alerts', { token: tokens.staff1 });
  const dl = await call('GET', '/api/v1/notifications/dead-letters', { token: tokens.staff1 });
  const alerted = alerts.body.items.some((a) => a.type === 'NOTIFICATION_DEAD_LETTER' && a.submissionId === r.id);
  const inDl = dl.body.items.some((d) => d.submissionId === r.id);
  record('S3', 'Permanent failure routed for human action', 'HTTP 422 RECIPIENT_UNREACHABLE, no retry, DEAD, staff alert + dead-letter entry',
    `HTTP ${ob.last_http_status}, attempts ${ob.attempts}, status ${ob.status}, staff alert ${alerted ? 'present' : 'missing'}, dead-letter ${inDl ? 'listed' : 'missing'}`,
    ob.attempts === 1 && ob.status === 'DEAD' && alerted && inDl, { correlationId: cid, eventId: ob.event_id });
}
// S4
{
  const cid = 'demo-s4-duplicate';
  const c = await call('POST', '/api/v1/submissions', { token: tokens.student2, body: sub('GC-77001234-01'), headers: { 'idempotency-key': crypto.randomUUID(), cid } });
  const alerts = await call('GET', '/api/v1/alerts', { token: tokens.staff1 });
  const alerted = alerts.body.items.some((a) => a.type === 'DUPLICATE_REFERENCE' && a.submissionId === c.body.id);
  record('S4', 'Duplicate reference detection', 'second student\'s submission held as EXCEPTION, DUPLICATE_REFERENCE alert', `HTTP ${c.status}, status ${c.body.status}, alert ${alerted ? 'present' : 'missing'}`, c.body.status === 'EXCEPTION' && alerted, { correlationId: cid });
}
// S5
{
  const cid = 'demo-s5-sla';
  const c = await call('POST', '/api/v1/submissions', { token: tokens.student1, body: sub('GC-77001234-05'), headers: { 'idempotency-key': crypto.randomUUID(), cid } });
  const alert = await waitFor(async () => (await call('GET', '/api/v1/alerts', { token: tokens.staff1 })).body.items.find((a) => a.type === 'PENDING_REVIEW_OVERDUE' && a.submissionId === c.body.id), 10000);
  await sleep(1200);
  const count = srv.ctx.db.prepare(`SELECT COUNT(*) c FROM alerts WHERE type='PENDING_REVIEW_OVERDUE' AND submission_id=?`).get(c.body.id).c;
  record('S5', 'Pending-review alert', 'one PENDING_REVIEW_OVERDUE alert after SLA (3 s in demo config), no duplicates on later sweeps', `alert raised at age ${alert.detail.ageSeconds}s; alerts for item after further sweeps: ${count}`, count === 1, { correlationId: cid });
}

const metrics = (await call('GET', '/api/v1/metrics', { token: tokens.staff1 })).body;
const summary = { generatedAt: new Date().toISOString(), node: process.version, platform: `${os.platform()} ${os.release()} ${os.arch()}`, build: cfg.buildId,
  config: { maxAttempts: cfg.notify.maxAttempts, baseDelayMs: cfg.notify.baseDelayMs, maxDelayMs: cfg.notify.maxDelayMs, timeoutMs: cfg.notify.timeoutMs, slaSeconds: cfg.alerts.pendingReviewSlaSeconds },
  results, dispatcherStats: metrics.notifications.dispatcher, outbox: metrics.notifications.outbox, queue: metrics.queue, openAlerts: metrics.alerts.open, logFile: path.basename(logPath) };
fs.writeFileSync(path.join(outDir, `automation-summary-${stamp}.json`), JSON.stringify(summary, null, 2));
await srv.stop();
await new Promise((r) => receiver.server.close(r));
logStream.end();
fs.rmSync(tmp, { recursive: true, force: true });
console.table(results.map(({ id, name, result, actual }) => ({ id, name, result, actual })));
console.log(`Logs: ${logPath}`);
process.exit(results.every((r) => r.result === 'PASS') ? 0 : 1);

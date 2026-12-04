// Week 16 workload test (repeatable). Runs the API and the simulated notification service as separate
// processes, drives a closed-loop workload with keep-alive connections, and samples /metrics and
// /health/ready once per second. LOCAL RESULTS ONLY - not evidence of production capacity.
//
// Usage: node scripts/perf.js --env B --profile ordinary --duration 45 [--out ../evidence/week16]
//   --env A  development profile: HTTP, LOG_LEVEL=debug
//   --env B  staging-like profile: HTTPS (TLS 1.3, self-signed), NODE_ENV=production, LOG_LEVEL=info
//   --profile ordinary  10 student sessions (think 1000 ms) + 2 verifiers (think 1500 ms) + 1 staff monitor
//   --profile peak      50 student sessions (think 250 ms)  + 4 verifiers (think 500 ms)  + 1 staff monitor
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import https from 'node:https';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { openDb } from '../src/db.js';
import { seed, DEMO_USERS } from './seed.js';

const args = Object.fromEntries(process.argv.slice(2).reduce((a, v, i, arr) => (v.startsWith('--') ? [...a, [v.slice(2), arr[i + 1]]] : a), []));
const envName = args.env || 'B';
const profileName = args.profile || 'ordinary';
const durationS = Number(args.duration || 45);
const outDir = path.resolve(args.out || '../evidence/week16');
const PROFILES = {
  ordinary: { students: 10, studentThinkMs: 1000, verifiers: 2, verifierThinkMs: 1500 },
  peak: { students: 50, studentThinkMs: 250, verifiers: 4, verifierThinkMs: 500 },
};
const profile = PROFILES[profileName];
if (!profile || !['A', 'B'].includes(envName)) { console.error('bad --env/--profile'); process.exit(2); }

const here = path.dirname(fileURLToPath(import.meta.url));
const backendDir = path.resolve(here, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pv-perf-'));
const rnd = () => crypto.randomBytes(32).toString('base64');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tlsOn = envName === 'B';

// ---- setup: keys, cert, users ----
const notifyKey = rnd();
let ca = null;
if (tlsOn) {
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-keyout', path.join(tmp, 'k.pem'), '-out', path.join(tmp, 'c.pem'),
    '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1'], { stdio: 'ignore' });
  ca = fs.readFileSync(path.join(tmp, 'c.pem'));
}
const password = crypto.randomBytes(12).toString('base64url');
const dbFile = path.join(tmp, 'perf.db');
{
  const db = openDb(dbFile);
  const extra = [];
  for (let i = 1; i <= profile.students; i++) extra.push({ username: `loadstudent${String(i).padStart(2, '0')}`, display: `Load Student ${i} (fictional)`, role: 'STUDENT', channel: 'EMAIL_SIM' });
  for (let i = 3; i <= profile.verifiers; i++) extra.push({ username: `verifier${i}`, display: `Load Verifier ${i}`, role: 'VERIFIER', channel: null });
  seed(db, password, [...DEMO_USERS, ...extra]);
  db.close();
}
const apiPort = 18000 + Math.floor(Math.random() * 1000);
const simPort = apiPort + 1000;
const childEnv = {
  PATH: process.env.PATH, NODE_ENV: tlsOn ? 'production' : 'development', BUILD_ID: process.env.BUILD_ID || `perf-${envName}`,
  HOST: '127.0.0.1', PORT: String(apiPort), DB_FILE: dbFile, LOG_LEVEL: tlsOn ? 'info' : 'debug', LOG_FILE: path.join(tmp, 'api.log'),
  ...(tlsOn ? { TLS_CERT_FILE: path.join(tmp, 'c.pem'), TLS_KEY_FILE: path.join(tmp, 'k.pem') } : {}),
  TOKEN_SIGNING_KEY: rnd(), REF_ENCRYPTION_KEYS: `k1:${rnd()}`, REF_FINGERPRINT_KEY: rnd(), NOTIFY_SIGNING_KEY: notifyKey,
  NOTIFY_URL: `http://127.0.0.1:${simPort}/notify`, ASSIGN_POLL_MS: '1000', ALERT_SWEEP_MS: '5000', ASSIGN_MAX_LOAD: '1000',
  LOGIN_MAX_FAILURES: '50',
};
const sim = spawn(process.execPath, ['src/notify-sim/server.js'], { cwd: backendDir, env: { PATH: process.env.PATH, NOTIFY_SIGNING_KEY: notifyKey, NOTIFY_SIM_PORT: String(simPort), LOG_LEVEL: 'warn' }, stdio: 'ignore' });
const api = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'src/server.js'], { cwd: backendDir, env: childEnv, stdio: ['ignore', 'ignore', 'pipe'] });
let apiStderr = '';
api.stderr.on('data', (d) => { apiStderr += d; });

const agent = tlsOn ? new https.Agent({ keepAlive: true, maxSockets: 200, ca }) : new http.Agent({ keepAlive: true, maxSockets: 200 });
const mod = tlsOn ? https : http;
function call(method, p, { token, body, headers = {} } = {}) {
  return new Promise((resolve) => {
    const data = body ? JSON.stringify(body) : undefined;
    const t0 = performance.now();
    const r = mod.request({ host: '127.0.0.1', port: apiPort, path: p, method, agent, servername: 'localhost',
      headers: { ...(data ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers } }, (res) => {
      let b = '';
      res.on('data', (c) => { b += c; });
      res.on('end', () => resolve({ status: res.statusCode, ms: performance.now() - t0, body: b ? JSON.parse(b) : null }));
    });
    r.on('error', (e) => resolve({ status: 0, ms: performance.now() - t0, error: e.code || e.message }));
    r.setTimeout(10000, () => r.destroy(new Error('CLIENT_TIMEOUT')));
    if (data) r.write(data);
    r.end();
  });
}

for (let i = 0; i < 100; i++) { // wait for readiness
  const r = await call('GET', '/health/ready');
  if (r.status === 200) break;
  await sleep(100);
  if (i === 99) { console.error('API did not become ready', apiStderr); process.exit(1); }
}

// ---- login (measured separately: scrypt is deliberately expensive) ----
const loginTimes = [];
async function login(u) { const r = await call('POST', '/api/v1/auth/login', { body: { username: u, password } }); loginTimes.push(r.ms); return r.body.accessToken; }
const studentNames = Array.from({ length: profile.students }, (_, i) => `loadstudent${String(i + 1).padStart(2, '0')}`);
const verifierNames = Array.from({ length: profile.verifiers }, (_, i) => `verifier${i + 1}`);
const studentTokens = [];
for (const u of studentNames) studentTokens.push(await login(u));
const verifierTokens = [];
for (const u of verifierNames) verifierTokens.push(await login(u));
const staffToken = await login('staff1');

// ---- workload ----
const samples = []; // { op, status, ms }
const record = (op, r) => samples.push({ op, status: r.status, ms: r.ms, error: r.error });
let running = true;
const today = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
let seq = 0;
const jitter = (ms) => ms * (0.5 + Math.random());

async function studentLoop(token, idx) {
  while (running) {
    const ref = `LD${String(idx).padStart(2, '0')}-${Date.now().toString().slice(-7)}${String(++seq).padStart(5, '0')}`;
    record('submit', await call('POST', '/api/v1/submissions', { token, body: { reference: ref, channel: 'GCASH', amountCentavos: 100000 + (seq % 5000), paidOn: today, purpose: 'TUITION' }, headers: { 'idempotency-key': crypto.randomUUID() } }));
    await sleep(jitter(profile.studentThinkMs));
    for (let k = 0; k < 3 && running; k++) {
      const list = await call('GET', '/api/v1/submissions', { token });
      record('list_own', list);
      const first = list.body?.items?.[0];
      await sleep(jitter(profile.studentThinkMs));
      if (first && running) { record('get_own', await call('GET', `/api/v1/submissions/${first.id}`, { token })); await sleep(jitter(profile.studentThinkMs)); }
    }
  }
}
async function verifierLoop(token) {
  while (running) {
    const q = await call('GET', '/api/v1/queue', { token });
    record('queue_list', q);
    const item = q.body?.items?.[0];
    if (item) {
      const d = await call('GET', `/api/v1/queue/${item.id}`, { token });
      record('queue_detail', d);
      const decision = Math.random() < 0.85 ? { decision: 'VERIFY' } : { decision: 'REJECT', reasonCode: 'AMOUNT_MISMATCH' };
      record('decision', await call('POST', `/api/v1/queue/${item.id}/decision`, { token, body: { ...decision, version: d.body?.version ?? item.version } }));
    }
    await sleep(jitter(profile.verifierThinkMs));
  }
}
const monitor = [];
async function monitorLoop() {
  let prevCpu = null;
  let prevT = null;
  while (running) {
    const t = Date.now();
    const [m, h] = await Promise.all([call('GET', '/api/v1/metrics', { token: staffToken }), call('GET', '/health/ready')]);
    if (m.status === 200) {
      const cpu = m.body.process.cpuUserMs + m.body.process.cpuSystemMs;
      const cpuPct = prevCpu === null ? null : +((100 * (cpu - prevCpu)) / (t - prevT)).toFixed(1);
      prevCpu = cpu; prevT = t;
      monitor.push({ t: new Date(t).toISOString(), ready: h.body?.status ?? `HTTP_${h.status}`, healthMs: +h.ms.toFixed(1), rssMb: m.body.process.rssMb, heapUsedMb: m.body.process.heapUsedMb, cpuPct,
        queueDepth: m.body.queue.depth, outboxPending: (m.body.notifications.outbox.PENDING || 0) + (m.body.notifications.outbox.SENDING || 0), sent: m.body.notifications.outbox.SENT || 0, openAlerts: m.body.alerts.open });
    } else {
      monitor.push({ t: new Date(t).toISOString(), ready: h.body?.status ?? `HTTP_${h.status}`, metricsStatus: m.status });
    }
    await sleep(1000);
  }
}

const startedAt = new Date();
const t0 = performance.now();
const loops = [
  ...studentTokens.map((t, i) => studentLoop(t, i + 1)),
  ...verifierTokens.map((t) => verifierLoop(t)),
  monitorLoop(),
];
await sleep(durationS * 1000);
running = false;
await Promise.all(loops);
const elapsedS = (performance.now() - t0) / 1000;

// ---- summarize ----
const pct = (arr, p) => { if (!arr.length) return null; const s = [...arr].sort((a, b) => a - b); return +s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))].toFixed(1); };
const byOp = {};
for (const s of samples) (byOp[s.op] ||= []).push(s);
const ops = Object.fromEntries(Object.entries(byOp).map(([op, arr]) => {
  const ms = arr.map((s) => s.ms);
  const codes = {};
  for (const s of arr) codes[s.status] = (codes[s.status] || 0) + 1;
  return [op, { count: arr.length, p50: pct(ms, 50), p95: pct(ms, 95), p99: pct(ms, 99), max: +Math.max(...ms).toFixed(1), statusCodes: codes }];
}));
const all = samples.map((s) => s.ms);
const serverErrors = samples.filter((s) => s.status >= 500).length;
const transportErrors = samples.filter((s) => s.status === 0).length;
const conflicts = samples.filter((s) => s.status === 409).length;
const rss = monitor.filter((m) => m.rssMb).map((m) => m.rssMb);
const cpu = monitor.filter((m) => m.cpuPct !== null && m.cpuPct !== undefined).map((m) => m.cpuPct);
const notReady = monitor.filter((m) => m.ready !== 'UP').length;

// let the dispatcher finish, then read final counts
await sleep(1500);
const finalMetrics = (await call('GET', '/api/v1/metrics', { token: staffToken })).body;

const result = {
  label: `env ${envName} / ${profileName}`,
  disclaimer: 'Local, single-machine test of a prototype. Not evidence of production capacity.',
  startedAt: startedAt.toISOString(), durationSeconds: +elapsedS.toFixed(1),
  environment: { name: envName === 'A' ? 'A - development profile (HTTP, debug logging)' : 'B - staging-like profile (HTTPS TLS 1.3 self-signed, NODE_ENV=production, info logging)',
    machine: `${os.cpus().length} vCPU (${os.cpus()[0]?.model?.trim()}), ${(os.totalmem() / 1073741824).toFixed(1)} GB RAM, ${os.platform()} ${os.release()}`,
    node: process.version, database: 'SQLite file (WAL) on local disk', clientAndServerOnSameHost: true, build: childEnv.BUILD_ID },
  workload: { profile: profileName, ...profile, mix: 'student: submit, then 3 x (list own, get one) with think time; verifier: poll queue, open detail, decide (85% verify / 15% reject); staff: /metrics + /health/ready every 1 s' },
  login: { count: loginTimes.length, p50: pct(loginTimes, 50), p95: pct(loginTimes, 95), note: 'scrypt password hashing; measured before the timed window' },
  totals: { requests: samples.length, throughputRps: +(samples.length / elapsedS).toFixed(1), p50: pct(all, 50), p95: pct(all, 95), p99: pct(all, 99), max: +Math.max(...all).toFixed(1),
    serverErrors5xx: serverErrors, transportErrors, errorRatePct: +((100 * (serverErrors + transportErrors)) / samples.length).toFixed(3), expectedConflicts409: conflicts },
  operations: ops,
  resources: { rssMbMax: rss.length ? Math.max(...rss) : null, rssMbStart: rss[0] ?? null, rssMbEnd: rss.at(-1) ?? null, cpuPctAvg: cpu.length ? +(cpu.reduce((a, b) => a + b, 0) / cpu.length).toFixed(1) : null, cpuPctMax: cpu.length ? Math.max(...cpu) : null, note: 'CPU % of one core for the API process' },
  health: { samples: monitor.length, notUpSamples: notReady, healthCheckMsP95: pct(monitor.map((m) => m.healthMs).filter(Boolean), 95) },
  backlogAtEnd: { queueDepth: finalMetrics.queue.depth, notificationsPendingAfter1_5s: (finalMetrics.notifications.outbox.PENDING || 0) + (finalMetrics.notifications.outbox.SENDING || 0), notificationsSent: finalMetrics.notifications.outbox.SENT || 0, deadLetters: finalMetrics.notifications.outbox.DEAD || 0 },
  monitorTimeline: monitor,
};
fs.mkdirSync(outDir, { recursive: true });
const file = path.join(outDir, `perf-env${envName}-${profileName}-${startedAt.toISOString().replace(/[:.]/g, '-')}.json`);
fs.writeFileSync(file, JSON.stringify(result, null, 2));
api.kill('SIGTERM');
sim.kill('SIGTERM');
await sleep(300);
fs.rmSync(tmp, { recursive: true, force: true });
const { monitorTimeline, operations, ...brief } = result;
console.log(JSON.stringify(brief, null, 1));
console.table(Object.fromEntries(Object.entries(operations).map(([k, v]) => [k, { count: v.count, p50: v.p50, p95: v.p95, p99: v.p99, max: v.max }])));
console.log('Saved', file);
process.exit(0);

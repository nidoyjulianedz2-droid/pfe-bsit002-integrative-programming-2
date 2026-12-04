// Week 14 secure-exchange evidence run (repeatable). All keys are random and live only in memory.
// Records: HTTPS/TLS parameters, plain-HTTP refusal, fail-closed configuration, adverse requests
// (altered / expired / invalid-key / missing token, forbidden roles, invalid input, tampered and
// replayed notification messages), encrypted-at-rest sample, and a redacted configuration listing.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import https from 'node:https';
import http from 'node:http';
import tls from 'node:tls';
import { execFileSync, spawnSync } from 'node:child_process';
import { loadConfig } from '../src/config.js';
import { createLogger } from '../src/logger.js';
import { startServer } from '../src/server.js';
import { startReceiver } from '../src/notify-sim/receiver.js';
import { signToken } from '../src/security/tokens.js';
import { signBody } from '../src/security/message-signing.js';
import { seed } from './seed.js';

const outDir = path.resolve(process.argv[2] || '../evidence/week14');
fs.mkdirSync(outDir, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pv-sec-'));
const rnd = () => crypto.randomBytes(32).toString('base64');
const lines = [];
const sink = (l) => lines.push(l);

// 1. Throwaway self-signed certificate for localhost
execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-keyout', path.join(tmp, 'k.pem'), '-out', path.join(tmp, 'c.pem'),
  '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1'], { stdio: 'ignore' });
const ca = fs.readFileSync(path.join(tmp, 'c.pem'));

const notifyKey = rnd();
const receiver = await startReceiver({ signingKey: Buffer.from(notifyKey, 'base64'), log: createLogger({ service: 'notify-sim', sink }), port: 0 });
const env = {
  NODE_ENV: 'production', BUILD_ID: process.env.BUILD_ID || 'security-evidence', PORT: '0', DB_FILE: path.join(tmp, 'sec.db'), LOG_LEVEL: 'info',
  TLS_CERT_FILE: path.join(tmp, 'c.pem'), TLS_KEY_FILE: path.join(tmp, 'k.pem'),
  TOKEN_SIGNING_KEY: rnd(), REF_ENCRYPTION_KEYS: `k1:${rnd()}`, REF_FINGERPRINT_KEY: rnd(), NOTIFY_SIGNING_KEY: notifyKey,
  NOTIFY_URL: `http://127.0.0.1:${receiver.port}/notify`, CORS_ORIGINS: 'http://localhost:5000',
};
const cfg = loadConfig(env);
const srv = await startServer({ cfg, log: createLogger({ sink, buildId: cfg.buildId }), startLoops: false });
const password = crypto.randomBytes(12).toString('base64url');
seed(srv.ctx.db, password);
const port = srv.port;

function req(method, p, { token, body, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const data = body !== undefined ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined;
    const r = https.request({ host: '127.0.0.1', port, path: p, method, ca, servername: 'localhost',
      headers: { ...(data ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers } }, (res) => {
      let b = '';
      res.on('data', (c) => { b += c; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: b ? JSON.parse(b) : null }));
    });
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
}
const login = async (u) => (await req('POST', '/api/v1/auth/login', { body: { username: u, password } })).body.accessToken;

// 2. TLS parameters
const tlsInfo = await new Promise((resolve) => {
  const s = tls.connect({ host: '127.0.0.1', port, ca, servername: 'localhost' }, () => {
    const info = { protocol: s.getProtocol(), cipher: s.getCipher().name, certificateSubject: s.getPeerCertificate().subject.CN, authorized: s.authorized };
    s.end();
    resolve(info);
  });
});
// 3. Plain HTTP to the HTTPS port is not served
const plain = await new Promise((resolve) => {
  const r = http.get({ host: '127.0.0.1', port, path: '/health/live' }, (res) => resolve({ refused: false, status: res.statusCode }));
  r.on('error', (e) => resolve({ refused: true, error: e.code || e.message }));
  r.setTimeout(3000, () => { r.destroy(); resolve({ refused: true, error: 'TIMEOUT' }); });
});
// 3b. Untrusted certificate is rejected by a correctly configured client
const untrusted = await new Promise((resolve) => {
  const r = https.get({ host: '127.0.0.1', port, path: '/health/live' }, (res) => resolve({ rejected: false, status: res.statusCode }));
  r.on('error', (e) => resolve({ rejected: true, error: e.code }));
});

// 4. Fail-closed configuration: server process with a placeholder secret
const failClosed = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', 'src/server.js'], {
  env: { PATH: process.env.PATH, TOKEN_SIGNING_KEY: 'CHANGE_ME', REF_ENCRYPTION_KEYS: 'k1:CHANGE_ME', REF_FINGERPRINT_KEY: 'CHANGE_ME', NOTIFY_SIGNING_KEY: 'CHANGE_ME' },
  encoding: 'utf8', timeout: 10000,
});

// 5. Adverse request matrix
const [s1, s2, v1, v2, st] = await Promise.all(['student1', 'student2', 'verifier1', 'verifier2', 'staff1'].map(login));
const today = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
const created = await req('POST', '/api/v1/submissions', { token: s1, body: { reference: 'GC-55001122-AA', channel: 'GCASH', amountCentavos: 50000, paidOn: today, purpose: 'TUITION' }, headers: { 'idempotency-key': crypto.randomUUID() } });
(await import('../src/automation/assigner.js')).runAssignment(srv.ctx, {});
const inV1 = (await req('GET', '/api/v1/queue', { token: v1 })).body.items.some((i) => i.id === created.body.id);
const notAssignee = inV1 ? v2 : v1;
const s1User = srv.ctx.db.prepare(`SELECT id, role FROM users WHERE username='student1'`).get();
const [hd, pl, sg] = s1.split('.');
const altered = `${hd}.${Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(pl, 'base64url')), role: 'STAFF' })).toString('base64url')}.${sg}`;
const expired = signToken(s1User, cfg.tokenSigningKey, 60, Date.now() - 3600e3).token;
const wrongKey = signToken(s1User, crypto.randomBytes(32), 600).token;

const cases = [
  ['SEC-01', 'Valid student token reads own submissions', 'GET', '/api/v1/submissions', { token: s1 }, 200],
  ['SEC-02', 'No token', 'GET', '/api/v1/submissions', {}, 401],
  ['SEC-03', 'Altered token (role changed to STAFF in payload)', 'GET', '/api/v1/alerts', { token: altered }, 401],
  ['SEC-04', 'Expired token', 'GET', '/api/v1/submissions', { token: expired }, 401],
  ['SEC-05', 'Token signed with an invalid key', 'GET', '/api/v1/submissions', { token: wrongKey }, 401],
  ['SEC-06', 'Student calls verifier queue (forbidden role)', 'GET', '/api/v1/queue', { token: s1 }, 403],
  ['SEC-07', "Student reads another student's submission", 'GET', `/api/v1/submissions/${created.body.id}`, { token: s2 }, 404],
  ['SEC-08', 'Verifier opens item assigned to someone else', 'GET', `/api/v1/queue/${created.body.id}`, { token: notAssignee }, 403],
  ['SEC-09', 'Verifier calls staff dead-letter list', 'GET', '/api/v1/notifications/dead-letters', { token: v1 }, 403],
  ['SEC-10', 'Invalid input (reference with markup, extra personal field)', 'POST', '/api/v1/submissions', { token: s1, body: { reference: '<script>', channel: 'GCASH', amountCentavos: 50000, paidOn: today, purpose: 'TUITION', payerName: 'x' }, headers: { 'idempotency-key': crypto.randomUUID() } }, 422],
  ['SEC-11', 'Wrong password', 'POST', '/api/v1/auth/login', { body: { username: 'student1', password: 'not-the-password' } }, 401], // scan:allow
];
const matrix = [];
for (const [id, name, method, p, opts, expected] of cases) {
  const r = await req(method, p, opts);
  matrix.push({ id, name, request: `${method} ${p.replace(/[0-9a-f-]{36}/, '{id}')}`, expectedStatus: expected, actualStatus: r.status, errorCode: r.body?.error?.code ?? null, result: r.status === expected ? 'PASS' : 'FAIL' });
}

// 6. Message authentication at the notification receiver
const nurl = new URL(cfg.notify.url);
async function notify(body, { key = cfg.notify.signingKey, ts, tamper = false } = {}) {
  const s = signBody(body, key, ts);
  const r = await fetch(nurl, { method: 'POST', headers: { 'x-pv-timestamp': s.timestamp, 'x-pv-signature': s.signature }, body: tamper ? body.replace('VERIFIED', 'REJECTED') : body });
  return { status: r.status, body: await r.json() };
}
const msg = JSON.stringify({ eventId: crypto.randomUUID(), submissionId: 'demo', status: 'VERIFIED', recipientChannel: 'EMAIL_SIM' });
for (const [id, name, fn, expected] of [
  ['SEC-12', 'Signed notification accepted', () => notify(msg), 202],
  ['SEC-13', 'Altered notification body rejected', () => notify(JSON.stringify({ eventId: crypto.randomUUID(), status: 'VERIFIED', recipientChannel: 'EMAIL_SIM' }), { tamper: true }), 401],
  ['SEC-14', 'Replayed notification (timestamp 1 hour old) rejected', () => notify(JSON.stringify({ eventId: crypto.randomUUID(), status: 'VERIFIED', recipientChannel: 'EMAIL_SIM' }), { ts: Math.floor(Date.now() / 1000) - 3600 }), 401],
  ['SEC-15', 'Notification signed with invalid key rejected', () => notify(JSON.stringify({ eventId: crypto.randomUUID(), status: 'VERIFIED', recipientChannel: 'EMAIL_SIM' }), { key: crypto.randomBytes(32) }), 401],
  ['SEC-16', 'Exact duplicate delivery processed once', () => notify(msg), 200],
]) {
  const r = await fn();
  matrix.push({ id, name, request: 'POST /notify (notification service)', expectedStatus: expected, actualStatus: r.status, errorCode: r.body.error ?? (r.body.duplicate ? 'DUPLICATE_IGNORED' : null), result: r.status === expected ? 'PASS' : 'FAIL' });
}

// 7. At-rest sample and response headers
const row = srv.ctx.db.prepare('SELECT ref_ciphertext, ref_fingerprint, ref_last4 FROM submissions WHERE id=?').get(created.body.id);
const atRest = { refCiphertextPrefix: row.ref_ciphertext.slice(0, 18) + '…(truncated)', fingerprintPrefix: row.ref_fingerprint.slice(0, 12) + '…', last4: row.ref_last4, plaintextPresentInRow: JSON.stringify(row).includes('GC-55001122-AA') };
const own = await req('GET', '/api/v1/submissions', { token: s1 });
const leakCheck = { plaintextReferenceInLogs: lines.some((l) => l.includes('GC-55001122-AA')), passwordInLogs: lines.some((l) => l.includes(password)), tokenInLogs: lines.some((l) => l.includes(s1)), studentResponseFields: Object.keys(own.body.items[0]) };

// 8. Redacted configuration listing (names and sizes only)
const redactedConfig = Object.fromEntries(Object.entries(env).map(([k, v]) => [k, /FILE/.test(k) ? `<temp>/${path.basename(v)}` : /KEY|SECRET|PASSWORD/.test(k) ? `[REDACTED ${k === 'REF_ENCRYPTION_KEYS' ? 'key ring k1, 32 bytes' : Buffer.from(v, 'base64').length + ' bytes'}]` : v]));

const evidence = { generatedAt: new Date().toISOString(), build: cfg.buildId, node: process.version, environment: 'Linux build sandbox, localhost only, NODE_ENV=production profile, self-signed certificate (1 day)',
  tls: tlsInfo, plainHttpToTlsPort: plain, clientWithoutTrustedCa: untrusted,
  failClosedStartup: { exitCode: failClosed.status, stderr: failClosed.stderr.trim() },
  adverseMatrix: matrix, atRest, leakCheck, redactedConfig };
fs.writeFileSync(path.join(outDir, `security-evidence-${stamp}.json`), JSON.stringify(evidence, null, 2));
fs.writeFileSync(path.join(outDir, `security-run-logs-${stamp}.jsonl`), lines.join('\n') + '\n');
await srv.stop();
await new Promise((r) => receiver.server.close(r));
fs.rmSync(tmp, { recursive: true, force: true });
console.log(JSON.stringify({ tls: tlsInfo, plain, untrusted, failClosed: evidence.failClosedStartup, atRest, leakCheck }, null, 1));
console.table(matrix.map(({ id, name, expectedStatus, actualStatus, errorCode, result }) => ({ id, name, expectedStatus, actualStatus, errorCode, result })));
process.exit(matrix.every((m) => m.result === 'PASS') ? 0 : 1);

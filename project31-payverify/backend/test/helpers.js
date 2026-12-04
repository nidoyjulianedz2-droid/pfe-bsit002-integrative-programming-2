// Test harness: starts the real API (in-memory SQLite) and the simulated notification service on
// ephemeral localhost ports with random throwaway keys. No secrets are stored in the repository.
import crypto from 'node:crypto';
import { loadConfig } from '../src/config.js';
import { createLogger } from '../src/logger.js';
import { startServer } from '../src/server.js';
import { startReceiver } from '../src/notify-sim/receiver.js';
import { seed } from '../scripts/seed.js';
import { runAssignment } from '../src/automation/assigner.js';
import { runPendingSweep } from '../src/automation/pending-alerts.js';

export const rnd = () => crypto.randomBytes(32).toString('base64');

export async function startHarness(overrides = {}, { captureLogs = false } = {}) {
  const logs = [];
  const sink = (line) => { logs.push(line); if (process.env.TEST_LOG_STDOUT) process.stdout.write(line + '\n'); };
  const notifyKey = rnd();
  const receiverLog = createLogger({ service: 'notify-sim', level: 'debug', sink });
  const receiver = await startReceiver({ signingKey: Buffer.from(notifyKey, 'base64'), log: receiverLog, port: 0 });
  const env = {
    NODE_ENV: 'test',
    BUILD_ID: 'test',
    PORT: '0',
    DB_FILE: ':memory:',
    LOG_LEVEL: 'debug',
    TOKEN_SIGNING_KEY: rnd(),
    REF_ENCRYPTION_KEYS: `k1:${rnd()}`,
    REF_FINGERPRINT_KEY: rnd(),
    NOTIFY_SIGNING_KEY: notifyKey,
    NOTIFY_URL: `http://127.0.0.1:${receiver.port}/notify`,
    NOTIFY_BASE_DELAY_MS: '20',
    NOTIFY_MAX_DELAY_MS: '100',
    NOTIFY_TIMEOUT_MS: '300',
    NOTIFY_POLL_MS: '20',
    CORS_ORIGINS: 'http://localhost:5000',
    ...overrides,
  };
  const cfg = loadConfig(env);
  const log = createLogger({ level: 'debug', buildId: 'test', sink });
  const srv = await startServer({ cfg, log, startLoops: false });
  const password = crypto.randomBytes(12).toString('base64url');
  seed(srv.ctx.db, password);

  async function call(method, path, { token, body, headers = {}, raw } = {}) {
    const h = { ...headers };
    if (token) h.authorization = `Bearer ${token}`;
    if (body !== undefined && !h['content-type']) h['content-type'] = 'application/json';
    const res = await fetch(srv.baseUrl + path, { method, headers: h, body: raw !== undefined ? raw : body !== undefined ? JSON.stringify(body) : undefined });
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { json = null; }
    return { status: res.status, body: json, headers: res.headers, text };
  }

  async function login(username, pw = password) {
    const r = await call('POST', '/api/v1/auth/login', { body: { username, password: pw } });
    if (r.status !== 200) throw new Error(`login failed for ${username}: ${r.status}`);
    return r.body.accessToken;
  }

  const today = () => new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
  let refCounter = 0;
  const newRef = () => `GC-${Date.now().toString().slice(-8)}${String(++refCounter).padStart(4, '0')}`;
  const submission = (over = {}) => ({ reference: newRef(), channel: 'GCASH', amountCentavos: 150000, paidOn: today(), purpose: 'TUITION', ...over });

  async function submit(token, body = submission(), key = crypto.randomUUID()) {
    return call('POST', '/api/v1/submissions', { token, body, headers: { 'idempotency-key': key } });
  }

  async function drainNotifications(maxRounds = 200) {
    for (let i = 0; i < maxRounds; i++) {
      await srv.ctx.notifier.dispatchOnce();
      const pending = srv.ctx.db.prepare(`SELECT COUNT(*) c FROM notification_outbox WHERE status IN ('PENDING','SENDING')`).get().c;
      if (!pending) return;
      await new Promise((r) => setTimeout(r, 15));
    }
  }

  return {
    ...srv, receiver, password, logs, call, login, submit, submission, today, newRef, drainNotifications,
    assign: () => runAssignment(srv.ctx, { correlationId: 'test-assign' }),
    sweep: (now) => runPendingSweep(srv.ctx, { correlationId: 'test-sweep', now }),
    async close() { await srv.stop(); await new Promise((r) => receiver.server.close(r)); },
  };
}

// HTTP API: authentication, role-based authorization, validation and use-case wiring.
// Base path: /api/v1. See docs/openapi.yaml for the contract.
import { createRouter, sendJson, errorBody, HttpError, correlationIdFrom, UUID_RE } from './http.js';
import { signToken, verifyToken, TokenError } from './security/tokens.js';
import { verifyPassword, DUMMY_HASH } from './security/passwords.js';
import { validateSubmission, validateDecision, validateResolution, validateVersionOnly, validateLogin } from './domain/validation.js';
import * as S from './domain/submissions.js';
import { TransitionError } from './domain/states.js';
import { retryDeadLetter, resolveDeadLetter, toDeadLetterView } from './automation/notifier.js';

const API = '/api/v1';

export function createApp(ctx) {
  const { db, cfg, log } = ctx;
  const router = createRouter();
  const revokedJti = new Map(); // jti -> exp (ms); in-memory logout denylist
  const metrics = { started: Date.now(), requests: 0, byStatus: {}, latencies: [] };

  // ---------- helpers ----------
  // Hardening H-02/H-03 (Week 15): bounded body size and strict JSON content type.
  async function readJson(req) {
    const declared = Number(req.headers['content-length'] || 0);
    if (declared > cfg.maxBodyBytes) throw new HttpError(413, 'PAYLOAD_TOO_LARGE', 'Request body is too large.');
    const chunks = [];
    let size = 0;
    for await (const c of req) {
      size += c.length;
      if (size > cfg.maxBodyBytes) throw new HttpError(413, 'PAYLOAD_TOO_LARGE', 'Request body is too large.');
      chunks.push(c);
    }
    const raw = Buffer.concat(chunks).toString('utf8');
    if (!raw) return {};
    const type = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    if (type !== 'application/json') throw new HttpError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Send the request body as application/json.');
    try {
      return JSON.parse(raw);
    } catch {
      throw new HttpError(400, 'MALFORMED_JSON', 'Request body is not valid JSON.');
    }
  }

  function authenticate(req) {
    const h = req.headers.authorization || '';
    if (!h.startsWith('Bearer ')) throw new HttpError(401, 'UNAUTHENTICATED', 'Sign in to continue.');
    let claims;
    try {
      claims = verifyToken(h.slice(7), cfg.tokenSigningKey);
    } catch (e) {
      if (e instanceof TokenError && e.code === 'TOKEN_EXPIRED') throw new HttpError(401, 'TOKEN_EXPIRED', 'Your session has expired. Sign in again.');
      throw new HttpError(401, 'UNAUTHENTICATED', 'Sign in to continue.');
    }
    if (revokedJti.has(claims.jti)) throw new HttpError(401, 'UNAUTHENTICATED', 'Sign in to continue.');
    // Role and active flag come from the database (trusted server-side state), not only from the token.
    const user = db.prepare('SELECT id, username, display_name, role, active FROM users WHERE id = ?').get(claims.sub);
    if (!user || !user.active || user.role !== claims.role) throw new HttpError(401, 'UNAUTHENTICATED', 'Sign in to continue.');
    return { ...user, jti: claims.jti, exp: claims.exp };
  }

  function requireRole(user, ...roles) {
    if (!roles.includes(user.role)) throw new HttpError(403, 'FORBIDDEN', 'You do not have permission for this action.');
  }

  function validated(result) {
    if (!result.ok) throw new HttpError(422, 'VALIDATION_FAILED', 'Some fields need attention.', result.errors);
    return result.value;
  }

  function idParam(params) {
    if (!UUID_RE.test(params.id)) throw new HttpError(404, 'NOT_FOUND', 'Not found.');
    return params.id;
  }

  // ---------- routes ----------
  router.add('GET', '/health/live', () => ({ status: 200, body: { status: 'UP' } }), { public: true });
  router.add('GET', '/health/ready', () => {
    try {
      db.prepare('SELECT 1').get();
      const breakerOpen = ctx.notifier?.breaker.openUntil > Date.now();
      return { status: 200, body: { status: breakerOpen ? 'DEGRADED' : 'UP', checks: { database: 'UP', notificationDispatch: breakerOpen ? 'PAUSED' : 'UP' } } };
    } catch {
      return { status: 503, body: { status: 'DOWN', checks: { database: 'DOWN' } } };
    }
  }, { public: true });

  // Hardening H-01 (Week 15): temporary lockout after repeated failures for the same username.
  const loginFailures = new Map(); // username -> { count, lockedUntil }
  router.add('POST', `${API}/auth/login`, async ({ req, cid }) => {
    const { username, password } = validated(validateLogin(await readJson(req)));
    const state = loginFailures.get(username);
    if (state && state.lockedUntil > Date.now()) {
      const retryAfter = Math.ceil((state.lockedUntil - Date.now()) / 1000);
      log.warn('auth.login_throttled', { correlationId: cid, username, retryAfterSeconds: retryAfter });
      const e = new HttpError(429, 'RATE_LIMITED', 'Too many failed sign-in attempts. Try again later.');
      e.headers = { 'retry-after': String(retryAfter) };
      throw e;
    }
    const user = db.prepare('SELECT * FROM users WHERE username = ?').get(username);
    const ok = verifyPassword(password, user ? user.password_hash : DUMMY_HASH) && user && user.active;
    if (!ok) {
      const next = { count: (state && state.lockedUntil <= Date.now() && state.lockedUntil !== 0 ? 0 : state?.count || 0) + 1, lockedUntil: 0 };
      if (next.count >= cfg.login.maxFailures) {
        next.lockedUntil = Date.now() + cfg.login.lockoutSeconds * 1000;
        log.warn('auth.account_temporarily_locked', { correlationId: cid, username, failures: next.count, lockoutSeconds: cfg.login.lockoutSeconds });
      }
      loginFailures.set(username, next);
      log.warn('auth.login_failed', { correlationId: cid, username, failures: next.count });
      throw new HttpError(401, 'INVALID_CREDENTIALS', 'Incorrect username or password.');
    }
    loginFailures.delete(username);
    const t = signToken({ sub: user.id, role: user.role }, cfg.tokenSigningKey, cfg.tokenTtlSeconds);
    log.info('auth.login_succeeded', { correlationId: cid, userId: user.id, role: user.role });
    return { status: 200, body: { accessToken: t.token, tokenType: 'Bearer', expiresAt: t.expiresAt, user: { id: user.id, displayName: user.display_name, role: user.role } } };
  }, { public: true });

  router.add('POST', `${API}/auth/logout`, ({ user }) => {
    revokedJti.set(user.jti, user.exp * 1000);
    return { status: 204 };
  });

  router.add('GET', `${API}/me`, ({ user }) => ({ status: 200, body: { id: user.id, displayName: user.display_name, role: user.role } }));

  // ----- student -----
  router.add('POST', `${API}/submissions`, async ({ req, user, cid }) => {
    requireRole(user, 'STUDENT');
    const key = req.headers['idempotency-key'];
    if (typeof key !== 'string' || !UUID_RE.test(key)) throw new HttpError(400, 'IDEMPOTENCY_KEY_REQUIRED', 'Idempotency-Key header (UUID) is required.');
    const value = validated(validateSubmission(await readJson(req)));
    const { row, replayed } = S.createSubmission(ctx, { student: user, value, idempotencyKey: key, correlationId: cid });
    if (!replayed && row.status === 'QUEUED') ctx.kickAssignment?.(cid);
    return { status: replayed ? 200 : 201, body: S.toStudentView(row), headers: replayed ? { 'idempotent-replay': 'true' } : {} };
  });

  router.add('GET', `${API}/submissions`, ({ user }) => {
    requireRole(user, 'STUDENT');
    return { status: 200, body: { items: S.listOwn(ctx, user.id).map(S.toStudentView) } };
  });

  router.add('GET', `${API}/submissions/:id`, ({ user, params }) => {
    requireRole(user, 'STUDENT');
    return { status: 200, body: S.toStudentView(S.getOwn(ctx, user.id, idParam(params))) };
  });

  router.add('POST', `${API}/submissions/:id/acknowledge`, async ({ req, user, params, cid }) => {
    requireRole(user, 'STUDENT');
    const { version } = validated(validateVersionOnly(await readJson(req)));
    return { status: 200, body: S.toStudentView(S.acknowledge(ctx, { student: user, id: idParam(params), version, correlationId: cid })) };
  });

  // ----- verifier -----
  router.add('GET', `${API}/queue`, ({ user }) => {
    requireRole(user, 'VERIFIER');
    return { status: 200, body: { items: S.listQueue(ctx, user.id).map(S.toStaffView) } };
  });

  router.add('GET', `${API}/queue/:id`, ({ user, params, cid }) => {
    requireRole(user, 'VERIFIER');
    return { status: 200, body: S.getForReview(ctx, { verifier: user, id: idParam(params), correlationId: cid }) };
  });

  router.add('POST', `${API}/queue/:id/decision`, async ({ req, user, params, cid }) => {
    requireRole(user, 'VERIFIER');
    const value = validated(validateDecision(await readJson(req)));
    return { status: 200, body: S.toStaffView(S.decide(ctx, { verifier: user, id: idParam(params), value, correlationId: cid })) };
  });

  // ----- service staff -----
  const STAFF_STATUSES = ['QUEUED', 'PENDING_REVIEW', 'EXCEPTION', 'VERIFIED', 'REJECTED', 'ACKNOWLEDGED', 'CLOSED'];
  router.add('GET', `${API}/staff/submissions`, ({ user, url }) => {
    requireRole(user, 'STAFF');
    const status = url.searchParams.get('status') || 'EXCEPTION';
    if (!STAFF_STATUSES.includes(status)) throw new HttpError(422, 'VALIDATION_FAILED', 'Some fields need attention.', { status: 'Unknown status' });
    return { status: 200, body: { items: S.listByStatus(ctx, status).map(S.toStaffView) } };
  });

  router.add('GET', `${API}/staff/submissions/:id/audit`, ({ user, params }) => {
    requireRole(user, 'STAFF');
    return { status: 200, body: { items: S.auditTrail(ctx, idParam(params)) } };
  });

  router.add('POST', `${API}/staff/submissions/:id/resolve`, async ({ req, user, params, cid }) => {
    requireRole(user, 'STAFF');
    const value = validated(validateResolution(await readJson(req)));
    const row = S.resolveException(ctx, { staff: user, id: idParam(params), value, correlationId: cid });
    if (row.status === 'QUEUED') ctx.kickAssignment?.(cid);
    return { status: 200, body: S.toStaffView(row) };
  });

  router.add('POST', `${API}/staff/submissions/:id/close`, async ({ req, user, params, cid }) => {
    requireRole(user, 'STAFF');
    const { version } = validated(validateVersionOnly(await readJson(req)));
    return { status: 200, body: S.toStaffView(S.closeSubmission(ctx, { staff: user, id: idParam(params), version, correlationId: cid })) };
  });

  router.add('GET', `${API}/alerts`, ({ user }) => {
    requireRole(user, 'STAFF');
    const items = db.prepare(`SELECT id, type, submission_id AS submissionId, severity, status, detail, created_at AS createdAt FROM alerts WHERE status='OPEN' ORDER BY id DESC LIMIT 200`).all()
      .map((a) => ({ ...a, detail: a.detail ? JSON.parse(a.detail) : null }));
    return { status: 200, body: { items } };
  });

  router.add('POST', `${API}/alerts/:alertId/acknowledge`, ({ user, params }) => {
    requireRole(user, 'STAFF');
    const id = Number(params.alertId);
    if (!Number.isInteger(id) || id < 1) throw new HttpError(404, 'NOT_FOUND', 'Not found.');
    const r = db.prepare(`UPDATE alerts SET status='ACKNOWLEDGED', acknowledged_by=?, acknowledged_at=? WHERE id=? AND status='OPEN'`).run(user.id, new Date().toISOString(), id);
    if (!r.changes) throw new HttpError(404, 'NOT_FOUND', 'Open alert not found.');
    return { status: 204 };
  });

  router.add('GET', `${API}/notifications/dead-letters`, ({ user }) => {
    requireRole(user, 'STAFF');
    const items = db.prepare(`SELECT * FROM notification_outbox WHERE status='DEAD' ORDER BY updated_at DESC LIMIT 200`).all().map(toDeadLetterView);
    return { status: 200, body: { items } };
  });

  for (const [action, fn] of [['retry', retryDeadLetter], ['resolve', resolveDeadLetter]]) {
    router.add('POST', `${API}/notifications/dead-letters/:dlId/${action}`, ({ user, params, cid }) => {
      requireRole(user, 'STAFF');
      const id = Number(params.dlId);
      const r = Number.isInteger(id) && id > 0 ? fn(ctx, { staff: user, id, correlationId: cid }) : null;
      if (!r) throw new HttpError(404, 'NOT_FOUND', 'Dead letter not found.');
      if (r.conflict) throw new HttpError(409, 'INVALID_TRANSITION', 'Only dead-lettered notifications can be changed.');
      log.info(`notify.dead_letter_${action}`, { correlationId: cid, outboxId: id, by: user.id });
      return { status: 200, body: toDeadLetterView(r.row) };
    });
  }

  router.add('GET', `${API}/metrics`, ({ user }) => {
    requireRole(user, 'STAFF');
    return { status: 200, body: snapshotMetrics() };
  });

  function snapshotMetrics() {
    const byStatus = Object.fromEntries(db.prepare('SELECT status, COUNT(*) c FROM submissions GROUP BY status').all().map((r) => [r.status, r.c]));
    const outbox = Object.fromEntries(db.prepare('SELECT status, COUNT(*) c FROM notification_outbox GROUP BY status').all().map((r) => [r.status, r.c]));
    const openAlerts = db.prepare(`SELECT COUNT(*) c FROM alerts WHERE status='OPEN'`).get().c;
    const lat = [...metrics.latencies].sort((a, b) => a - b);
    const pct = (p) => (lat.length ? lat[Math.min(lat.length - 1, Math.floor((p / 100) * lat.length))] : null);
    const mem = process.memoryUsage();
    const cpu = process.cpuUsage();
    return {
      build: cfg.buildId,
      uptimeSeconds: Math.round((Date.now() - metrics.started) / 1000),
      http: { requests: metrics.requests, byStatus: metrics.byStatus, latencyMs: { p50: pct(50), p95: pct(95), p99: pct(99), samples: lat.length } },
      queue: { byStatus, depth: (byStatus.QUEUED || 0) + (byStatus.PENDING_REVIEW || 0) },
      notifications: { outbox, ...(ctx.notifier ? { dispatcher: ctx.notifier.stats } : {}) },
      alerts: { open: openAlerts },
      process: { rssMb: +(mem.rss / 1048576).toFixed(1), heapUsedMb: +(mem.heapUsed / 1048576).toFixed(1), cpuUserMs: Math.round(cpu.user / 1000), cpuSystemMs: Math.round(cpu.system / 1000) },
    };
  }

  // ---------- request pipeline ----------
  // Hardening H-04/H-05 (Week 15): security headers on every response; CORS only for configured origins.
  function baseHeaders(req, cid) {
    const headers = {
      'x-correlation-id': cid,
      'x-content-type-options': 'nosniff',
      'cache-control': 'no-store',
      'x-frame-options': 'DENY',
      'referrer-policy': 'no-referrer',
      'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
      ...(req.socket?.encrypted ? { 'strict-transport-security': 'max-age=31536000' } : {}),
    };
    const origin = req.headers.origin;
    if (origin && cfg.corsOrigins.includes(origin)) {
      Object.assign(headers, {
        'access-control-allow-origin': origin,
        vary: 'Origin',
        'access-control-allow-headers': 'authorization, content-type, idempotency-key, x-correlation-id',
        'access-control-allow-methods': 'GET, POST, OPTIONS',
        'access-control-expose-headers': 'x-correlation-id, idempotent-replay',
        'access-control-max-age': '600',
      });
    }
    return headers;
  }

  async function handle(req, res) {
    const t0 = performance.now();
    const cid = correlationIdFrom(req);
    const url = new URL(req.url, 'http://localhost');
    const headers = baseHeaders(req, cid);
    let status = 500;
    let user = null;
    try {
      if (req.method === 'OPTIONS') {
        status = 204;
        res.writeHead(204, headers);
        res.end();
        return;
      }
      const m = router.match(req.method, url.pathname);
      if (!m) throw new HttpError(404, 'NOT_FOUND', 'Not found.');
      if (m.methodNotAllowed) throw new HttpError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed.');
      if (!m.route.opts.public) user = authenticate(req);
      const out = await m.route.handler({ req, res, url, params: m.params, user, cid });
      status = out.status;
      sendJson(res, out.status, out.body, { ...headers, ...(out.headers || {}) });
    } catch (err) {
      let e = err;
      if (err instanceof S.DomainError) e = new HttpError(err.status, err.code, err.message);
      else if (err instanceof TransitionError) e = new HttpError(409, 'INVALID_TRANSITION', 'This action is not allowed in the current status.');
      if (!(e instanceof HttpError)) {
        // Unexpected error: full detail goes to the protected log only; the client gets a generic message.
        log.error('http.unhandled_error', { correlationId: cid, path: url.pathname, message: err?.message, stack: err?.stack });
        e = new HttpError(500, 'INTERNAL_ERROR', 'Something went wrong. Quote the reference code if you contact support.');
      }
      status = e.status;
      sendJson(res, e.status, errorBody(e.code, e.message, cid, e.fields), { ...headers, ...(e.headers || {}) });
      if (e.status === 413) req.resume?.();
    } finally {
      const ms = +(performance.now() - t0).toFixed(2);
      metrics.requests += 1;
      metrics.byStatus[status] = (metrics.byStatus[status] || 0) + 1;
      metrics.latencies.push(ms);
      if (metrics.latencies.length > 20000) metrics.latencies.splice(0, metrics.latencies.length - 20000);
      const lvl = status >= 500 ? 'error' : status >= 400 ? 'warn' : 'info';
      if (!url.pathname.startsWith('/health')) {
        log[lvl]('http.request', { correlationId: cid, method: req.method, path: url.pathname, status, durationMs: ms, userId: user?.id, role: user?.role });
      }
      for (const [jti, exp] of revokedJti) if (exp < Date.now()) revokedJti.delete(jti);
    }
  }

  return { handle, router, snapshotMetrics };
}

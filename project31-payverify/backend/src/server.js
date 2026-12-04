// Composition root: config -> logger -> database -> app + automation loops -> HTTP(S) server.
import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadConfig } from './config.js';
import { createLogger } from './logger.js';
import { openDb } from './db.js';
import { createApp } from './app.js';
import { runAssignment } from './automation/assigner.js';
import { runPendingSweep } from './automation/pending-alerts.js';
import { createNotifier } from './automation/notifier.js';

export async function startServer({ cfg = loadConfig(), log, random, fetchImpl, startLoops = true } = {}) {
  log = log || createLogger({ level: cfg.logLevel, file: cfg.logFile, buildId: cfg.buildId });
  const db = openDb(cfg.dbFile);
  const ctx = { db, cfg, log };
  ctx.notifier = createNotifier(ctx, { random, fetchImpl });

  let assignTimer = null;
  ctx.kickAssignment = (correlationId) => {
    // Event-driven trigger: coalesce kicks that arrive close together.
    if (assignTimer) return;
    assignTimer = setTimeout(() => {
      assignTimer = null;
      try { runAssignment(ctx, { correlationId }); } catch (e) { log.error('automation.assign_error', { message: e.message }); }
    }, 20);
  };

  const app = createApp(ctx);
  const tls = cfg.tls.certFile && cfg.tls.keyFile
    ? { cert: fs.readFileSync(cfg.tls.certFile), key: fs.readFileSync(cfg.tls.keyFile), minVersion: 'TLSv1.2' }
    : null;
  const server = tls ? https.createServer(tls, app.handle) : http.createServer(app.handle);
  server.requestTimeout = 15000;
  server.headersTimeout = 10000;

  const timers = [];
  if (startLoops) {
    timers.push(setInterval(() => {
      try { runAssignment(ctx, { correlationId: 'sweep-assign' }); } catch (e) { log.error('automation.assign_error', { message: e.message }); }
    }, cfg.assign.pollMs));
    timers.push(setInterval(() => {
      try { runPendingSweep(ctx, { correlationId: 'sweep-pending' }); } catch (e) { log.error('automation.sweep_error', { message: e.message }); }
    }, cfg.alerts.sweepMs));
    timers.push(setInterval(() => {
      ctx.notifier.dispatchOnce().catch((e) => log.error('notify.dispatch_error', { message: e.message }));
    }, cfg.notify.pollMs));
  }

  await new Promise((resolve) => server.listen(cfg.port, cfg.host, resolve));
  const { port } = server.address();
  const baseUrl = `${tls ? 'https' : 'http'}://${cfg.host}:${port}`;
  log.info('server.started', { baseUrl, tls: Boolean(tls), nodeEnv: cfg.nodeEnv, node: process.version, dbFile: cfg.dbFile });

  async function stop() {
    timers.forEach(clearInterval);
    if (assignTimer) clearTimeout(assignTimer);
    await new Promise((r) => server.close(r));
    server.closeAllConnections?.();
    db.close();
    log.info('server.stopped', {});
  }
  return { ctx, app, server, baseUrl, port, stop };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  let cfg;
  try {
    cfg = loadConfig();
  } catch (e) {
    // Fail closed: never start with missing or placeholder secrets. The message names the variable only.
    console.error(JSON.stringify({ ts: new Date().toISOString(), level: 'error', event: 'server.config_invalid', message: e.message }));
    process.exit(78);
  }
  const running = await startServer({ cfg });
  const shutdown = async (sig) => {
    running.ctx.log.info('server.shutdown_signal', { signal: sig });
    await running.stop();
    process.exit(0);
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

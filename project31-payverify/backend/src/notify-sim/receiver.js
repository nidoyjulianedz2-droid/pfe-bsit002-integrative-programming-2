// Simulated external notification service (stands in for an email/SMS gateway in the controlled
// test environment). It verifies the HMAC signature and timestamp, de-duplicates by eventId,
// and supports controlled fault injection so retry and dead-letter behavior can be demonstrated.
//   POST /notify      - signed notification delivery
//   POST /__faults    - test-only fault control (bound to localhost):
//                       { "transientFailures": 2, "status": 503 } -> next 2 deliveries fail with 503
//                       { "delayMs": 5000 }                        -> responses are delayed (timeout test)
//   GET  /__deliveries - list accepted eventIds (evidence)
import http from 'node:http';
import { verifySignedBody, SIGNATURE_HEADER, TIMESTAMP_HEADER } from '../security/message-signing.js';

export function createReceiver({ signingKey, log, toleranceSec = 300 }) {
  const seen = new Map(); // eventId -> delivery record
  const faults = { transientFailures: 0, status: 503, delayMs: 0 };
  const rejected = [];

  function json(res, status, body) {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  }

  async function readBody(req) {
    const chunks = [];
    let size = 0;
    for await (const c of req) {
      size += c.length;
      if (size > 65536) throw new Error('too large');
      chunks.push(c);
    }
    return Buffer.concat(chunks).toString('utf8');
  }

  const handler = async (req, res) => {
    try {
      if (req.method === 'POST' && req.url === '/__faults') {
        const cfg = JSON.parse((await readBody(req)) || '{}');
        Object.assign(faults, { transientFailures: 0, status: 503, delayMs: 0 }, cfg);
        log.info('notify_sim.faults_set', { faults });
        return json(res, 200, { faults });
      }
      if (req.method === 'GET' && req.url === '/__deliveries') {
        return json(res, 200, { delivered: [...seen.values()], rejected });
      }
      if (req.method !== 'POST' || req.url !== '/notify') return json(res, 404, { error: 'NOT_FOUND' });

      const rawBody = await readBody(req);
      if (faults.delayMs) await new Promise((r) => setTimeout(r, faults.delayMs));
      if (faults.transientFailures > 0) {
        faults.transientFailures -= 1;
        log.warn('notify_sim.injected_transient_failure', { status: faults.status, remaining: faults.transientFailures });
        return json(res, faults.status, { error: 'TEMPORARILY_UNAVAILABLE' });
      }

      const check = verifySignedBody({ rawBody, timestamp: req.headers[TIMESTAMP_HEADER], signature: req.headers[SIGNATURE_HEADER] }, signingKey, { toleranceSec });
      if (!check.ok) {
        rejected.push({ reason: check.reason, at: new Date().toISOString() });
        log.warn('notify_sim.rejected_message', { reason: check.reason });
        return json(res, 401, { error: check.reason });
      }
      const msg = JSON.parse(rawBody);
      if (seen.has(msg.eventId)) {
        log.info('notify_sim.duplicate_delivery_ignored', { eventId: msg.eventId });
        return json(res, 200, { accepted: true, duplicate: true });
      }
      if (!msg.recipientChannel) {
        // Permanent business failure: no contact channel on file. Retrying cannot fix this.
        log.warn('notify_sim.recipient_unreachable', { eventId: msg.eventId });
        return json(res, 422, { error: 'RECIPIENT_UNREACHABLE' });
      }
      seen.set(msg.eventId, { eventId: msg.eventId, submissionId: msg.submissionId, status: msg.status, at: new Date().toISOString() });
      log.info('notify_sim.delivered', { eventId: msg.eventId, status: msg.status });
      return json(res, 202, { accepted: true });
    } catch (err) {
      log.error('notify_sim.error', { message: err.message });
      return json(res, 400, { error: 'BAD_REQUEST' });
    }
  };

  return { handler, faults, seen, rejected };
}

export function startReceiver({ signingKey, log, port = 4100, host = '127.0.0.1' }) {
  const r = createReceiver({ signingKey, log });
  const server = http.createServer(r.handler);
  return new Promise((resolve) => server.listen(port, host, () => resolve({ ...r, server, port: server.address().port })));
}

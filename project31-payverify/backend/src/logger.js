// Structured JSON-lines logger with key-based redaction.
// Every line carries a timestamp, level, service name, event and (when known) a correlation id.
import fs from 'node:fs';

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };
const SENSITIVE_KEY = /(pass(word)?|secret|token|authorization|cookie|signature|key|reference|ciphertext|fingerprint)$/i;

export function redact(value, depth = 0) {
  if (depth > 6 || value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((v) => redact(v, depth + 1));
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    out[k] = SENSITIVE_KEY.test(k) ? '[REDACTED]' : redact(v, depth + 1);
  }
  return out;
}

export function createLogger({ level = 'info', file = '', service = 'payverify-api', buildId = 'local-dev', sink } = {}) {
  const min = LEVELS[level] ?? LEVELS.info;
  const stream = file ? fs.createWriteStream(file, { flags: 'a' }) : null;
  const write = sink || ((line) => {
    process.stdout.write(line + '\n');
    if (stream) stream.write(line + '\n');
  });

  function log(lvl, event, fields = {}) {
    if ((LEVELS[lvl] ?? 0) < min) return;
    const entry = { ts: new Date().toISOString(), level: lvl, service, build: buildId, event, ...redact(fields) };
    write(JSON.stringify(entry));
  }

  const api = {
    debug: (e, f) => log('debug', e, f),
    info: (e, f) => log('info', e, f),
    warn: (e, f) => log('warn', e, f),
    error: (e, f) => log('error', e, f),
    child(bound) {
      const parent = api;
      return {
        debug: (e, f) => parent.debug(e, { ...bound, ...f }),
        info: (e, f) => parent.info(e, { ...bound, ...f }),
        warn: (e, f) => parent.warn(e, { ...bound, ...f }),
        error: (e, f) => parent.error(e, { ...bound, ...f }),
        child: (more) => parent.child({ ...bound, ...more }),
      };
    },
    close: () => stream?.end(),
  };
  return api;
}

// Loads and validates configuration from environment variables.
// Secrets are never given defaults: the service refuses to start without them.

const SECRET_MIN_BYTES = 32;

function decodeKey(name, raw) {
  if (!raw || raw.includes('CHANGE_ME')) {
    throw new Error(`Configuration error: ${name} is missing or still a placeholder`);
  }
  const buf = Buffer.from(raw, 'base64');
  if (buf.length < SECRET_MIN_BYTES) {
    throw new Error(`Configuration error: ${name} must decode to at least ${SECRET_MIN_BYTES} bytes`);
  }
  return buf;
}

// REF_ENCRYPTION_KEYS="k2:<base64>,k1:<base64>" - first entry is the active key,
// later entries are kept only to decrypt older records during key rotation.
function parseKeyRing(raw) {
  if (!raw || raw.includes('CHANGE_ME')) {
    throw new Error('Configuration error: REF_ENCRYPTION_KEYS is missing or still a placeholder');
  }
  const ring = raw.split(',').map((entry) => {
    const [id, b64] = entry.trim().split(':');
    if (!/^[a-z0-9]{1,8}$/.test(id || '')) throw new Error('Configuration error: invalid key id in REF_ENCRYPTION_KEYS');
    const key = Buffer.from(b64 || '', 'base64');
    if (key.length !== 32) throw new Error(`Configuration error: key ${id} in REF_ENCRYPTION_KEYS must be exactly 32 bytes`);
    return { id, key };
  });
  return { activeId: ring[0].id, keys: new Map(ring.map((k) => [k.id, k.key])) };
}

function int(env, name, def, min, max) {
  const raw = env[name];
  if (raw === undefined || raw === '') return def;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < min || n > max) {
    throw new Error(`Configuration error: ${name} must be a number between ${min} and ${max}`);
  }
  return n;
}

export function loadConfig(env = process.env) {
  const nodeEnv = env.NODE_ENV || 'development';
  const cfg = {
    nodeEnv,
    buildId: env.BUILD_ID || 'local-dev',
    host: env.HOST || '127.0.0.1',
    port: int(env, 'PORT', 8443, 0, 65535),
    tls: {
      certFile: env.TLS_CERT_FILE || '',
      keyFile: env.TLS_KEY_FILE || '',
    },
    requireTls: nodeEnv === 'production',
    dbFile: env.DB_FILE || './data/payverify.db',
    logLevel: env.LOG_LEVEL || 'info',
    logFile: env.LOG_FILE || '',
    corsOrigins: (env.CORS_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean),
    tokenSigningKey: decodeKey('TOKEN_SIGNING_KEY', env.TOKEN_SIGNING_KEY),
    tokenTtlSeconds: int(env, 'TOKEN_TTL_SECONDS', 900, 30, 3600),
    refKeyRing: parseKeyRing(env.REF_ENCRYPTION_KEYS),
    refFingerprintKey: decodeKey('REF_FINGERPRINT_KEY', env.REF_FINGERPRINT_KEY),
    notify: {
      url: env.NOTIFY_URL || 'http://127.0.0.1:4100/notify',
      signingKey: decodeKey('NOTIFY_SIGNING_KEY', env.NOTIFY_SIGNING_KEY),
      timeoutMs: int(env, 'NOTIFY_TIMEOUT_MS', 3000, 50, 30000),
      maxAttempts: int(env, 'NOTIFY_MAX_ATTEMPTS', 4, 1, 10),
      baseDelayMs: int(env, 'NOTIFY_BASE_DELAY_MS', 500, 1, 60000),
      maxDelayMs: int(env, 'NOTIFY_MAX_DELAY_MS', 8000, 1, 600000),
      pollMs: int(env, 'NOTIFY_POLL_MS', 250, 10, 60000),
      leaseMs: int(env, 'NOTIFY_LEASE_MS', 15000, 100, 600000),
      breakerThreshold: int(env, 'NOTIFY_BREAKER_THRESHOLD', 5, 1, 100),
      breakerCooldownMs: int(env, 'NOTIFY_BREAKER_COOLDOWN_MS', 10000, 10, 600000),
    },
    assign: {
      pollMs: int(env, 'ASSIGN_POLL_MS', 5000, 10, 600000),
      maxLoadPerVerifier: int(env, 'ASSIGN_MAX_LOAD', 20, 1, 1000),
    },
    alerts: {
      sweepMs: int(env, 'ALERT_SWEEP_MS', 60000, 10, 3600000),
      pendingReviewSlaSeconds: int(env, 'PENDING_REVIEW_SLA_SECONDS', 14400, 1, 604800),
    },
    login: {
      maxFailures: int(env, 'LOGIN_MAX_FAILURES', 5, 1, 100),
      lockoutSeconds: int(env, 'LOGIN_LOCKOUT_SECONDS', 300, 1, 86400),
    },
    maxBodyBytes: int(env, 'MAX_BODY_BYTES', 16384, 512, 1048576),
  };
  if (cfg.requireTls && (!cfg.tls.certFile || !cfg.tls.keyFile)) {
    throw new Error('Configuration error: TLS_CERT_FILE and TLS_KEY_FILE are required when NODE_ENV=production');
  }
  return cfg;
}

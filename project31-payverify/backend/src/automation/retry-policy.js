// Failure classification and retry timing for outbound notifications.
//  transient  -> retry with exponential backoff + full jitter, bounded by maxAttempts
//  permanent  -> no retry; dead-letter and alert staff for human action

export function classifyFailure({ httpStatus = null, errorCode = null }) {
  if (errorCode) return 'transient'; // timeout, connection refused/reset, DNS failure
  if (httpStatus === 408 || httpStatus === 425 || httpStatus === 429) return 'transient';
  if (httpStatus >= 500) return 'transient';
  if (httpStatus >= 400) return 'permanent';
  return 'transient';
}

// Full jitter: random delay in [0, min(maxDelay, base * 2^(attempt-1))]. `random` is injectable for tests.
export function backoffDelayMs(attempt, { baseDelayMs, maxDelayMs }, random = Math.random) {
  const cap = Math.min(maxDelayMs, baseDelayMs * 2 ** Math.max(0, attempt - 1));
  return Math.floor(random() * cap);
}

export function nextAction({ attempts, maxAttempts, kind }) {
  if (kind === 'permanent') return 'dead_letter';
  if (attempts >= maxAttempts) return 'dead_letter';
  return 'retry';
}

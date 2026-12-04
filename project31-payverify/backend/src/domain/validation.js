// Server-side validation is authoritative. The Flutter client mirrors these rules
// (frontend/lib/core/validators.dart) for early feedback only.

export const CHANNELS = ['GCASH', 'MAYA', 'BANK_DEPOSIT', 'ONLINE_BANKING', 'OVER_THE_COUNTER'];
export const PURPOSES = ['TUITION', 'MISCELLANEOUS', 'LABORATORY', 'OTHER'];
export const REJECTION_REASONS = ['REFERENCE_NOT_FOUND', 'AMOUNT_MISMATCH', 'DATE_MISMATCH', 'CHANNEL_MISMATCH', 'OTHER'];
export const EXCEPTION_REASONS = ['DUPLICATE_REFERENCE', 'PARTIAL_PAYMENT', 'UNREADABLE_RECORD', 'NEEDS_SUPERVISOR', 'OTHER'];

export const REFERENCE_PATTERN = /^[A-Z0-9][A-Z0-9-]{6,28}[A-Z0-9]$/; // 8-30 chars, letters/digits/hyphens
export const AMOUNT_MIN_CENTAVOS = 100;          // PHP 1.00
export const AMOUNT_MAX_CENTAVOS = 20_000_000;   // PHP 200,000.00
export const MAX_PAYMENT_AGE_DAYS = 90;
export const REMARK_MAX = 200;

// Business dates are evaluated in Philippine time (UTC+8, no DST).
export function manilaToday(now = new Date()) {
  return new Date(now.getTime() + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

function daysBetween(isoA, isoB) {
  return Math.round((Date.parse(isoB + 'T00:00:00Z') - Date.parse(isoA + 'T00:00:00Z')) / 86400000);
}

function checkUnknownFields(body, allowed, errors) {
  for (const k of Object.keys(body)) if (!allowed.includes(k)) errors[k] = 'Unknown field';
}

export function validateSubmission(body, now = new Date()) {
  const errors = {};
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { ok: false, errors: { body: 'Must be a JSON object' } };
  checkUnknownFields(body, ['reference', 'channel', 'amountCentavos', 'paidOn', 'purpose'], errors);

  const reference = typeof body.reference === 'string' ? body.reference.trim().toUpperCase() : '';
  if (!reference) errors.reference = 'Reference is required';
  else if (reference.length < 8 || reference.length > 30) errors.reference = 'Reference must be 8 to 30 characters';
  else if (!REFERENCE_PATTERN.test(reference)) errors.reference = 'Use letters, digits and single hyphens only';
  else if (/--/.test(reference)) errors.reference = 'Use letters, digits and single hyphens only';
  else if ((reference.match(/[0-9]/g) || []).length < 4) errors.reference = 'Reference must contain at least 4 digits';

  if (!CHANNELS.includes(body.channel)) errors.channel = 'Choose a valid payment channel';
  if (!PURPOSES.includes(body.purpose)) errors.purpose = 'Choose a valid payment purpose';

  const amt = body.amountCentavos;
  if (!Number.isInteger(amt)) errors.amountCentavos = 'Amount must be a whole number of centavos';
  else if (amt < AMOUNT_MIN_CENTAVOS || amt > AMOUNT_MAX_CENTAVOS) errors.amountCentavos = 'Amount must be between PHP 1.00 and PHP 200,000.00';

  const paidOn = body.paidOn;
  if (typeof paidOn !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(paidOn) || Number.isNaN(Date.parse(paidOn + 'T00:00:00Z'))
      || new Date(paidOn + 'T00:00:00Z').toISOString().slice(0, 10) !== paidOn) {
    errors.paidOn = 'Payment date must be a valid date (YYYY-MM-DD)';
  } else {
    const age = daysBetween(paidOn, manilaToday(now));
    if (age < 0) errors.paidOn = 'Payment date cannot be in the future';
    else if (age > MAX_PAYMENT_AGE_DAYS) errors.paidOn = `Payment date must be within the last ${MAX_PAYMENT_AGE_DAYS} days`;
  }

  if (Object.keys(errors).length) return { ok: false, errors };
  return { ok: true, value: { reference, channel: body.channel, amountCentavos: amt, paidOn, purpose: body.purpose } };
}

function validRemark(remark, errors) {
  if (remark === undefined || remark === null) return null;
  if (typeof remark !== 'string') { errors.remark = 'Remark must be text'; return null; }
  const r = remark.trim();
  if (r.length > REMARK_MAX) errors.remark = `Remark must be at most ${REMARK_MAX} characters`;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(r)) errors.remark = 'Remark contains invalid characters';
  return r || null;
}

export function validateDecision(body) {
  const errors = {};
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { ok: false, errors: { body: 'Must be a JSON object' } };
  checkUnknownFields(body, ['decision', 'reasonCode', 'remark', 'version'], errors);
  if (!['VERIFY', 'REJECT', 'EXCEPTION'].includes(body.decision)) errors.decision = 'Decision must be VERIFY, REJECT or EXCEPTION';
  if (!Number.isInteger(body.version) || body.version < 1) errors.version = 'Version is required';
  if (body.decision === 'REJECT' && !REJECTION_REASONS.includes(body.reasonCode)) errors.reasonCode = 'A valid rejection reason is required';
  if (body.decision === 'EXCEPTION' && !EXCEPTION_REASONS.includes(body.reasonCode)) errors.reasonCode = 'A valid exception reason is required';
  if (body.decision === 'VERIFY' && body.reasonCode !== undefined && body.reasonCode !== null) errors.reasonCode = 'No reason code is used when verifying';
  const remark = validRemark(body.remark, errors);
  if (Object.keys(errors).length) return { ok: false, errors };
  return { ok: true, value: { decision: body.decision, reasonCode: body.reasonCode ?? null, remark, version: body.version } };
}

export function validateResolution(body) {
  const errors = {};
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { ok: false, errors: { body: 'Must be a JSON object' } };
  checkUnknownFields(body, ['action', 'reasonCode', 'remark', 'version'], errors);
  if (!['REQUEUE', 'REJECT'].includes(body.action)) errors.action = 'Action must be REQUEUE or REJECT';
  if (!Number.isInteger(body.version) || body.version < 1) errors.version = 'Version is required';
  if (body.action === 'REJECT' && !REJECTION_REASONS.includes(body.reasonCode)) errors.reasonCode = 'A valid rejection reason is required';
  const remark = validRemark(body.remark, errors);
  if (Object.keys(errors).length) return { ok: false, errors };
  return { ok: true, value: { action: body.action, reasonCode: body.reasonCode ?? null, remark, version: body.version } };
}

export function validateVersionOnly(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { ok: false, errors: { body: 'Must be a JSON object' } };
  const errors = {};
  checkUnknownFields(body, ['version'], errors);
  if (!Number.isInteger(body.version) || body.version < 1) errors.version = 'Version is required';
  if (Object.keys(errors).length) return { ok: false, errors };
  return { ok: true, value: { version: body.version } };
}

export function validateLogin(body) {
  const errors = {};
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { ok: false, errors: { body: 'Must be a JSON object' } };
  checkUnknownFields(body, ['username', 'password'], errors);
  if (typeof body.username !== 'string' || !/^[a-z0-9._-]{3,40}$/.test(body.username)) errors.username = 'Enter a valid username';
  if (typeof body.password !== 'string' || body.password.length < 1 || body.password.length > 128) errors.password = 'Enter your password';
  if (Object.keys(errors).length) return { ok: false, errors };
  return { ok: true, value: { username: body.username, password: body.password } };
}

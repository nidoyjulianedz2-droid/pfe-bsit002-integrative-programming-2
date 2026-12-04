// Invalid-input and boundary tests (VT-*, BT-*) - unit level on the shared rules and through the API.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { validateSubmission, validateDecision, manilaToday } from '../src/domain/validation.js';
import { startHarness } from './helpers.js';

const NOW = new Date('2026-11-10T04:00:00Z'); // 12:00 noon Manila
const ok = (over = {}) => ({ reference: 'GC-20261110-0001', channel: 'GCASH', amountCentavos: 150000, paidOn: '2026-11-10', purpose: 'TUITION', ...over });

describe('Submission validation rules (unit)', () => {
  test('VT-01 valid input passes and the reference is normalized', () => {
    const r = validateSubmission(ok({ reference: '  gc-20261110-0001 ' }), NOW);
    assert.equal(r.ok, true);
    assert.equal(r.value.reference, 'GC-20261110-0001');
  });
  for (const [name, ref] of [['empty', ''], ['too short (7)', 'AB12345'], ['too long (31)', 'A'.repeat(23) + '12345678'], ['bad chars', 'GC 2026<1110>'], ['leading hyphen', '-GC2026111'], ['double hyphen', 'GC--20261110'], ['fewer than 4 digits', 'ABCDEFG123']]) {
    test(`VT-02 reference rejected: ${name}`, () => {
      assert.ok(validateSubmission(ok({ reference: ref }), NOW).errors.reference);
    });
  }
  test('BT-01 reference length boundaries 8 and 30 are accepted', () => {
    assert.equal(validateSubmission(ok({ reference: 'AB123456' }), NOW).ok, true);
    assert.equal(validateSubmission(ok({ reference: 'A'.repeat(22) + '12345678' }), NOW).ok, true);
  });
  test('BT-02 amount boundaries: 99 rejected, 100 accepted, 20,000,000 accepted, 20,000,001 rejected', () => {
    assert.ok(validateSubmission(ok({ amountCentavos: 99 }), NOW).errors.amountCentavos);
    assert.equal(validateSubmission(ok({ amountCentavos: 100 }), NOW).ok, true);
    assert.equal(validateSubmission(ok({ amountCentavos: 20_000_000 }), NOW).ok, true);
    assert.ok(validateSubmission(ok({ amountCentavos: 20_000_001 }), NOW).errors.amountCentavos);
  });
  test('VT-03 amount must be an integer number of centavos', () => {
    assert.ok(validateSubmission(ok({ amountCentavos: 1500.5 }), NOW).errors.amountCentavos);
    assert.ok(validateSubmission(ok({ amountCentavos: '150000' }), NOW).errors.amountCentavos);
  });
  test('BT-03 date boundaries: today ok, tomorrow rejected, 90 days ago ok, 91 days ago rejected (Manila time)', () => {
    assert.equal(validateSubmission(ok({ paidOn: '2026-11-10' }), NOW).ok, true);
    assert.ok(validateSubmission(ok({ paidOn: '2026-11-11' }), NOW).errors.paidOn);
    assert.equal(validateSubmission(ok({ paidOn: '2026-08-12' }), NOW).ok, true);
    assert.ok(validateSubmission(ok({ paidOn: '2026-08-11' }), NOW).errors.paidOn);
  });
  test('BT-04 Manila day boundary: 23:30 UTC on Nov 9 is already Nov 10 in Manila', () => {
    assert.equal(manilaToday(new Date('2026-11-09T23:30:00Z')), '2026-11-10');
  });
  test('VT-04 impossible calendar date is rejected', () => {
    assert.ok(validateSubmission(ok({ paidOn: '2026-02-30' }), NOW).errors.paidOn);
  });
  test('VT-05 unknown channel / purpose rejected', () => {
    const r = validateSubmission(ok({ channel: 'PAYPAL', purpose: 'GIFT' }), NOW);
    assert.ok(r.errors.channel && r.errors.purpose);
  });
  test('VT-06 unknown fields are rejected (data minimization: no payer name, account number, etc.)', () => {
    assert.ok(validateSubmission(ok({ payerName: 'Someone', accountNumber: '1234' }), NOW).errors.payerName);
  });
  test('VT-07 decision rules: REJECT needs a reason, VERIFY must not carry one, remark length capped', () => {
    assert.ok(validateDecision({ decision: 'REJECT', version: 2 }).errors.reasonCode);
    assert.ok(validateDecision({ decision: 'VERIFY', reasonCode: 'OTHER', version: 2 }).errors.reasonCode);
    assert.ok(validateDecision({ decision: 'VERIFY', version: 2, remark: 'x'.repeat(201) }).errors.remark);
    assert.equal(validateDecision({ decision: 'VERIFY', version: 2, remark: 'x'.repeat(200) }).ok, true);
  });
});

describe('Validation through the API', () => {
  let h, s1;
  before(async () => { h = await startHarness(); s1 = await h.login('student1'); });
  after(() => h.close());

  test('VT-08 invalid submission returns 422 with field messages and stores nothing', async () => {
    const before = h.ctx.db.prepare('SELECT COUNT(*) c FROM submissions').get().c;
    const r = await h.submit(s1, h.submission({ reference: 'bad', amountCentavos: 0 }));
    assert.equal(r.status, 422);
    assert.equal(r.body.error.code, 'VALIDATION_FAILED');
    assert.ok(r.body.error.fields.reference && r.body.error.fields.amountCentavos);
    assert.equal(h.ctx.db.prepare('SELECT COUNT(*) c FROM submissions').get().c, before);
  });
  test('VT-09 malformed JSON returns 400', async () => {
    const r = await h.call('POST', '/api/v1/submissions', { token: s1, raw: '{"reference":', headers: { 'content-type': 'application/json', 'idempotency-key': crypto.randomUUID() } });
    assert.equal(r.status, 400);
    assert.equal(r.body.error.code, 'MALFORMED_JSON');
  });
  test('VT-10 missing Idempotency-Key returns 400', async () => {
    const r = await h.call('POST', '/api/v1/submissions', { token: s1, body: h.submission() });
    assert.equal(r.status, 400);
    assert.equal(r.body.error.code, 'IDEMPOTENCY_KEY_REQUIRED');
  });
  test('VT-11 non-UUID id in path returns 404, unknown route 404, wrong method 405', async () => {
    assert.equal((await h.call('GET', "/api/v1/submissions/1' OR '1'='1", { token: s1 })).status, 404);
    assert.equal((await h.call('GET', '/api/v1/nothing', { token: s1 })).status, 404);
    assert.equal((await h.call('DELETE', '/api/v1/submissions', { token: s1 })).status, 405);
  });
});

# Defect and Hardening Log - Project 31 Payment Verification Queue

Every entry records what was observed, the fix, and the rerun. Evidence files are in `evidence/week15/` unless noted.
Severity: High = security or data-loss exposure; Medium = degraded protection or reliability; Low = tooling or test only.

## Weaknesses found by the Week 15 hardening tests (run against tag `week13-14-baseline`)

| ID | Weakness observed on the baseline | Severity | Test | Before (baseline) | Fix | After |
|----|----|----|----|----|----|----|
| H-01 | Unlimited password guessing: no throttling of failed sign-ins | High | HT-01 | FAIL: 6th attempt with the correct password returned 200, no 429 | Per-username temporary lockout after `LOGIN_MAX_FAILURES` (5) failures for `LOGIN_LOCKOUT_SECONDS` (300), 429 + `Retry-After` (`src/app.js`) | PASS |
| H-02 | Request bodies of any size were read into memory (resource exhaustion) | Medium | HT-02 | FAIL: 10 KB body returned 422, not 413 | `MAX_BODY_BYTES` (16 KB default) enforced on `Content-Length` and while streaming | PASS |
| H-03 | Any content type was parsed as JSON | Low | HT-03 | FAIL: `text/plain` body accepted | 415 unless `application/json` | PASS |
| H-04 | No security headers; responses cacheable | Medium | HT-04 | FAIL: `x-content-type-options` missing | `nosniff`, `no-store`, `DENY` framing, `no-referrer`, restrictive CSP, HSTS on TLS | PASS |
| H-05 | CORS `*` allowed any web origin to call the API from a browser | Medium | HT-05 | FAIL: `https://evil.example` received an allow-origin header | Allow-list from `CORS_ORIGINS`; unknown origins get no CORS headers | PASS |
| H-06 | A notification claimed by a worker that crashed stayed `SENDING` forever (silent loss) | High | HT-06 | FAIL: row still `SENDING` after dispatch | Lease reclaim: expired `SENDING` rows return to `PENDING`, attempt stays counted (`src/automation/notifier.js`) | PASS |
| - | Concurrent identical submissions / double-clicked decisions | (check) | HT-07, HT-08 | PASS on baseline (no defect) | none needed | PASS |

Files: `hardening-tests-BEFORE-20261202T132710Z.txt`, `hardening-tests-AFTER-20261202T132735Z.txt`,
full regression `regression-full-suite-AFTER-20261202T132742Z.txt` (83 tests, 83 pass).

## Defects in tests and evidence tooling (found during development)

| ID | Observed | Severity | Cause | Fix | Rerun |
|----|----|----|----|----|----|
| TD-01 | First full run: AT-11 and AT-12 failed (outbox row `PENDING` instead of `SENT` / `DEAD`) - 73 of 75 passed | Low (test) | Circuit-breaker failure count from AT-10 carried into the next tests, so the breaker opened (threshold 5) and paused dispatch. The product behaved as designed; the tests were not isolated. | `beforeEach` resets breaker state in `test/automation.test.js` | 75 of 75 pass. Note: the failing console output of the first run was not saved to a file; this entry is the record. |
| TD-02 | Secret scan flagged a validation message and two deliberately wrong test passwords | Low (tooling) | Pattern matched `errors.password = '...'` | Pattern narrowed to object-literal passwords; deliberate test values marked `scan:allow` | Scan passes |
| TD-03 | Security evidence listed `TLS_KEY_FILE` as "[REDACTED 17 bytes]" | Low (evidence label) | Redaction rule matched `KEY` before `FILE` | File paths are now shown as `<temp>/name` | Evidence regenerated |

## Found during the live rehearsal on my laptop (2026-12-04)

| ID | Observed | Severity | Fix | Retest |
|----|----|----|----|----|
| P-01 | Sign-in as `Student1` (capital S) showed only "Some fields need attention"; usernames are stored in lowercase | Medium | Flutter client lower-cases the username before sending; a format error now says "Check your username and password. Usernames look like student1." (`frontend/lib/core/session.dart`, `frontend/lib/screens/login_screen.dart`) | [To do] sign in as `Student1` and record the result |
| P-02 | "Cannot reach the server" on sign-in until the browser trusted the local development certificate | Low (set-up) | None in code; README step kept; accept the certificate in each browser before a demo or UAT | Sign-in worked after the certificate was accepted |

## Open items (not fixed - see residual risks)

- Login throttling and token revocation are in memory: they reset on restart and do not work across multiple instances.
- No refresh tokens: sessions end after 15 minutes and on page reload (token kept in memory by design).

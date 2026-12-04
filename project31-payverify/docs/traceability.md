# Requirements-to-Test Traceability Matrix

Backend tests: `backend/test/*.test.js` (Node test runner, run with `npm test`).
Flutter tests: `frontend/test/*_test.dart` (run with `flutter test` on a machine with the Flutter SDK).
Evidence scripts: `backend/scripts/demo-automation.js` (S1-S5), `backend/scripts/security-evidence.js` (SEC-01..16), `backend/scripts/perf.js`, `backend/scripts/recovery-drill.sh`.

| Req | Requirement | Category | Tests / evidence |
|----|----|----|----|
| R1 | Student submits a payment reference (reference, channel, amount, date, purpose only) | Functional | FT-01, VT-01, UI-12, S1 |
| R2 | Client and server validate format, ranges and business rules; server is authoritative | Invalid input / boundary | VT-01..VT-11, BT-01..BT-04, UI-01..UI-03, UI-06, UI-12, SEC-10 |
| R3 | Submissions are auto-assigned to the least-loaded active verifier, never above the cap | Automation | AT-04, AT-05, FT-01, S1 |
| R4 | Duplicate references are detected (same student: 409; other student: held as EXCEPTION + alert, no disclosure) | Automation / privacy | FT-05, FT-06, S4 |
| R5 | Items pending review beyond the SLA raise one alert, auto-closed after decision | Automation | AT-06, S5 |
| R6 | Status notifications are safe (masked reference only), signed, retried on transient failure, dead-lettered on permanent failure | Automation / reliability | AT-01..AT-03, AT-07..AT-12, S2, S3 |
| R7 | Verifier verifies / rejects (with reason) / raises exception; staff resolves exceptions and closes | Functional | FT-01, FT-02, FT-03 |
| R8 | Student acknowledges the outcome; staff closes; full audit trail | Functional | FT-01 (audit sequence asserted) |
| R9 | Idempotent submission; optimistic concurrency on every state change | Reliability | FT-04, FT-08, HT-07, HT-08 |
| R10 | Invalid state transitions are refused | Functional | FT-07 |
| R11 | Authentication with short-lived signed tokens; altered, expired, invalid-key, alg-none, revoked and deactivated cases refused | Authentication | AU-01..AU-09, CR-08, SEC-02..SEC-05, UI-08 |
| R12 | Role-based authorization enforced on the server; no cross-student access | Authorization | AZ-01..AZ-06, SEC-06..SEC-09 |
| R13 | HTTPS with TLS 1.2+; plain HTTP not served on the TLS port | Security | SEC evidence (TLS 1.3 observed), plain-HTTP refused |
| R14 | Protected configuration: secrets only from environment, fail closed on placeholder/short keys | Security | CR-07, fail-closed startup (exit 78) |
| R15 | Reference encrypted at rest (AES-256-GCM), keyed fingerprint for duplicates, key rotation | Security | CR-01..CR-05, DM-01, at-rest sample |
| R16 | Notification messages authenticated (HMAC) and replay-protected | Security | MS-01..MS-06, SEC-12..SEC-16 |
| R17 | Safe logging and data minimization (no reference, password, token in logs or student responses) | Security / privacy | DM-01..DM-03, VT-06, leak check in security evidence |
| R18 | Sign-in throttling, body-size limit, content-type, security headers, CORS allow-list | Hardening | HT-01..HT-05 |
| R19 | Recovery from worker interruption (lease reclaim) and from dependency outage (circuit breaker, manual retry) | Reliability / recovery | HT-06, AT-12, AT-13, recovery drill (Week 16) |
| R20 | UI shows loading, success, empty, validation, authentication, authorization, network and server-error states | Flutter Web state | UI-05..UI-08, UI-10..UI-14 (+ my own browser evidence) |
| R21 | Responsive layout at desktop, tablet and narrow widths | Flutter Web | UI-13 (1280 px), UI-14 (390 px) + my own browser screenshots |
| R22 | Health and monitoring signals | Operations | AT-13 (readiness DEGRADED), Week 16 monitoring evidence |

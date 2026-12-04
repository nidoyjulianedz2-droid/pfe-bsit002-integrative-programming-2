# Known Limitations, Residual Risks, and Readiness Statement

This is a course prototype tested in a controlled, non-production environment with fictional data.
UAT acceptance and passing tests do **not** authorize production deployment.

## Demonstrated capability (backed by evidence in `evidence/`)
- Complete workflow: submit, validate, auto-assign, verify/reject/exception, staff resolution, acknowledgement, closure, audit trail.
- Automation: assignment, duplicate detection, pending-review alerts, signed status notifications with bounded retry, dead letter and staff alert.
- Security controls: HTTPS (TLS 1.3 observed), token authentication, server-side RBAC, input validation, encryption at rest of the reference, message authentication with replay protection, safe logging, fail-closed configuration, sign-in throttling, security headers, CORS allow-list.
- Reliability: recovery from dependency outage and process crash; rollback from a failed release; restore from backup.

## Known limitations
| # | Limitation | Effect |
|---|---|---|
| L1 | Single API instance; SQLite single writer | No horizontal scaling; downtime during restarts (about 0.1 s to ready in drills) |
| L2 | Throttling, token revocation and circuit-breaker state are in memory | Reset on restart; not shared across instances |
| L3 | No refresh tokens; token in memory | Users sign in again after 15 min or page reload |
| L4 | Notification service is a simulator | Real provider error codes, rate limits and delivery receipts are untested |
| L5 | Verifier checks the reference against cashier records manually | No integration with the bank/e-wallet/cashier system |
| L6 | Flutter tests and browser screenshots must be produced on a machine with the Flutter SDK | The build environment used for backend evidence had no Flutter SDK |
| L7 | Performance measured on one 2-vCPU machine with client and server together, 45 s per run | Not evidence of production capacity |
| L8 | Accessibility checked by design (labels, focus order, live regions) but not with a screen reader audit | Possible gaps for assistive-technology users |
| L9 | No content security policy on the Flutter host page | Must be added at the web server when hosting is decided |

## Residual risks
| Risk | Likelihood / impact | Current control | Recommended next control |
|---|---|---|---|
| Stolen access token used until expiry | Low / Medium | 15-min expiry, HTTPS, logout revocation, role re-check | HttpOnly cookie session or SSO; shorter TTL with refresh |
| Account lockout used to annoy a user (5 bad guesses) | Medium / Low | Temporary 5-min lock only | Per-IP limits, CAPTCHA after failures, SSO |
| Loss or leak of encryption/fingerprint keys | Low / High | Keys only in environment; fail-closed if missing | Managed secret store / KMS, documented rotation, key backups held separately |
| Self-signed certificate in test | n/a in production | Dev only | CA-issued certificate at a reverse proxy |
| Insider misuse by a verifier | Low / Medium | Only assigned items decrypted; every view audited | Periodic audit review, four-eyes on exceptions |
| Notification never reaches a student | Medium / Low | Dead letter + HIGH alert + manual retry/resolve | Second channel (in-app inbox), daily dead-letter report |
| SQLite file corruption or disk loss | Low / High | WAL, integrity check, `VACUUM INTO` backups | PostgreSQL with point-in-time recovery |

## Conditional readiness recommendation (Week 16)
**Ready for a supervised pilot in a controlled environment, not for production**, on these conditions:
1. Hosting with a CA certificate, the CSP header, and secrets in a secret store.
2. Real notification provider integrated and its error codes classified.
3. Daily backup job with a restore test; key backups stored separately.
4. Flutter Web workflow verified in the browser at desktop, tablet and phone widths (my own evidence).
5. Single instance accepted for pilot volume (ordinary profile showed p95 3.3 ms, peak profile 220 requests/s with 0 errors on the test machine).

# Maintenance and Handover Plan

## Ownership
| Area | Owner role | Responsibility |
|---|---|---|
| Dead letters and alerts | Service staff (daily) | Retry or resolve dead letters; act on overdue and duplicate alerts |
| Verifier accounts and load cap | Office supervisor | Activate/deactivate verifiers, adjust `ASSIGN_MAX_LOAD` |
| Application and dependencies | Maintainer (IT) | Updates, tests, releases, rollback |
| Keys and certificates | Maintainer + security officer | Rotation, backup of keys, certificate renewal |

## Routine tasks
| Frequency | Task | How |
|---|---|---|
| Daily | Check open alerts and dead letters | Staff screen > Alerts / Failed notifications |
| Daily | Backup database | `VACUUM INTO` to dated file; keep 14 days; copy off-host |
| Weekly | Review audit events of `VIEW_FULL_REFERENCE` | SQL over `audit_events` |
| Monthly | Restore test from a backup | Rehearse drill 3 (`npm run drill:recovery`) |
| Monthly | Node.js and Flutter security updates | Update, run `npm test` + `flutter test`, redeploy |
| Each release | Secret scan, full tests, contract test (OpenAPI = routes) | `npm run scan:secrets`, `npm test` |
| Every 90 days | Rotate `TOKEN_SIGNING_KEY` and `NOTIFY_SIGNING_KEY`; add a new `REF_ENCRYPTION_KEYS` entry first in the ring | Users sign in again after token key rotation |
| Before expiry | Renew TLS certificate | At the reverse proxy |

## Release and rollback procedure
1. Tag the release; run `npm test`, `flutter test`, secret scan.
2. Back up the database (`VACUUM INTO`).
3. Deploy; check `/health/ready` is `UP` within 30 s and `/api/v1/metrics` shows no 5xx.
4. If start-up fails (exit 78 = configuration) or errors rise: restore the previous release and its configuration; if data was changed, restore the backup (rehearsed in Week 16, about 0.1 s to ready).

## Recommended next work (outside current evidence)
1. PostgreSQL and a second API instance (with a database lock for the assignment sweep).
2. University SSO (OIDC) instead of local passwords.
3. Real notification provider and an in-app notification inbox.
4. Screen-reader accessibility audit and fixes.
5. Daily summary report for the office (the module scenario's manual daily summary).

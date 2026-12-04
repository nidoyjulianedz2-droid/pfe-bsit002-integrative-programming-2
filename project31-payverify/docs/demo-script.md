# Week 18 Demonstration Script (about 12 minutes) and Fallback Plan

Build: tag `v1.0.0-final`. Data: fictional seeded accounts only. Keep `.env.local` closed and off-screen.

## Before the session (T-30 min)
1. `npm run notify-sim` and `npm start` (backend), `flutter run -d chrome --web-port 5000 --dart-define=API_BASE_URL=https://localhost:8443`.
2. Open `/health/ready` → `UP`. Open three browser profiles/windows: student1, verifier1 (and verifier2), staff1.
3. Prepare references: `GC-20261205-0001` (normal), `GC-20261205-0002` (reject), `GC-20261205-0003` (for student3).
4. Have the fallback folder open: `evidence/` + `docs/diagrams/*.png` + recorded screen video (recorded by me in Week 17/18).

## Sequence
| # | Time | Presenter | Show | Point to make | Evidence if live demo fails |
|---|---|---|---|---|---|
| 1 | 1 min | `[name]` | Architecture diagram | Trust boundaries; why the browser holds no secrets | `docs/diagrams/architecture.png` |
| 2 | 2 min | `[name]` | Student submits `...0001`; tries `ab` and 0.50 first | Client validation mirrors server; Idempotency-Key | UI-12, VT-08 |
| 3 | 1 min | `[name]` | Item turns "Under review" | Hybrid trigger auto-assigned it (least-loaded) | S1 in `evidence/week13/automation-summary-*.json` |
| 4 | 2 min | `[name]` | Verifier opens item (full reference), verifies | Decryption only for assignee, audited; version check | FT-01, audit sequence |
| 5 | 1 min | `[name]` | Student acknowledges; staff closes | Full lifecycle + audit trail | FT-01 |
| 6 | 1 min | `[name]` | Student tries the verifier API / expired token | Server-side RBAC; 403/401 | SEC-03..SEC-09 in `evidence/week14/security-evidence-*.json` |
| 7 | 2 min | `[name]` | Transient failure: `curl -X POST localhost:4100/__faults -d '{"transientFailures":2}'` then verify an item; show logs | Backoff + jitter, bounded retries, SENT on attempt 3 | S2 log lines in `evidence/week13/automation-run-*.jsonl` |
| 8 | 1 min | `[name]` | Verify student3's item → Failed notifications tab → Handled manually | Permanent failure routed to a human | S3 |
| 9 | 1 min | `[name]` | `npm test` summary + Week 16 numbers | 84 tests; performance limits stated honestly | `evidence/week17/full-suite-*.txt`, `evidence/week16/perf-*.json` |

## Fallback rules
- If the API or browser fails: say so, switch to the evidence file in the last column, and continue. Do not edit evidence during the session.
- If the network/projector fails: use the printed evidence map and diagrams.
- Freeze rule: no code changes after the tag. Any authorized correction gets a new tag and a rerun of affected tests.

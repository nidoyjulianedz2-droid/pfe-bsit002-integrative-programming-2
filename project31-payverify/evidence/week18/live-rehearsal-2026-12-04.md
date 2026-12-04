# Live rehearsal on my laptop (Julian Edz Nidoy) - 2026-12-04

Environment: MacBook Air (Intel), macOS 12, Node.js v22.23.5, Flutter 3.24.5 (debug build via `flutter run -d chrome`),
API over HTTPS with the local development certificate, notification simulator on port 4100. Fictional accounts only.

Transcribed from the `npm start` terminal (times UTC). Save the matching screenshots in this folder.

| Time (UTC) | Log event | Detail | Result |
|---|---|---|---|
| 11:25:58.084 | submission.decided | verifier verifies ••••0002 | VERIFIED |
| 11:25:58.222 | notify.transient_failure_retry_scheduled | attempt 1 of 4, HTTP_503 | retry in 382 ms |
| 11:25:58.829 | notify.transient_failure_retry_scheduled | attempt 2 of 4, HTTP_503 | retry in 210 ms |
| 11:25:59.279 | notify.sent_after_retry | attempt 3, httpStatus 202 | SENT |
| 11:29:52.525 | notify.dead_lettered_for_human_action | attempt 1, HTTP_422, failureKind permanent | routed to STAFF_ALERT_QUEUE |

Correlation id of the retry sequence: 071dc29e-b301-4253-8102-afaaa113eff6.
The two HTTP 503 responses were injected with:
`curl -X POST http://127.0.0.1:4100/__faults -d '{"transientFailures":2}'`

Observed in the browser during the same session:
- student1 empty state: "No submissions yet. Submit your first payment reference."
- ••••0001 went QUEUED → Under review → Verified → Acknowledged → Closed.
- Submitting GC-20261205-0002 a second time: "You already submitted this payment reference."
- Verifier review panel showed the full reference GC-20261205-0001 to the assigned verifier (Cashier Verifier One).
- Findings P-01 and P-02: see docs/defect-log.md.

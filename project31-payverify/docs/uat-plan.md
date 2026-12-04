# UAT Plan and Record - Project 31 Payment Verification Queue

**Status of this file:** the plan, roles, scenarios and acceptance criteria are complete. The *Actual result*, *Finding*, *Disposition* and *Sign-off* columns must be filled in **during the real UAT session with testers**. Do not pre-fill them.

## Scope and roles
- Build under test: tag `week17-uat` (or later, record the exact commit).
- Environment: staging-like profile (HTTPS, `NODE_ENV=production`), fictional accounts from `scripts/seed.js`, notification simulator.
- Roles (representative users, not developers where possible): Student tester, Cashier/Verifier tester, Service-staff tester, Observer/recorder, Facilitator. The instructor or a designated reviewer is the acceptance authority.
- Out of scope: real payments, real student data, production hosting.

## Acceptance criteria
- All **critical** scenarios (C) pass; no open finding of severity High.
- Every finding has a disposition: Fix now / Fix later / Not a defect / Out of scope.
- Every *Fix now* item is retested and the retest recorded.

## Scenarios
| ID | Role | Scenario | Steps (summary) | Expected result | Crit. | Actual result | Pass/Fail | Finding / severity | Disposition | Retest |
|---|---|---|---|---|---|---|---|---|---|---|
| UAT-01 | Student | Sign in and submit a valid reference | Sign in as student1; submit GCash, PHP 1,500, today | Success message; item shows "Queued" then "Under review" | C | | | | | |
| UAT-02 | Student | Validation feedback | Enter `ab`, amount 0.50, no channel; submit | Clear messages under each field; nothing submitted | C | | | | | |
| UAT-03 | Student | Duplicate reference | Submit the same reference again | Message: already submitted | C | | | | | |
| UAT-04 | Verifier | Review and verify | Sign in as verifier; open item; verify | Full reference visible; item leaves queue; success message | C | | | | | |
| UAT-05 | Verifier | Reject with reason | Reject with "Amount does not match" | Student sees "Rejected (Amount does not match)" | C | | | | | |
| UAT-06 | Verifier | Raise exception | Raise "Partial payment" | Item appears in staff Exceptions | C | | | | | |
| UAT-07 | Staff | Resolve exception | Return to queue | Item reassigned to a verifier | C | | | | | |
| UAT-08 | Student | Acknowledge outcome | Acknowledge a verified item | Status "Acknowledged" | C | | | | | |
| UAT-09 | Staff | Close record | Ready to close > Close | Status "Closed" | C | | | | | |
| UAT-10 | Staff | Failed notification | Verify an item for student3 (no contact); open Failed notifications | Entry shown; "Handled manually" clears it | C | | | | | |
| UAT-11 | Student 2 | Another student's reference | student2 submits student1's reference | Accepted as "Additional review"; staff sees duplicate alert; student2 not told whose | C | | | | | |
| UAT-12 | Any | Unauthorized access | Student tries the verifier screen URL / API | Refused; no data shown | C | | | | | |
| UAT-13 | Any | Session expiry / sign-out | Wait 15 min or sign out | Returned to sign-in with a clear message | | | | | | |
| UAT-14 | Any | Server unavailable | Stop the API, try an action | "Cannot reach the server" message; retry works after restart | | | | | | |
| UAT-15 | Any | Narrow screen | Repeat UAT-01 and UAT-04 at 390 px width | All controls usable, no overflow | | | | | | |
| UAT-16 | Any | Keyboard only | Complete UAT-01 with keyboard only | Logical focus order; visible focus | | | | | | |

## Findings log
| Finding ID | Scenario | Description | Severity | Disposition | Fixed in commit | Retest result | Date |
|---|---|---|---|---|---|---|---|
| | | | | | | | |

## Sign-off
UAT acceptance does not authorize production deployment.

| Role | Name | Decision (Accept / Accept with conditions / Reject) | Date |
|---|---|---|---|
| Acceptance authority | | | |
| Recorder | | | |

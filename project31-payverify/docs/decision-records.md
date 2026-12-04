# Architecture and Engineering Decision Records

Format: context, decision, alternatives, consequences (including disadvantages), evidence, review condition.

## ADR-001 Trigger pattern for queue assignment - hybrid (event kick + periodic sweep)
- **Context:** New and requeued items must reach a verifier quickly. A missed event must not strand an item.
- **Decision:** Assign immediately after a submission/requeue (event-driven kick, coalesced over 20 ms) and also run a sweep every `ASSIGN_POLL_MS` (5 s) as a safety net. Pending-review SLA checks use a scheduled sweep (`ALERT_SWEEP_MS`, 60 s).
- **Alternatives:** (a) schedule only - simple but adds up to one interval of latency; (b) event only - fastest but a lost kick (crash between commit and kick) strands the item; (c) external message broker - durable events but a new service to operate, out of proportion for one office.
- **Consequences:** Two code paths reach the same function, so assignment must be idempotent (compare-and-set on status + version). Sweep cost grows with queue size (bounded by `LIMIT 50`).
- **Evidence:** AT-04, AT-05, S1 (auto-assigned within the demo), HT-07/HT-08 concurrency checks.
- **Review when:** more than one API instance is deployed (needs a database lock or leader election).

## ADR-002 Notification delivery - transactional outbox with bounded retry and dead letter
- **Context:** Students must be told about outcomes, but the notification service is outside our control and can fail.
- **Decision:** Write the notification row in the same transaction as the status change; a dispatcher sends it. Transient failures (5xx, 408, 425, 429, timeout, network) retry with exponential backoff and full jitter (base 500 ms, cap 8 s, max 4 attempts, 3 s timeout). Permanent failures (other 4xx) and exhausted retries go to `DEAD` with a HIGH alert for staff. A circuit breaker pauses dispatch after 5 consecutive transient failures for 10 s. Leases (15 s) let another run reclaim rows from a crashed worker.
- **Alternatives:** (a) call the service inside the request - simple, but a slow provider slows the student's request and a failure after commit loses the message; (b) fire-and-forget - silent loss; (c) unlimited retry - hides permanent problems and can hammer a failing service.
- **Consequences:** Delivery is at-least-once, so the receiver must de-duplicate by `eventId` (implemented in the simulator). Notifications are delayed by up to the poll interval. Staff must watch the dead-letter list.
- **Evidence:** S2 (2 x 503 then sent on attempt 3), S3 (422 dead-lettered after 1 attempt), AT-07..AT-13, HT-06, recovery drill 1.
- **Review when:** a real email/SMS provider is chosen (map its error codes into `classifyFailure`).

## ADR-003 Backend runtime - Node.js 22 with built-in modules only
- **Context:** The team needed HTTPS, crypto, a test runner and a database for a small API, in an environment where package installs may be restricted.
- **Decision:** Node.js 22 using only built-in modules (`http/https`, `crypto`, `node:test`, `node:sqlite`). No third-party runtime dependencies.
- **Alternatives:** (a) Express/Fastify + PostgreSQL driver - familiar, richer ecosystem, but more dependencies to audit and update; (b) Dart (shelf) backend - one language with Flutter, smaller ecosystem for crypto/ops; (c) Python FastAPI - strong validation library, second language for the team.
- **Consequences:** Zero dependency supply-chain surface and fast start-up; but the team owns the small router, JWT handling and validation code, so they must be tested well (they are: AU-*, CR-*, VT-*). `node:sqlite` is marked experimental in Node 22.
- **Evidence:** 84 backend tests passing; `npm ls` shows no runtime dependencies.
- **Review when:** the API grows beyond about 30 endpoints, or `node:sqlite` changes its API.

## ADR-004 Data store - SQLite (WAL) for the prototype, PostgreSQL recommended for production
- **Context:** One office, low volume, single API instance, controlled test environment.
- **Decision:** SQLite file in WAL mode; backups with `VACUUM INTO`.
- **Alternatives:** PostgreSQL (concurrency, roles, point-in-time recovery, managed hosting) - recommended for production but needs a server to run and secure.
- **Consequences:** Single writer; one API instance only. Default WAL `synchronous=FULL` makes each commit wait for disk (visible as submit p99 of 121 ms at peak in Week 16).
- **Evidence:** Week 16 performance runs; recovery drills 2 and 3 (backup and restore matched counts and `integrity_check = ok`).
- **Review when:** more than one instance or more than one office is needed.

## ADR-005 Protecting the payment reference - AES-256-GCM + keyed HMAC fingerprint + masking
- **Context:** References are financial identifiers. Duplicates must be detected; only the assigned verifier needs the full value.
- **Decision:** Encrypt at rest with AES-256-GCM (submission id as associated data, key ring with key id for rotation). Store an HMAC-SHA256 fingerprint (separate key) for duplicate detection and only the last 4 characters for display. Decrypt only for the assigned verifier and audit each view. Notifications and student views show the masked value.
- **Alternatives:** (a) plain storage - simplest, exposes every reference in a database copy; (b) unkeyed SHA-256 for duplicates - references have low entropy and could be brute-forced offline; (c) database-level encryption only - protects disks but not database dumps or logs.
- **Consequences:** Key loss makes references unreadable (back up keys separately from the database). Fingerprint key rotation requires recomputing fingerprints.
- **Evidence:** CR-01..CR-05, DM-01, DM-02, at-rest sample in Week 14 evidence.
- **Review when:** a managed key service (KMS) becomes available.

## ADR-006 Authentication - short-lived HS256 tokens, role checked against the database
- **Context:** A browser client cannot keep secrets; roles must not be trusted from the client.
- **Decision:** 15-minute HS256 tokens (iss, aud, exp, jti); `alg` must be HS256; on every request the user's active flag and role are re-read from the database. Token kept in memory in the Flutter app (lost on reload). Logout revokes the `jti` in memory. Passwords hashed with scrypt; sign-in throttled after 5 failures.
- **Alternatives:** (a) server sessions with an HttpOnly cookie - avoids token exposure to scripts but needs CSRF protection and cross-site cookie setup; (b) university SSO (OIDC) - best long-term, not available in the test environment.
- **Consequences:** No refresh token, so users sign in again every 15 minutes or after reload. Revocation and throttling state is lost on restart.
- **Evidence:** AU-01..AU-09, CR-06, CR-08, HT-01, SEC-02..SEC-05.
- **Review when:** SSO is available - replace local passwords.

## ADR-007 Client - Flutter Web, no state-management package
- **Context:** Course requires Flutter Web; the workflow has three roles and few screens.
- **Decision:** `ChangeNotifier` session + `StatefulWidget` screens, one `ApiClient` mapping HTTP outcomes to typed UI errors; `http` is the only dependency.
- **Alternatives:** Provider/Riverpod/Bloc - better for larger apps, more concepts to defend for this size.
- **Consequences:** Some repeated load/error code (reduced with `AsyncBody` and a shared staff-tab base class).
- **Evidence:** `frontend/test` (UI-01..UI-14) - to be run with `flutter test` by me (Julian Edz Nidoy).

# PayVerify - Payment Verification Queue (Project 31)

PFEBSIT 002 Integrative Programming and Technologies 2 · Weeks 13–18 · Flutter Web solution
Student: Julian Edz Nidoy (individual project)

Students submit payment references; cashiers/verifiers review them; service staff handle exceptions, failed
notifications and closure. The system keeps the financial data it handles to a minimum: no payer names, no
account numbers, no receipt images, and the reference itself is encrypted at rest.

> Prototype for a controlled test environment with **fictional data only**. Not production ready - see
> [docs/limitations-and-risks.md](docs/limitations-and-risks.md).

## Repository layout
```
backend/            Node.js 22 API (no third-party runtime dependencies)
  src/              app.js (routes), domain/, automation/, security/, notify-sim/ (simulated notification service)
  test/             node:test suites - functional, invalid/boundary, authN/authZ, crypto, automation, hardening, contract
  scripts/          seed, dev secrets/cert, evidence runners (automation, security, perf, recovery drill), secret scan
  .env.example      configuration example - NO secrets
frontend/           Flutter Web client (lib/, test/, web/)
docs/               openapi.yaml, decision records, diagrams, traceability, defect log, UAT plan, limitations, maintenance
evidence/week13..   generated logs, test runs and measurements (each file names build, time and environment)
```

## Prerequisites
- Node.js **22.13 or later** (uses built-in `node:sqlite`), Git, OpenSSL (for the dev certificate)
- Flutter SDK **3.22 or later** with web enabled (`flutter config --enable-web`), Chrome or Edge

## Run the backend
```bash
cd backend
npm run secrets:dev        # creates .env.local with random keys + demo password (git-ignored)
npm run cert:dev           # self-signed cert for https://localhost (git-ignored)
npm run seed               # fictional users: student1-3, verifier1-2, staff1
npm run notify-sim         # terminal 1: simulated notification service on :4100
npm start                  # terminal 2: API on https://localhost:8443
```
The demo password is the `SEED_DEMO_PASSWORD` value in `backend/.env.local`. Never commit, share or screenshot that file.
Open `https://localhost:8443/health/live` once in the browser and accept the development certificate warning,
otherwise the Flutter app cannot call the API.

## Run the Flutter Web client
```bash
cd frontend
flutter create . --platforms=web   # first time only: adds missing web icons; keeps lib/ and test/
flutter pub get
flutter test                       # UI-01..UI-14
flutter run -d chrome --web-port 5000 --dart-define=API_BASE_URL=https://localhost:8443
```
`--web-port 5000` must match `CORS_ORIGINS` in `.env.local`. Release build: `flutter build web --release --dart-define=API_BASE_URL=...`.

## Tests and evidence
```bash
cd backend
npm test                                   # all backend tests
npm run demo:automation -- ../evidence/weekNN     # S1-S5: success, transient retry, permanent dead letter, duplicate, SLA alert
npm run evidence:security -- ../evidence/weekNN   # TLS, fail-closed config, 16 adverse cases, leak check
npm run perf -- --env B --profile peak --duration 45 --out ../evidence/weekNN
npm run drill:recovery -- ../evidence/weekNN      # crash/outage recovery, failed-release rollback, restore from backup
npm run scan:secrets
```

## API
OpenAPI 3.1: [docs/openapi.yaml](docs/openapi.yaml) (checked against the router by test CT-01). Open it in Swagger Editor or a similar viewer.

## Configuration
All settings come from environment variables (`backend/.env.example`). The API **refuses to start** (exit code 78)
if a key is missing, still `CHANGE_ME`, or too short, and in `NODE_ENV=production` without TLS files.

## Release tags
| Tag | Contents |
|---|---|
| `week13-14-baseline` | Automation, security controls, Flutter client (Weeks 13 and 14 evidence) |
| `week15-hardened` | Six hardening fixes + regression evidence |
| `week16-evaluated` | Workload, monitoring, recovery and rollback evidence |
| `week17-uat` | OpenAPI, README, decision records, UAT plan, maintenance plan |
| `v1.0.0-final` | Frozen build for the Week 18 demonstration and defense |

## Acknowledgements
- AI assistance: this solution was developed with the help of an AI assistant (Claude, Anthropic). I have
  reviewed, run and tested it and am responsible for explaining and defending every part.
- Standards and references: OpenAPI Specification 3.1.1; OWASP ASVS 4.0.3; Microsoft Azure Architecture Center - Retry and Circuit Breaker patterns; Node.js and Flutter documentation.
- Libraries: Flutter SDK, `package:http`, `flutter_lints`. Backend uses Node.js built-in modules only.

# Evidence Map - Final Portfolio Structure (Week 18)

Student: Julian Edz Nidoy (individual project). Items marked **[To add]** must be produced by me on my own machine or in my own session; they are not in the repository yet.

| Section | Contents | Location |
|---|---|---|
| 01 Executive overview and bounded problem | Problem, users, bounded workflow, non-goals | Week 13 document §1–2; README |
| 02 Requirements, roles, workflow, acceptance | R1–R22, roles, state machine, acceptance criteria | `docs/traceability.md`; `docs/diagrams/states.png`; `docs/uat-plan.md` |
| 03 Architecture, data flow, interfaces, decisions | Component + sequence + deployment diagrams, ADR-001..007, OpenAPI | `docs/diagrams/`; `docs/decision-records.md`; `docs/openapi.yaml` |
| 04 Flutter Web source, responsive UI, validation, states | Source, widget/state tests, screen flow | `frontend/lib`, `frontend/test`; `docs/diagrams/screenflow.png`; **[To add]** `flutter test` output, browser screenshots at 1280 / 768 / 390 px, recording |
| 05 Backend source, API docs, example config, data model | Source, OpenAPI, `.env.example`, schema | `backend/src`; `docs/openapi.yaml`; `backend/.env.example`; `backend/src/db.js` |
| 06 Automation, security, encryption, protected config | S1–S5 run and logs; SEC-01..16; TLS; fail-closed; leak check | `evidence/week13/`; `evidence/week14/` |
| 07 Functional, adverse, interoperability, reliability, security, regression | Test runs, before/after hardening, defect log | `evidence/week13/`, `evidence/week14/`, `evidence/week15/`, `evidence/week17/full-suite-*.txt`; `docs/defect-log.md` |
| 08 Performance, deployment, monitoring, rollback, recovery | Env A/B ordinary + B peak; monitor timelines; three drills | `evidence/week16/`; `docs/diagrams/deployment.png`; `docs/limitations-and-risks.md` |
| 09 UAT plan, results, findings, dispositions, retest | Plan and scenarios ready | `docs/uat-plan.md` + **[To add]** completed results, findings, retests, sign-off |
| 10 Limitations, residual risks, maintenance, next work | | `docs/limitations-and-risks.md`; `docs/maintenance-plan.md` |
| 11 Demo script, fallback evidence, presentation | | `docs/demo-script.md`; **[To add]** slides and recording |
| 12 Individual contribution records, reflections, viva preparation | Templates and viva question bank | Week 18 document; **[To add]** my own contribution record and reflection |

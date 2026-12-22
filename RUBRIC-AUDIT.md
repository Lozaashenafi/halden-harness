# Grading-readiness audit

Audit date: 2026-12-20. Rubric source: the local official `docs/TRP2 Week 2 Final_ Friday run, sandbox run and code (submissions and rubrics).docx`, code rubric, six rows. The assignment file is ignored and is not submitted by this repository. Scores are conservative provisional estimates, not official grading.

## Provisional category scores

| Category | Score / 5 | Basis |
| --- | ---: | --- |
| Discovery and molds | 1 | Strong synthetic example artifacts, but no accessible actual graded-run conversations; actual Claude attempts stopped before a valid executable candidate. |
| Build and traceability | 2 | A private product repository and commit are externally observable and package-fingerprint bound. Issue creation is not verified; no durable local publisher receipt was retained; no complete product/run/issue ledger. |
| Checks and gate | 2 | Strict checks, synthetic holdout reports and local gates exist. They are not an external independent examiner; there is no successful actual graded candidate or actual failed-release record for the target run. |
| Deployment and traffic | 1 | Shared routing, idempotency and version code are tested locally. No actual deployment, graded delivery log, live traffic switch or in-flight cutover evidence. |
| Routing and cost | 2 | Provider selection and persistent reservation ledgers exist, and some provider cost is reported. There is no complete measured per-stage/per-change/per-delivery RESULTS dataset; token and Claude cost detail is incomplete. |
| Claims | 2 | Extensive historical claims and limits are documented. Older statements conflict with the subsequently observed private repository; this audit addendum identifies that correction, but not every historical claim has a line-by-line evidence citation. |
| **Total** | **10 / 30** | Provisional; six code categories only. |

## Requirement matrix

| Category | Requirement | Result | Evidence / gap |
| --- | --- | --- | --- |
| Discovery and molds | Persisted graded conversation for each actual mold | MISSING | `conversations/README.md`; runtime storage in `data/` is ignored and `data/conversations/` is empty. |
| Discovery and molds | Persona answers and stable evidence references | PARTIAL | Synthetic answer and evidence ID in `examples/m3/library/1.0.0/evidence.json`; actual run evidence is not exported. |
| Discovery and molds | Mold decisions, defaults and contradictions | PARTIAL | Synthetic `mold.json` contains completeness and decision records. Actual Claude reports contain no executable-approved mold lineage. |
| Discovery and molds | Rule-to-plan-to-check traceability | PARTIAL | Synthetic `traceability.json`; actual Claude candidate failed before executable version. |
| Build and traceability | Actual product repository | PARTIAL | Remote repository exists and package fingerprint matches saved authorization: `ledger/github-publication-check.json`. The summary remains `candidate_packaged`; no publisher journal was retained at the recorded path. |
| Build and traceability | Issue creation and issue/run linkage | PARTIAL | Was missing on 2026-12-20 (no issue operation in the publisher). Since 2026-12-22 the publisher opens one issue per release and the commit names it and the run. Covered by `tests/publishing.test.ts` G1b. No real issue exists yet. |
| Build and traceability | Commits identify harness/operator, issue and run | PARTIAL | Remote commit message contains product version and `library-run`, but no issue reference or independently verified harness identity. |
| Build and traceability | Actual routing decisions and run IDs | PARTIAL | Failed attempts and their run IDs are summarized in `ledger/integration-attempts.json`; the latest pointer is stale `in_progress`, and no completed candidate route exists. |
| Build and traceability | Accurate release time and lineage | PARTIAL | Actual commit timestamp and version binding are observed; a durable local `remote_verified` receipt was not retained; no subsequent version lineage. |
| Checks and gate | Design names check locations | PASS | `DESIGN.md` maps builders, verifier, examination and gate. |
| Checks and gate | Separate examiner | PARTIAL | Local synthetic holdouts in `src/examination/` and `examples/m4/`; examiner definitions are in the same repository and not an external independent service. |
| Checks and gate | Gate decisions and rule coverage | PARTIAL | Local eligibility/report artifacts and tests exist; no eligible real-Claude candidate for the target run. |
| Checks and gate | Failure records and release blocking | PARTIAL | Synthetic rejected-candidate artifacts and failed real-model ledger exist; no target candidate reached release gate. |
| Deployment and traffic | Version routing and idempotency | PARTIAL | Shared runtime implementation and local regression tests exist. |
| Deployment and traffic | Actual deployed endpoint/traffic | PARTIAL | Was missing on 2026-12-20. Since 2026-12-22 `Dockerfile` builds an image whose entrypoint serves the front door on `$PORT`, and each release is pushed to `SIMHOURS_GIT_REMOTE`. A local build and `/health` probe pass. No graded traffic exists. |
| Deployment and traffic | `deliveries/` with request, served version, status and time | MISSING | `deliveries/README.md` explains why mixed ignored local records do not qualify. |
| Deployment and traffic | Safe in-flight version switch | PARTIAL | Local version binding and recovery are tested; no production cutover or live in-flight delivery evidence. |
| Routing and cost | Provider/model routing records | PARTIAL | Model selection and dispatch counts are recorded in sanitized integration report ledger. |
| Routing and cost | Reservations versus actual cost distinguished | PASS | `RESULTS.md` calls reservations ceilings and leaves unavailable Claude cost null. |
| Routing and cost | Complete tokens/cost/time per stage/change/delivery | PARTIAL | Was missing on 2026-12-20. Since 2026-12-22 `npm run evidence:export` writes the per-stage and per-order cost and token tables and the per-delivery log. No graded run has filled them yet. |
| Routing and cost | Measured routing effect | MISSING | No matched before/after routing experiment is recorded. |
| Claims | Claims linked to artifacts | PARTIAL | Current audit adds linked evidence, but historical claims are not all cited per statement. |
| Claims | Every gap/failure disclosed | PARTIAL | Current audit records current known gaps; some prior milestone claims are time-bound and need contextual reading. |
| Claims | Client trust note | PASS | Current audit states what evidence supports and does not support, including the remote journal discrepancy and deployment boundary. |

## Scope of fixes in this audit

The repository now provides tracked evidence entry points, a sanitized attempt ledger, read-only remote publication evidence, a release ledger, design map, result limitations, interview Q&A and two regression checks that prevent the saved audit from promoting failed attempts or confusing publication with deployment. No issue was created, no external record was changed, and no claim of missing graded-run evidence was converted into a pass.

## Update 2026-12-22: built gaps

| Gap named above | What now exists | What is still missing |
| --- | --- | --- |
| Deployment image and `$PORT` entrypoint | `Dockerfile` and `.dockerignore`; entrypoint `node dist/index.js` serves `$PORT` with `HOST=0.0.0.0`; git is in the image | A Sim Hours image digest and graded sandbox run |
| Product Git remote | `src/publishing/sandbox-remote.ts` pushes one commit per release to `SIMHOURS_GIT_REMOTE` and records URL and commit in the release record | A real sandbox remote |
| Release issues | `GitHubClient.issue` and one issue per release; the release commit names the issue and the run | Real issues in a product repository |
| Conversations, molds, delivery logs | `npm run evidence:export` writes all three folders, plus `ledger/costs.json` and the `RESULTS.md` cost block | A run that produces them |
| Cost and token tables | Per stage, per order and average per delivery from saved call records | A graded run with recorded cost |
| Successful real-model candidate | Nothing new | Still blocked: all logged attempts failed closed; it needs a live run |

None of these rows is a graded result. They are code and local checks.

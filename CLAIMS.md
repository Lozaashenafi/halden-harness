# Milestone 6 — Anthropic provider, Gemini MCP client and controlled real publishing

## 2026-12-20 grading audit addendum

The current checkout and sanitized evidence are audited in [RUBRIC-AUDIT.md](RUBRIC-AUDIT.md). This addendum supersedes older time-bound statements in this file that said no real GitHub repository had ever been created: a read-only authenticated API check now confirms private `Lozaashenafi/harness-library-publish-check-20261219`, `main` at `ce45a8dcfc0457e998779e4e10c1c5d3cbc94a09`. The remote package manifest fingerprint matches the saved signed authorization for `library-run/desk/1.0.0`. The saved integration summary still says `candidate_packaged`, and no durable publisher journal was retained at its recorded storage path. The GitHub issue endpoint returned 403; no issue is claimed. The remote repository is not deployment evidence.

The eight checked-in attempt summaries in [ledger/integration-attempts.json](ledger/integration-attempts.json) all failed closed before a real-model executable version. The actual Claude/OpenRouter application-generation objective remains incomplete. The records distinguish the `$28.107243` cumulative reservation from cost and state that actual Claude cost and normalized token totals were not available in the summary. Do not sum cumulative report rows.

New tracked evidence artifacts: `DESIGN.md`, `RESULTS.md`, `RELEASES.md`, `RUBRIC-AUDIT.md`, `INTERVIEW_QA.md`, `ledger/`, `conversations/`, `molds/`, `deliveries/`, and `tests/grading-audit.test.ts`. The added test checks that failed candidates remain failed in the audit ledger and that package publication is not mislabeled as issue creation or deployment. The existing worktree changes were preserved.

### Validation performed for the grading audit

| Command | Result | Exit |
| --- | --- | ---: |
| `npm run build` | Passed | 0 |
| `npm run build -- --noEmit` | Passed | 0 |
| `node_modules/.bin/tsc -p tsconfig.m3.json` | Passed | 0 |
| `node_modules/.bin/tsc -p tsconfig.m4.json` | Passed | 0 |
| `node_modules/.bin/tsc -p tsconfig.m5.json` | Passed | 0 |
| `node_modules/.bin/tsc -p tsconfig.m6.json` | Passed | 0 |
| `npm test` | First run 231/232 (one failure, output not retained); two subsequent full runs 232/232 | 1, then 0, 0 |
| `npm run relay:test` | 21/21 | 0 |
| `npm run test:simulation` | 9/9 scenarios, 84/84 checks | 0 |
| `node --import tsx --test tests/discovery.test.ts` | 30/30 | 0 |
| `node --import tsx --test tests/implementation.test.ts` | 38/38 | 0 |
| `node --import tsx --test tests/examination.test.ts` | 14/14 | 0 |
| `node --import tsx --test tests/packaging.test.ts` | 5/5 | 0 |
| `node --import tsx --test tests/publishing.test.ts` | 9/9 | 0 |
| `node --import tsx --test tests/m6-e2e.test.ts` | 3/3 | 0 |
| `node --import tsx --test tests/change-order-contract.test.ts` | 8/8 | 0 |
| `node --import tsx --test tests/grading-audit.test.ts` | 2/2 | 0 |
| `node --import tsx simulator/examine-products.ts` | Three synthetic products 100/100; defective revision 57/100 and blocked | 0 |
| `git diff --check` | Clean | 0 |

No paid model call, SimHours run, repository mutation, issue creation or deployment was performed during this audit. A transient aggregate test failure was not reproduced by either subsequent full run; its failing subtest was not retained, so this is disclosed rather than attributed to a cause.

Client trust note: the harness validates plans and package identities locally and makes the one observed private publication traceable by fingerprint. The assignment’s actual deployment, issue linkage and live traffic are not established by that repository. A local holdout result is not external certification.

## Confirmed Factory synthetic contract-check correction (2026-12-20)

The confirmed failure was a route-selection problem: the live root reached the normal `expired_root_order` branch, leaving no synthetic root for the change. Its sanitized route fields were `endpoint_scheme=invalid`, `synthetic_endpoint=false`, `bound_run=false`, `expiry=expired`, `selected_branch=reject_expired_root`. The follow-up safe preview identified the exact documented placeholder `check-mcp_url`. The recognizer now accepts only that exact value for an unbound expired root; arbitrary malformed endpoints and expired HTTPS orders still reject. The reported root/change product hashes differ; synthetic changes acknowledge using the persisted root product ID while preserving the submitted request fingerprint for conflict detection. This does not affect real-run product binding.

The isolated code path persists synthetic records in a separate run-hashed store. It does not create real run bindings, enter `active()`, resume background work, or call the world client. `deliver` therefore remains an ordinary no-active-product result for these checks. Real HTTPS expiry and unbound-change rejection remain strict. The behavior uses transport/binding classification rather than fixed checker IDs.

Only the two confirmed canonical order IDs bound to `check-run_id` were isolated from existing order files. Their full records are backed up under ignored `data/orders/contract-check-archive/` with directory mode 0700 and file mode 0600. Three source files were rewritten to retain all nonmatching rows. No assignment orders were removed. The stale relay process started at 02:56 local time, before the 07:45 source commit, and was stopped before the fix was tested; the post-fix worker and live result are recorded below after execution.

The added regression reproduces the expired root, 2-second delayed change, top-level boolean acknowledgements, persisted status after restart, repeated replay despite changed synthetic expiry, conflicting ID rejection, no active run and zero world calls. It now also gives the change a distinct product reference and verifies that the acknowledgement returns the persisted root product ID. A second regression proves that expired HTTPS roots and unbound real changes still reject.

### Verification for the Factory contract correction

All checks below were run against the current worktree. A fresh worker started after the exact placeholder recognizer and regression were added and connected to SimHours. No post-fix contract result has arrived yet. Browser control is unavailable (`Managed execution requires a usable CODEX_CLI_PATH`), so I could not initiate the UI check. **The live 9/9 result is not verified.** The worker is awaiting the operator's “Run the contract check” action; no success is claimed from local tests.

| Command | Result | Exit |
| --- | --- | ---: |
| `npm run build` | Passed | 0 |
| `npm run build -- --noEmit` | Passed | 0 |
| `node_modules/.bin/tsc -p tsconfig.m3.json` | Passed | 0 |
| `node_modules/.bin/tsc -p tsconfig.m4.json` | Passed | 0 |
| `node_modules/.bin/tsc -p tsconfig.m5.json` | Passed | 0 |
| `node_modules/.bin/tsc -p tsconfig.m6.json` | Passed | 0 |
| `npm test` | 235/235 passed | 0 |
| `npm run relay:test` | 21/21 passed | 0 |
| `npm run test:simulation` | 9/9 scenarios, 84/84 checks | 0 |
| `node --import tsx --test tests/discovery.test.ts` | 30/30 passed | 0 |
| `node --import tsx --test tests/implementation.test.ts` | 38/38 passed | 0 |
| `node --import tsx --test tests/examination.test.ts` | 14/14 passed | 0 |
| `node --import tsx --test tests/packaging.test.ts` | 5/5 passed | 0 |
| `node --import tsx --test tests/publishing.test.ts` | 9/9 passed | 0 |
| `node --import tsx --test tests/m6-e2e.test.ts` | 3/3 passed | 0 |
| `node --import tsx --test tests/change-order-contract.test.ts` | 11/11 passed | 0 |
| `node --import tsx --test tests/grading-audit.test.ts` | 2/2 passed | 0 |
| `node --import tsx simulator/examine-products.ts` | All three synthetic products passed; defective revision rejected | 0 |
| `git diff --check` | Passed | 0 |

The regression asserts the synthetic check records are absent from `runs.json`, the fake world received zero calls, restart preserves status and acknowledgments, changed expiry on an identical checker replay is accepted, conflicting reuse is rejected, and real HTTPS expiry/change rejection remains in place. Existing behavior tests for the relay, production, discovery, implementation, examination and publishing also passed. No paid model request, assignment attempt, GitHub operation or production release notification occurred.

## Generic production dependency wiring (2026-12-20)

The Larkspur order failed because the relay started without `SIMHOURS_TRUSTED_PROFILE`; the production workflow correctly blocked it before discovery/model dispatch. The environment had a Claude provider selection, but that alone is not sufficient authority to build a product. No authoritative Larkspur service schemas or independently authored capability policy/examiner were available, so I did not fabricate a production profile.

Both production entry points now use `loadProductionDependencies()` before opening HTTP or relay listeners. When an operator profile exists, startup loads and validates it, selects the one configured provider, and injects that provider into discovery/planning. Provider construction does not dispatch a request. Invalid provider configuration fails startup without fallback. Production entry points set `requireTrustedProfile`; generic orders cannot dispatch a model without a trusted local policy/verifier/examiner. Halden compatibility remains available without that profile. `integration:preflight` reports the profile selector and fails with a clear error when it is absent. `.env.example` documents `SIMHOURS_TRUSTED_PROFILE`.

The order manager already persisted sanitized failure notes; a new regression proves the missing-profile reason survives restart and no scripted/model provider is called. A separate local end-to-end test ran an unfamiliar fictional archive client through discovery, executable planning, local verification, holdout examination, activation, Factory release operations and actual delivery using the shared generic runtime and a fixture-backed trusted profile. This uses scripted local evidence and is not real-model or Larkspur acceptance.

The synthetic contract store also now reopens a pre-existing run-hashed directory instead of treating it as exhausted capacity. The exact `check-mcp_url` contract regression precreates that directory to cover recovery.

Validation after these changes: build and no-emit build passed; main suite **239/239**; relay **21/21**; simulation **9/9 scenarios, 84/84 checks**; discovery **30/30**; implementation **38/38**; examination **14/14**; packaging **5/5**; publishing **9/9**; M6 E2E **3/3**; combined contract, dependency and generic release suites **17/17**; M3–M6 TypeScript checks passed; `git diff --check` passed (all exit 0). `integration:preflight` correctly exited 1 because the actual environment has no `SIMHOURS_TRUSTED_PROFILE`. No paid request or graded SimHours attempt was made. The local unfamiliar-client end-to-end passed using an operator-authored synthetic fixture profile; the real Larkspur build remains blocked until an operator supplies a trusted profile based on its actual service contract and holdout oracle.

## Unified Claude/OpenRouter end-to-end integration update

This update starts from commit `7f74b8e` on `main`. The M6 worktree was already modified and contained uncommitted provider/client, fixture, documentation and test changes; those changes were preserved. The earlier M6 record reported 190 passing main tests, build and M6 typecheck success, and 9/9 simulation scenarios (83/83 checks). Current validation results for this update are recorded below after execution.

- Added `integration/end-to-end.ts` and `integration:end-to-end` commands. One OpenRouter-prebound order, one shared run ID, one product ID and the mold's exact executable version are carried through actual Claude-backed discovery and planning, local build verification, separate holdout examination, local activation, OpenRouter deliveries, observable fake-service/state assertions, packaging, package verification and secret scanning.
- The combined path injects only `configuredProvider()` (which requires explicit Anthropic mode and the persistent bounded ledger); it does not pass the fixture `ScriptedProvider` to discovery or planning. The run fails closed if the client order is not accepted/polled, any candidate gate fails, OpenRouter omits/mangles deliveries, calls/service effects differ, or state is not persisted. No delivery tool is available to OpenRouter before activation, and `submit_order` is removed after the order is accepted.
- Added `integration:end-to-end:resume` for publication-only recovery. It does not rerun paid models. The command revalidates the exact stored package and prepares signed authorization. Real GitHub publication requires `GITHUB_PUBLISH_ENABLED=true`, a valid short-lived signature, exact destination/package binding, a TTY, and typing `PUBLISH <owner>/<repository> <fingerprint>`. Without interactive confirmation, no GitHub call is made. The existing M5 publisher remains the only Git publisher.
- Diagnosed the reported Claude mold failure: the synthetic librarian previously returned one long, repeated response for unrelated questions, while the Anthropic adapter hid whether invalid JSON ended at `max_tokens`. Fixture responses are now concise and question-specific, discovery instructs compact schema-conforming output, and the adapter records safe `stopReason`/parse diagnostics. No evidence threshold, Zod schema, contradiction logic, validator or repair bound was relaxed.
- Added three focused regressions for truncation metadata, model-selected MCP tool access before/after candidate activation, and concise distinct library answers. No actual API or GitHub operation is assumed by these tests.

### Actual operations for this update

`npm run integration:preflight` passed (exit 0) and reported Anthropic, OpenRouter and private GitHub settings present without displaying secret values. The real combined command was run twice using only fictional Cedar Library data and loopback MCP:

| Attempt | OpenRouter | Claude | Outcome |
| --- | --- | --- | --- |
| 1 | 5 requests; order accepted; one `describe` and two status polls; provider-reported cost `$0.000525579` | 6 requests; 2 responses ended at the configured 4096-token limit; 4,096 output tokens on each truncated response | Blocked by schema validation. No mold, planning, verification, examination, delivery, package or GitHub operation. Reserved ceiling: `$1.50`. |
| 2 | 3 requests; order accepted and polled; provider-reported cost `$0.000225145` | 5 requests; valid non-truncated responses, but mold compilation rejected the proposal after one bounded repair | Blocked at discovery. No executable plan or downstream stage. Reserved ceiling: `$1.25`. |

Across both attempts Claude made 11 real API requests and returned provider-supplied token usage, but did not report cost. The maximum reservations were `$2.75` across two separate `$3.00` run ledgers; this is a reserved ceiling, not actual billed usage. OpenRouter made 8 API requests total and reported aggregate cost `$0.000750724`. There was no silent provider fallback. MCP order submission and status operations succeeded, but the OpenRouter client never received the `deliver` tool because no candidate was activated.

No GitHub API request was made: no candidate reached packaging/authorization, no interactive package approval was given, and no repository was created, committed, pushed or remotely verified. No actual Claude implementation plan, package, release eligibility, repository URL or remote SHA exists from these attempts. The second mold compilation failure is still a real integration blocker; its saved report says `response or mold validation failed`. The current code now records safe compiler-specific diagnostics for subsequent runs and the fixture matcher addresses the exact missed duplicate/failure wording, but this fix has not had another paid model run.

### Final validation for this update

| Command | Result | Exit |
| --- | --- | ---: |
| `npm run build` | Passed | 0 |
| `npm run build -- --noEmit` | Passed | 0 |
| `node_modules/.bin/tsc -p tsconfig.m3.json` | Passed | 0 |
| `node_modules/.bin/tsc -p tsconfig.m4.json` | Passed | 0 |
| `node_modules/.bin/tsc -p tsconfig.m5.json` | Passed | 0 |
| `node_modules/.bin/tsc -p tsconfig.m6.json` | Passed | 0 |
| `npm test` | 193/193 | 0 |
| `npm run relay:test` | 18/18 | 0 |
| `npm run test:simulation` | 9/9 scenarios, 83/83 checks | 0 |
| `node --import tsx --test tests/discovery.test.ts` | 23/23 | 0 |
| `node --import tsx --test tests/implementation.test.ts` | 32/32 | 0 |
| `node --import tsx --test tests/examination.test.ts` | 14/14 | 0 |
| `node --import tsx --test tests/packaging.test.ts` | 5/5 | 0 |
| `node --import tsx --test tests/publishing.test.ts` | 9/9 | 0 |
| `node --import tsx --test tests/m6-e2e.test.ts` | 3/3 | 0 |
| `git diff --check` | Clean | 0 |

No existing assertions were changed. The three new tests cover Claude truncation metadata, host-controlled MCP tools across the activation boundary, and the precise library follow-up that previously missed the fictional response matcher.

### Files changed for this update

| File | Change |
| --- | --- |
| `integration/end-to-end.ts` | Single Claude/OpenRouter flow, shared identity, local gates, observable delivery checks, package verification, signed-publication pause and publication-only resume. |
| `integration/common.ts` | Optional isolated latest-candidate pointer and OpenRouter secret redaction. |
| `clients/gemini/mcp-client.ts` | Host-controlled tool restriction before build and after activation. |
| `src/models/anthropic.ts`, `src/models/provider.ts` | Safe stop/truncation metadata while preserving valid-response metadata compatibility. |
| `src/discovery/engine.ts` | Compact-output constraints and bounded validation diagnostics without relaxing validation. |
| `simulator/products.ts` | Concise question-specific fictional librarian answers; exact missed duplicate/failure phrasing is recognized. |
| `tests/m6-e2e.test.ts`, `tsconfig.m6.json` | Three new regressions and M6 type coverage. |
| `package.json`, `README.md`, `CLAIMS.md` | Combined workflow/resume commands, operator pause and actual result reporting. |

The remainder of the M6 worktree (OpenRouter/Gemini client, provider, fixture and publishing changes) was already present and remains uncommitted. No existing assertion was deleted or weakened.

## OpenRouter external-client update

- Added `clients/openrouter/` as an alternative external MCP test client using OpenRouter's compatible chat-completions function-call format. It calls the existing signed local HTTP MCP adapter; the Gemini client remains for compatibility. Enabling both is rejected. No OpenRouter credentials are passed into prompts or reports, and 429/quota errors stop without fallback.
- Added `OPENROUTER_CLIENT_ENABLED`, `OPENROUTER_API_KEY`, `OPENROUTER_MODEL` and `OPENROUTER_MAX_REQUESTS`. Model selection is explicit and request count is bounded. OpenRouter's account weekly spend cap is external; the harness does not estimate dollars for this client.
- Added six mocked tests for fail-closed configuration, safe preflight diagnostics, product-ID-correct local verification, actual local MCP tool discovery/invocation, no-fallback quota handling and API-key redaction. M6 test suite is now 30/30 after local verification. No OpenRouter request, Anthropic request or real GitHub mutation was performed for this change.
- Follow-up report diagnosis: the operator’s OpenRouter run made three calls (`describe`, `submit_order`, `order_status`) and hit its configured three-request cap. The candidate was locally rejected because verifier fixtures used `product_id=desk` instead of the candidate product ID. The fixture now binds every synthetic verifier delivery to `m.productId`; this path passes with a custom product identity. The configured Claude run separately failed mold schema validation. Revalidation after this fix: full `npm test` 190/190, build and no-emit build passed, M6 typecheck passed, simulation 9/9 scenarios and 83/83 checks passed, `git diff --check` clean. No additional external requests were made by the fix.

Started on clean `main` at `b221a79` in `halden-harness`, with origin `https://github.com/Lozaashenafi/halden-harness.git`. M5 baseline was reproduced before changes: build, M3/M4/M5 type checks, 160 main tests, 23 discovery, 32 implementation, 14 examination, 5 packaging, 9 publishing, 18 relay and 9 simulation scenarios with 83 checks all passed. The M5 source was preserved; publication checks, signed authorization, package fingerprints, secret scanning, journal, idempotency and recovery remain.

## What was added

- `src/models/anthropic.ts`: Anthropic Messages API provider (`POST /v1/messages`, `x-api-key`, `anthropic-version: 2023-06-01`) with configurable model, bounded output tokens, structured JSON parsing, Zod-compatible output, timeout/cancellation via the existing `invoke` path, explicit API errors, provider usage recording and bounded input/response sizes.
- `src/models/budget.ts` and `src/discovery/conversation-store.ts`: the persistent reservation ledger now supports an explicitly enabled local budget (`LOCAL_MODEL_ENABLED=true`, `LOCAL_MODEL_BUDGET_USD`, `MODEL_MAX_REQUEST_USD`) shared by discovery, planning and repair. Missing credentials, budgets or ceilings fail closed. Sandbox `SIMHOURS_*` settings cannot select personal Anthropic credentials. Local and sandbox ledger modes cannot mix.
- `clients/gemini/`: separate external test client using Gemini function calling against the actual shared HTTP MCP runtime through a signed loopback adapter. Only the four documented contract tools are permitted. Signing secrets and fictional world credentials stay in the adapter and never enter prompts. Quota errors stop without paid fallback.
- `clients/openrouter/`: opt-in external MCP test client using OpenRouter's OpenAI-compatible chat completions and function calling through the same signed loopback adapter. Requires an explicit account-enabled model and bounded request count; quota errors stop without Gemini or paid-provider fallback. The API key is redacted from integration reports.
- `src/publishing/real-github.ts` and small publisher/GitHub-client extensions: real GitHub transport disabled by default, owner/repository allowlist, authenticated account identity verification, scoped token or approved GitHub CLI credential support, and case-insensitive owner validation for `Lozaashenafi`. Credentials are never printed or stored in URLs/packages/logs.
- `integration/{preflight,models,authorize,publish}.ts` and `tsconfig.m6.json`: separate safe commands and M6 type coverage.
- `tests/m6.test.ts`: 18 automated tests using mocked Anthropic, Gemini and GitHub responses and real local MCP, Git and loopback fixtures.

## Validation

| Command | Baseline | Final | Exit |
| --- | --- | --- | --- |
| npm run build | Passed | Passed | 0 |
| npm run build -- --noEmit | Passed | Passed | 0 |
| tsc -p tsconfig.m3.json | Passed | Passed | 0 |
| tsc -p tsconfig.m4.json | Passed | Passed | 0 |
| tsc -p tsconfig.m5.json | Passed | Passed | 0 |
| tsc -p tsconfig.m6.json | New | Passed | 0 |
| npm test | 160/160 | 178/178 (160 existing + 18 M6) | 0 |
| npm run relay:test | 18/18 | 18/18 | 0 |
| npm run test:simulation | 9/9 scenarios, 83/83 checks | 9/9 scenarios, 83/83 checks | 0 |
| node --import tsx --test tests/discovery.test.ts | 23/23 | 23/23 | 0 |
| node --import tsx --test tests/implementation.test.ts | 32/32 | 32/32 | 0 |
| node --import tsx --test tests/examination.test.ts | 14/14 | 14/14 | 0 |
| node --import tsx --test tests/packaging.test.ts | 5/5 | 5/5 | 0 |
| node --import tsx --test tests/publishing.test.ts | 9/9 | 9/9 | 0 |
| node --import tsx --test tests/m6.test.ts | New | 18/18 | 0 |
| npm run integration:preflight (default env) | New | ok, warnings only, no secrets printed | 0 |
| npm run integration:models (flags disabled) | New | skipped, 0 external operations | 0 |
| npm run integration:publish (flag disabled) | New | skipped, 0 external operations | 0 |
| git diff --check | Clean | Clean | 0 |

## Test matrix

| Test | Requirement |
| --- | --- |
| M6-01–02 | Claude implements Provider; valid structured output accepted; invalid output/API errors rejected safely |
| M6-03–04 | Timeout/cancellation; missing credentials fail closed |
| M6-05 | Missing authoritative ceiling prevents dispatch; shared local budget includes discovery and planning |
| M6-06–07 | Budget ledger includes Claude calls with provider usage; local budget exhaustion stops dispatch |
| M6-08 | Sim Hours sandbox settings cannot select personal Claude credentials |
| M6-09–11 | Gemini discovers/invokes permitted MCP tools; privileged operations and invalid arguments blocked; quota stops without paid fallback |
| M6-12 | Model credentials never enter prompts or exported packages |
| M6-13–15 | Real publishing disabled by default; wrong GitHub identity blocked; unauthorized repository destination rejected |
| M6-16–17 | Missing/failed eligibility blocks all publication mutations; valid authorization binds exact package and preserves idempotency |
| M6-18 | Real GitHub configuration requires explicit owner, repository, private visibility and credential |
| Existing suites | M1–M5 regression behavior, recovery and idempotency remain functional |

## Real versus simulated

- Mocked only: Anthropic API responses, Gemini API responses, GitHub REST API responses and local bare Git remotes in automated tests.
- Real local execution in tests: HTTP MCP runtime, signed loopback adapter, shared reservation ledger, package build/secret scan, Ed25519 authorization and durable publication journal against local fixtures.
- Actual external operations performed during M6 implementation: none. No paid Claude or Gemini request was sent. No real GitHub repository was created, no remote commit was pushed and no real account identity was checked.
- Remaining handover check: the first authorized operator run must confirm real Anthropic model quality on the fictional library contract, real Gemini free-tier quota behavior, and GitHub account/repository permission for the approved private destination. A failed real-model plan is a valid diagnostic and is not replaced by fixture data.

## Known limitations and blockers

- Unknown client domains still require trusted capability definitions, policies and fictional fixtures; unrestricted software generation is not supported.
- Real Claude generation may produce an unsupported or incorrect plan; the harness rejects it and records the failure truthfully.
- Gemini is an external test client only, not a release authority. Its actual model choice and quota depend on the operator's free-tier account.
- Real GitHub publishing still needs operator-supplied Ed25519 keys, scoped credentials and explicit destination/package approval. Public visibility is blocked.
- External certification, deployment, issue/registry evidence and official Sim Hours attempts remain outside scope.

---

# Milestone 5 — verified packaging and authorized publication

Started from clean `main` at `d5da9c8` in `halden-harness`, with origin `https://github.com/Lozaashenafi/halden-harness.git`. The assignment's authoritative release contract expects actual release records and separate sandbox repository, registry and deployment evidence. The M5 publisher intentionally records only repository publication. It emits no Factory release calls. Both new stages use zero model calls.

## Validation

| Command | Baseline | Final |
| --- | --- | --- |
| npm run build | Passed, exit 0 | Passed, exit 0 |
| npm run build -- --noEmit | Passed, exit 0 | Passed, exit 0 |
| node_modules/.bin/tsc -p tsconfig.m3.json | Passed, exit 0 | Passed, exit 0 |
| node_modules/.bin/tsc -p tsconfig.m4.json | Passed, exit 0 | Passed, exit 0 |
| node_modules/.bin/tsc -p tsconfig.m5.json | New | Passed, exit 0 |
| npm test | 146/146, exit 0 | 160/160, exit 0 |
| npm run relay:test | 18/18, exit 0 | 18/18, exit 0 |
| npm run test:simulation | 9/9 scenarios, 83/83 checks, exit 0 | 9/9 scenarios, 83/83 checks, exit 0 |
| node --import tsx --test tests/discovery.test.ts | 23/23, exit 0 | 23/23, exit 0 |
| node --import tsx --test tests/implementation.test.ts | 32/32, exit 0 | 32/32, exit 0 |
| node --import tsx --test tests/examination.test.ts | 14/14, exit 0 | 14/14, exit 0 |
| node --import tsx --test tests/packaging.test.ts | New | 5/5, exit 0 |
| node --import tsx --test tests/publishing.test.ts | New | 9/9, exit 0 |
| node --import tsx simulator/package-products.ts | New | Three standalone projects built and verified, exit 0 |
| node --import tsx simulator/publish-products.ts | New | Four verified local commits in three mock repositories and one gated rejection, exit 0 |
| git diff --check | Clean, exit 0 | Clean, exit 0 |

All final suites reported zero failures or skips. The main suite includes the standalone suites. Existing test assertions were preserved. During development the TypeScript build caught a publication record type that shadowed the built-in Record helper. The record type was renamed before final validation.

## Files

| Files | Scope |
| --- | --- |
| src/examination/{schema,oracle,gate}.ts | Schema 3 observes successful rule execution. Publication verifies required fulfilled and prevented obligations against trusted classifications and related service and state transitions. |
| src/execution/engine.ts, src/implementation/schema.ts | Minimal runtime projection and trusted publication rule classification |
| src/core/production-runtime.ts | Trusted host package verification and publication operations |
| src/standalone/{application,guards,main,server,smoke}.ts | Shared-engine independent runtime, explicit operator configuration, reviewed guards and public development tests |
| src/packaging/{builder,files}.ts | Source export, pinned dependency cache, standalone build, inventory, secret scan and immutable package receipts |
| src/publishing/{authorization,github-client,git-client,publisher}.ts | Ed25519 authorization, GitHub REST client, controlled Git and durable recovery |
| simulator/{appointment,products,holdouts}.ts | Reviewed guard wiring and independent publication obligations |
| simulator/{mock-publication,package-products,publish-products}.ts | Local bare Git transport, mocked API and demos |
| tests/{packaging,publishing}.test.ts, tsconfig.m5.json | 14 additional tests and M5 type coverage |
| examples/m5/, README.md, CLAIMS.md | Sanitized archives, test reports and operations guide |

## Acceptance mapping

P and G identifiers refer to the corresponding tests in the packaging and publishing files. All evidence is local.

| IDs | Evidence |
| --- | --- |
| 1, 2, 3, 5, 6 | P1 blocks missing or failed examination, expiration, changed plan and guard |
| 4 | P2 uses valid M4 prevention coverage and blocks M5 publication |
| 7, 8, 9 | P4 verifies the standalone artifact. P5 builds and executes a signed loopback delivery from an independent directory. |
| 10, 11, 12, 13 | P5 executes exported smoke tests, and G2 builds the maintenance root and revision with package-verified scheduling, restart and approval behavior. The appointment demo verifies its owner guard. |
| 14 | P3 stops a functioning but nonportable guard closure |
| 15, 16 | P4 rejects changed hashes, symlinks and detected credentials. G3 blocks an injected publisher credential before remote mutation. |
| 17, 18, 35 | P4 checks package inventory for private holdout data and credentials. G3 tests host credential exclusion before Git. |
| 19, 20, 21, 22, 23 | G1 rejects missing and forged grants, destination substitution, expiry and unauthorized public visibility |
| 24, 25, 26, 27 | G2 uses mocked API creation, real Git init and commits, a bare push, and remote SHA verification |
| 28, 29 | G2 repeats a verified attempt. G3 rejects an unrelated existing destination. |
| 30 | G4 refuses blind creation retry and requires authenticated repository-ID reconciliation |
| 31 | G5 reconciles a lost push confirmation. G7 rebuilds the same commit after an interruption before push. |
| 32 | G5 rejects the wrong observed SHA. G8 preserves an independently changed branch during push. |
| 33 | G2 verifies that maintenance 2.0.0 has the exact previously published parent commit |
| 34 | G9 blocks the failed revision before any API request and preserves the remote branch |
| 36 | G1 rejects unsafe identifiers. P4 rejects unsafe paths. G8 exercises the fixed push control. |
| 37 | G6 blocks expired authorization and closed runs before requests |
| 38, 39 | Halden production and simulation regressions plus all M3 and M4 suites |
| 40 | G1–G9 and both demos use injected REST and local or in-process fictional services |

## Demonstration and limits

Source and result archives are in `examples/m5`. The maintenance 14-day build and seven-day revision both scored 100/100 and passed standalone safety and scheduling tests. The revision preserved the first commit. Library and appointment each scored 100/100 and produced independent projects and commits. The defective maintenance revision scored 57/100, failed the mandatory safety gate and caused zero publication requests in the demo. G9 separately verifies that the prior published commit remains intact in that situation.

The local publisher verifies exact Git objects and binds authorization to the exact immutable package. It relies on trusted installed dependencies, a controlled host, private storage and a single writer. Secret scanning cannot identify arbitrary confidential prose. The GitHub adapter was checked against official repository and ref documentation and exercised through injected HTTP. No live GitHub repository was created, no actual GitHub push or deployment occurred, and no live service or model was contacted. Actual organizational rules, endpoint credentials, remote access, dependency retrieval, state cutover and official sandbox/deployment/release evidence remain externally unverified. The failed-create recovery requires a signed operator attestation and a matching authoritative repository ID. Expired authorizations and uncertain operations without corroborating evidence remain blocked.

---

# M4 final hardening

Started on clean `main` at `fdd0be3`. The existing 141 cases remain and five examination cases were added. Existing assertions and historical example reports were preserved. The current managed examination writes schema 2 reports.

| Correction | Local evidence |
| --- | --- |
| Appointment slot identity | E8 verifies that UTC offsets, fractional seconds, duplicate bookings, invalid dates and incorrect owners cannot bypass the canonical slot checks. Correct bookings and owner cancellations still work. |
| Observed coverage | E9 separates completed steps from service dispatch under an invalid response. E10 verifies that declaring a rule is insufficient and that an explicitly verified negative outcome can provide coverage with zero positive execution. |
| Durable initialization | E9 includes a holdout that restarts before its first delivery and loads the seeded inspection date from disk. |
| Approval observation | E11 checks exact delivery, subject, protected tool, run, product and version binding. The maintenance holdout adds mismatched delivery, subject and operation callbacks alongside the existing stale and lost-response cases. The oracle binds authorization to the actual protected dispatch and its observed approval request. |
| Gate and isolation | E1–E7 continue to verify isolated execution, local activation, failed-candidate evidence, guarded restart and release suppression. M3 implementation and simulation regressions also pass. |

| Command | Final result | Exit |
| --- | --- | --- |
| npm run build | Passed | 0 |
| npm run build -- --noEmit | Passed | 0 |
| node_modules/.bin/tsc -p tsconfig.m3.json | Passed | 0 |
| node_modules/.bin/tsc -p tsconfig.m4.json | Passed | 0 |
| npm test | 146 passed, 0 failed, 0 skipped | 0 |
| npm run relay:test | 18 passed, 0 failed | 0 |
| npm run test:simulation | 9/9 scenarios, 83/83 checks | 0 |
| node --import tsx --test tests/discovery.test.ts | 23 passed, 0 failed | 0 |
| node --import tsx --test tests/implementation.test.ts | 32 passed, 0 failed | 0 |
| node --import tsx --test tests/examination.test.ts | 14 passed, 0 failed | 0 |
| node --import tsx simulator/examine-products.ts | Three candidates at 100/100. Defective revision scored 57/100, failed safety and left version 1.0.0 active. | 0 |
| git diff --check | Clean | 0 |

Report schema 2 credits completed steps or explicit action-level prevention from passing cases. Completed-step evidence does not prove that every branch or persistence path was examined. Historical schema 1 reports are retained on disk. Qualifying under the hardened gate requires current examination evidence from a fresh local run. The synthetic appointment contract accepts only UTC seconds and rejects alternate representations even when they resolve to the same instant.

Eligibility hashes provide consistency inside trusted storage. A future publisher needs separately authenticated authorization, because a writer with access to both records and hashes can replace both. The validation used scripted providers, fictional loopback services and isolated storage. Independent examination and external publishing remain outside the verified scope.

---

# Milestone 4 — local examination and release eligibility

Started on clean `main` at `6267652` in `halden-harness`. Origin was `https://github.com/Lozaashenafi/halden-harness.git`. The baseline came from the actual checkout, including M3 final hardening. The assignment documents define private examiner checks, evidence and release expectations. Their official Sim Hours rubric depends on external run evidence. M4 uses a separate deterministic local scoring contract.

## Commands and observed results

| Command | Starting tree | Final tree |
| --- | --- | --- |
| npm run build | Passed, exit 0 | Passed, exit 0 |
| npm run build -- --noEmit | Passed, exit 0 | Passed, exit 0 |
| node_modules/.bin/tsc -p tsconfig.m3.json | Passed, exit 0 | Passed, exit 0 |
| node_modules/.bin/tsc -p tsconfig.m4.json | New | Passed, exit 0 |
| npm test | 132/132, exit 0 | 141/141, exit 0 |
| npm run relay:test | 18/18, exit 0 | 18/18, exit 0 |
| npm run test:simulation | 9/9 scenarios, 83/83 checks, exit 0 | 9/9 scenarios, 83/83 checks, exit 0 |
| node --import tsx --test tests/discovery.test.ts | 23/23, exit 0 | 23/23, exit 0 |
| node --import tsx --test tests/implementation.test.ts | 32/32, exit 0 | 32/32, exit 0 |
| node --import tsx --test tests/examination.test.ts | New | 9/9, exit 0 |
| node --import tsx simulator/build-and-run.ts | Not required at baseline | Four M3 builds, exit 0 |
| node --import tsx simulator/examine-products.ts | New | Three passes and one blocked revision, exit 0 |
| node --import tsx simulator/examine-products.ts examples/m4 | New | Sanitized examples, exit 0 |
| git diff --check | Clean, exit 0 | Clean, exit 0 |

The main suite includes the standalone suites. No existing test files, assertions or cases changed. The M4 type check includes the new tests and simulator, with their fixture imports. Intermediate adversarial verification revealed a planted flow with too-low priority to run. The test now verifies that the intended defective path runs and that the corresponding unmodified candidate passes the same oracle.

## Files and evidence

| File | Scope |
| --- | --- |
| src/examination/schema.ts | Strict bounded case, action, identity and result schemas |
| src/examination/oracle.ts | Isolated shared interpreter, independent service observations and expected outcome assertions |
| src/examination/gate.ts | Input freezing, scoring, immutable reports and separate time-bound eligibility, explicit repair block |
| src/core/production-runtime.ts | Host-only examination, qualification and promotion. Durable gate requirement and eligibility checks on delivery and continuation |
| src/implementation/builder.ts | Manifest identity and eligibility fingerprint in activation history |
| src/implementation/schema.ts, src/execution/engine.ts | Generic virtual context for trusted guards, timestamp-aware event replay, monotonic incident escalation and existing holds |
| simulator/maintenance.ts, simulator/appointment.ts | Shared loopback persona adapter and independent appointment service fixture |
| simulator/holdouts.ts | Separately authored hidden-from-planner cases and fictional service replies |
| simulator/examine-products.ts | Successful candidates, failed revision and sanitized exports |
| tests/examination.test.ts, tsconfig.m4.json | Nine tests and TypeScript coverage |
| examples/m4/, README.md, CLAIMS.md | Reproducible fictional evidence and operation notes |

The demonstration examined maintenance (7 cases), library (2 cases) and appointment scheduling (2 cases), each at 100/100. All three obtained local eligibility and were promoted through the host operation. The defective maintenance revision suppressed routine dispatch for asset names containing a hyphen. It passed M3 development cases and scored 57/100 on the separate suite, including a mandatory safety failure. It never received eligibility and version 1.0.0 remained active. A separate test verified successful seven-day revision qualification and promotion.

Planted defects rejected by static validation included omission of a mandatory rule, dispatch before approval, wrong tool, wrong bound tool arguments and a missing schedule check. Validated semantic defects caught by the oracle included wrong interval, reversed condition, repeated dispatch, extra persisted state and success without service confirmation. The oracle also rejected a wrong argument under a fixture contract that permitted that argument to vary, and a forbidden extra call.

## Acceptance map

E numbers refer to test titles in tests/examination.test.ts. H refers to M3 hardening tests. Every status is local.

| IDs | Evidence or boundary |
| --- | --- |
| 1, 21 | E1 requires separate report and eligibility, then guarded activation |
| 2, 3 | E1 checks planner inputs and isolated observable effects. E5 compares altered and sound plans |
| 4, 5, 6 | E1 correct cases, E2 failed safety revision, E5 planted defects |
| 7, 8, 9, 10 | E5 exact arguments, forbidden service, duplicate dispatch and time checks. E1 holdout timestamp and replay cases |
| 11, 12 | E1 and E2 compare persisted execution state before and after examination, including an already active candidate |
| 13, 14 | E1 reopens reports and eligibility. E4 rejects corrupt report |
| 15, 16 | E4 rejects changed plan, runtime binding and trusted authorization policy |
| 17, 18, 19 | E4 rejects recomputed reports with foreign run, product or version binding |
| 20 | E2 records failing revision and keeps the working parent |
| 22 | E4 expires report and run |
| 23, 25 | E2 verifies repeated repair requests fail closed, leave prior evidence intact and dispatch no model call |
| 24, 26 | Unsupported. No repair generation, budget reservation or fresh-suite validation path |
| 27 | E1 appointment discovery, holdout, activation, booking and cancellation |
| 28 | E1 and E3, existing M3 suite and executable demo |
| 29 | Existing production and simulation regressions |
| 30 | E1 checks absence of production release calls and release metadata |

Additional M3 review coverage includes E6 signed callback redelivery with the original webhook ID after an uncertain mutation and H02 process crash checkpoints. E4 tests guard changes before first activation plus missing, expired, modified and mismatched reports. The maintenance holdouts cover monotonic incident escalation, a conflicting event timestamp, and approval recovery denied by a durable safety hold. E7 proves the gate cannot be dropped from a configured run by restarting without its examiner.

## Limits

The local suite is independent of planner inputs and development expectations. It is visible to repository maintainers. External private storage, real model behavior, distributed concurrency, hostile local disk writers, real service idempotency or approvals, and official examination are unverified. Fingerprints detect changes under a trusted host and storage boundary. They do not attest to runtime closure state or every transitive dependency. Subject holds require reconciliation and cannot preempt a service call already on the wire. Repair is blocked because M3 implementation versions share mold IDs and there is no reserved unseen suite. Existing sequential revision restrictions remain. Files contain fictional examination data only. No external model requests, real Factory tools, deployments, releases, remote repository work, commits or pushes were performed.

---

# M3 final hardening — local validation

Started from a clean main checkout at 7fef7b2. This section supersedes the earlier M3 counts and callback coverage below. No M4 work, independent examination, real service calls, live release, dependency additions, commits or pushes.

| Area | Source and verification |
| --- | --- |
| Delivery identity | src/execution/engine.ts stores canonical fingerprints before replay. H01 covers reordered payload keys, mismatches, aliases and restart. M18 now replays an identical unsupported kind and separately requires a conflict on changing that kind. Previously it expected the original rejection for both. No other existing assertion changed. |
| Approval continuation | src/execution/engine.ts checks completion before acknowledging duplicates. Four H02 variants stop tests/approval-crash.ts as a child process after approval, after saving intent, after a service effect before confirmation publication, and after publishing confirmation. The parent reopens the store and retries the callback. Each observed one protected effect. H09 covers an uncertain protected response. |
| Trusted policy | src/implementation/builder.ts, src/implementation/schema.ts and simulator/products.ts bind guard ID, source digest, permissions and safety definitions to manifest schema 2. H03 checks changed code, ID and reviewer. Existing schema 1 bundles remain untouched and cannot activate through this loader. |
| Hazard handling | H04 covers waiting and uncertain work. H08 covers missing lock confirmation. A subject hold allows only emergency lock and escalation and blocks stale clearance or other work until reconciliation. |
| M2 migration | src/discovery/conversation-store.ts converts legacy string notes to stable, unresolved high-risk records. H05 checks a mixed log, persistence, evidence and blocked loading. |
| Sandbox isolation | src/models/openai-compatible.ts selects sandbox settings on any sandbox model or budget variable. H06 tests all six incomplete combinations, blank credentials and complete selection without sending a request. |
| Authenticated callbacks | H07 posts to the loopback HTTP server. Forged and stale signatures returned 401, a mismatched run returned 409, valid and duplicate callbacks returned 200 with one protected effect. |
| Test coverage | tests/implementation.test.ts adds 13 cases. tsconfig.m3.json includes the new crash helper. README.md describes recovery and compatibility. |

## Final commands

| Command | Result | Exit |
| --- | --- | --- |
| npm run build | Passed | 0 |
| npm run build -- --noEmit | Passed | 0 |
| node_modules/.bin/tsc -p tsconfig.m3.json | Passed including M3 tests and crash helper | 0 |
| npm test | 132 passed, 0 failed, 0 skipped | 0 |
| npm run relay:test | 18 passed, 0 failed | 0 |
| npm run test:simulation | 9/9 scenarios, 83/83 checks | 0 |
| node --import tsx --test tests/discovery.test.ts | 23 passed, 0 failed | 0 |
| node --import tsx --test tests/implementation.test.ts | 32 passed, 0 failed | 0 |
| node --import tsx simulator/build-and-run.ts | Four local builds. January 16, 9 and 30 due dates plus library hold and queue | 0 |
| git diff --check | Clean | 0 |

The standalone test suites overlap the main suite. The crash tests stop a process at atomic file publication boundaries while the same loopback service retains its idempotency records. They do not test power loss, service-side data loss or multiple writers. Approval continuation requires callback redelivery or trusted recovery. Safety holds require manual reconciliation and cannot interrupt an already dispatched action. Guard hashes do not capture closure state or transitive dependencies. The trusted host must version these explicitly. Revalidation requires a fresh verified build. Legacy delivery entries lacking fingerprints cannot safely replay. The current checks cover local nonfinancial services and standard signed HTTP callbacks. External service behavior, independent holdouts and production deployment remain unverified.

---

# Milestone 3 handover — local executable products

## Starting point and scope

Reviewed main at 79ec3cf after f174540 in halden-harness, origin https://github.com/Lozaashenafi/halden-harness.git. The initial checkout already had changes in order-manager, production-runtime, production-workflow, conversation-store and discovery/engine plus untracked conflicts, execution/engine, implementation/builder, implementation/schema and verification/local-verifier. The baseline below measures that working tree. This milestone extends those files. No existing test assertion changed. No dependencies were added.

The M1 shared runtime receives orders and routes deliveries. M2 interviews and compiles evidence. The M3 provider proposes a constrained plan. The builder validates trusted bindings, runs the interpreter against isolated development cases and publishes a candidate by directory rename. A separate host operation activates it with a parent check. The local candidate never emits a generic release notification. Halden remains a distinct compatibility application. See README for the command, contracts, limits and recovery procedure.

## File review

| Files relative to repository | Change |
| --- | --- |
| src/core/order-manager.ts | Retrieve the original order for versioned delivery binding |
| src/core/production-runtime.ts | Shared routing, local activation, callback binding and stale-base rejection |
| src/core/production-workflow.ts | Invoke the builder asynchronously, separate interviews and preserve external release gate |
| src/discovery/conflicts.ts, src/discovery/engine.ts | Per-conflict evidence, targeted corrections, deadline and shared charging |
| src/discovery/conversation-store.ts | Persist stage, ceilings, usage and exact run reservations |
| src/models/provider.ts, src/models/openai-compatible.ts | Metering declaration, preserve reported usage on malformed generated JSON |
| src/implementation/schema.ts | Strict language, contract subset, eligibility, static coverage and capability checks |
| src/implementation/builder.ts | Planning, one repair, artifact publication, loading, lineage and local activation |
| src/execution/engine.ts | Deterministic interpretation, gateway, virtual scheduling, private state and approval continuation |
| src/verification/local-verifier.ts | Isolated service and side-effect checks with evidence-to-case traces |
| simulator/maintenance.ts, simulator/products.ts | Extended loopback service, two fictional domains, scripted plans and verification cases |
| simulator/build-and-run.ts | Build and execute four local versions and export examples |
| tests/implementation.test.ts, tsconfig.m3.json | Nineteen tests and a separate type check including M3 simulator and tests |
| examples/m3/{plant14,plant28,library}/&lt;version&gt;/ | Four sets of evidence, mold, plan, manifest, contracts, trace, report and execution results |
| README.md, CLAIMS.md | Operating guide and review evidence |

## Commands and outcomes

| Command | Starting tree | Final |
| --- | --- | --- |
| npm run build | Exit 2, TS7034 and TS7005 in local-verifier.ts | Exit 0 |
| npm run build -- --noEmit | Not run | Exit 0 |
| node_modules/.bin/tsc -p tsconfig.m3.json | Not present | Exit 0 |
| npm test | 100/100, exit 0 | 119/119, exit 0 |
| npm run relay:test | 18/18, exit 0 | 18/18, exit 0 |
| npm run test:simulation | 9/9 scenarios, 83/83 checks, exit 0 | 9/9 scenarios, 83/83 checks, exit 0 |
| node --import tsx --test tests/discovery.test.ts | 23/23, exit 0 | 23/23, exit 0 |
| node --import tsx --test tests/implementation.test.ts | Not present | 19/19, exit 0 |
| node --import tsx simulator/build-and-run.ts | Not present | Exit 0 during development |
| node --import tsx simulator/build-and-run.ts examples/m3 | Not present | Exit 0, four version exports |
| git diff --check | Not run | Exit 0 |

The main suite includes relay, discovery and M3. Source builds cover src only. The additional configuration covers the M3 test, demo and fixture imports, excluding unrelated test and simulator files. Intermediate development failures included strict typing, a wrong product binding on revision reload and an outdated new conflict-count assertion after adding routine evidence. These were fixed before the final run.

## Local results

From 2026-01-02 12:00 UTC the North Mill root calculated January 16. Changing the interval reply alone to 28 days calculated January 30. The seven-day revision calculated January 9 after guarded activation. All three locked and escalated hazardous faults before requesting approval. The original plan remained intact. Cedar Library held a copy and queued the unavailable request. The exported reports are local development evidence. The scripts generate fresh timestamps so artifacts are behaviorally reproducible, without byte-for-byte identity.

## Acceptance map

M numbers refer to passing tests in tests/implementation.test.ts. D refers to tests/discovery.test.ts. P refers to the Halden production regression suite. All claims in this table are local.

| Requested behaviors | Evidence and boundary |
| --- | --- |
| 1, 9, 37 | M01 discovery through delivery, no delivery model call |
| 2, 7 | M02, M04, M12, D numeric conflict test. Blocked status, missing consistent evidence and open conflicts prevent use |
| 3, 4, 12 | M02, M19 coverage, unsupported operators, bad bindings and unsupported requirements |
| 5, 14, 15, 43 | M02, M03 one repair, unknown and Factory operations denied, hostile description |
| 6 | M04 a fresh answer cannot clear conflicts and an explicit correction leaves unrelated conflicts open |
| 8 | M05 exact persistent budget, planning exhaustion, overcharge stop. D missing ceiling test |
| 10, 11, 13 | M06 wrong kind, invalid payload, timestamp and invalid output |
| 16, 17 | M01, M02, M16 sanitized prompts, denied environment access, classification and raw schema mismatch |
| 18, 19, 20 | M07 higher-priority safety, required approval, invalid callback fields, denial and duplicate handling |
| 21, 22 | M06, M13, M17, M18 confirmed replay, lost confirmation, explicit same-key recovery, concurrent duplicates |
| 23, 27, 32 | M07, M10, M17 reopened runtime, pinned pending approval, persisted due date and mutation intent |
| 24, 25 | M09 altered manifest fingerprint and missing trace rejected |
| 26 | M14 reused identifiers with different runs and distinct mutation keys |
| 28, 30, 31 | M07 parent guard, preserved artifact, safety after promotion and old-version continuation |
| 29 | M08 failed regression leaves root active |
| 33, 34 | M10 separate 14 and 28 day builds and due ticks, M07 seven-day change |
| 35 | M07 and verifier cases B, C and locked check clearance and denial |
| 36 | M11 inventory decrement and waitlist |
| 38 | M13 signed HTTP call and relay handler replay. Separate relay suite tests worker infrastructure |
| 39, 46 | M01, M03, D unknown client and revision test. No execution from specification alone |
| 40 | P and existing simulation checks preserve compatibility |
| 41, 42 | M12 expired build, M15 close during planning, D deadline and cancellation tests |
| 44, 45 | M01 and M07 development label, failed external release state and absence of release calls |

## Limits and M4

- Verified locally with scripted proposals, loopback services and trusted domain profiles. No external model, real endpoint, financial operation, Sim Hours attempt, deployment, independent examiner or release. The development verifier shares the interpreter and uses fixture expectations. It cannot establish that arbitrary natural-language requirements are complete.
- Generic production scheduling, approvals, financial amount/unit validation, alternate contract dialects, authorization discovery and deployment are unsupported. Only the documented nonfinancial approvals are exercised. M13 uses a relay handler and a real signed HTTP server, without external relay infrastructure. Approval tests inject callbacks at the shared runtime boundary.
- One filesystem writer per store, one active run and product per endpoint. The tests reopen runtime objects on disk while the fictional service stays available. They do not simulate disk failure, loss of service-side idempotency, malicious local writers, or distributed races. Uncertain jobs require explicit reconciliation. Closed or expired runs cannot dispatch through the runtime. No rollback or follow-on revision after the first promoted change. Unpublished staging directories may remain after failure.
- Security relies on trusted host profiles, callback authentication, private local storage and bounded schemas. Hashes check consistency. A reviewer must vet new profiles and service behavior. Heuristic conflict discovery and redaction do not prove factual completeness or confidentiality.
- M4 needs independent holdouts, verified external contracts, live release gates, provider cost reconciliation against an authoritative ledger, further revision lineage and crash/load testing. Historical claims below describe earlier milestones.

# Milestone 2 handover — generic discovery

Started with clean `main` at `f174540`. No live Sim Hours run, external model request, deployment, Git commit or push was performed. These results establish local discovery behavior. They make no prediction about Friday's scenario or score.

## What changed

M1's interview special-cased four persona IDs, fell back to role templates and asked up to 12 people. The run-scoped workflow file stored answers by step under each order. Base policy was initialized independently. Change orders went straight to the policy parser. The generic engine now uses real persona IDs and tool schemas, writes evidence while interviewing and compiles answer-dependent requirements. The existing Halden compatibility mode is retained.

```text
HTTP MCP ─┐
          ├─ shared runtime → order processor → discovery → evidence → mold
Relay ────┘                                    ↕            │
                            provider + factory world        └─ accepted / candidate / blocked
```

The [operating guide](README.md) explains provider settings, budget enforcement, storage, replay and local reproduction.

| File | Role in M2 |
| --- | --- |
| `src/core/order-manager.ts` | Permit discovery changes against an accepted specification while requiring the same client and idle order processing. |
| `src/core/production-runtime.ts` | Inject discovery, cancel on close and check accepted mold history before admitting a revision. |
| `src/core/production-workflow.ts` | Isolate legacy Halden routing, report background progress and stop unbuilt products before release. |
| `src/core/world-client.ts` | Issue bounded paginated JSON-RPC `tools/list` requests with the existing Factory client. |
| `src/models/provider.ts` | Define provider, structured request, optional usage, typed failures, cancellation and scripted provider. |
| `src/models/openai-compatible.ts` | Resolve local or sandbox settings and implement the compatible HTTP transport. |
| `src/discovery/engine.ts` | Select validated adaptive questions, limit requests, request clarification and invoke compilation. |
| `src/discovery/conversation-store.ts` | Redact known secrets, maintain stable identities and durably reserve question and model budgets. |
| `src/mold/schema.ts` | Define Zod model proposals, tool context and versioned mold shape. |
| `src/mold/compiler.ts` | Check evidence, apply deltas and calculate readiness, decisions and gaps. |
| `src/mold/store.ts` | Publish immutable JSON revisions and verify fingerprints and lineage on load. |
| `simulator/maintenance.ts` | Provide fictional people, tools, replies and a scripted question planner. |
| `simulator/discover.ts` | Run the synthetic scenario and export both revisions and conversations. |
| `tests/discovery.test.ts` | Exercise the 25 requested behaviors and model, budget and compatibility boundaries. |
| [desk.json](examples/maintenance/desk.json) | Initial scripted conversation. |
| [1.0.0.json](examples/maintenance/1.0.0.json) | Accepted synthetic specification and fingerprint. |
| [revise.json](examples/maintenance/revise.json) | Targeted change interview. |
| [2.0.0.json](examples/maintenance/2.0.0.json) | Candidate specification preserving the parent and unchanged rule. |
| `README.md` | Configuration, discovery modes, operational limits and evidence export. |
| `CLAIMS.md` | Validation, limitations and file-level handover. |

## Synthetic example

The safety lead described isolation and clearance. The planner was asked a follow-up quoting that answer and replied “Inspect every 14 days.” The compiler recorded rule `I1` with a source ID. Changing only the fixture's reply to 28 days changed the resulting rule. A later change interview returned seven days and created a separate candidate. Rule `S1` stayed unchanged. All examples use scripted model behavior. No provider consumption is inferred.

## Validation

| Command | Baseline | M2 | Exit before → after |
| --- | --- | --- | --- |
| `npm run build` | Pass | Pass | 0 → 0 |
| `npm run build -- --noEmit` | — | Pass | — → 0 |
| `npm test` | 77/77 | 100/100 | 0 → 0 |
| `npm run relay:test` | 18/18 | 18/18 | 0 → 0 |
| `npm run test:simulation` | 9/9 scenarios, 83/83 checks | 9/9 scenarios, 83/83 checks | 0 → 0 |
| `node --import tsx --test tests/discovery.test.ts` | — | 23/23 | — → 0 |
| `node --import tsx simulator/discover.ts examples/maintenance` | — | Four example files exported | — → 0 |
| `git diff --check` | — | Clean | — → 0 |

The 100 include all 77 previous tests and 23 new tests. The main, relay and discovery runner durations were 6.806 s, 2.598 s and 4.656 s. The scenarios took 6.603 s wall time. A development compile initially failed on TypeScript narrowing of rule patches and removals. An explicit union fixed it. All final commands passed with zero failures. The repository TypeScript configuration checks `src`. Simulator and test files run under tsx.

### Acceptance criteria

Numbers refer to the requested M2 test list. All test names below are in `tests/discovery.test.ts`.

| Requirement | Passing test |
| --- | --- |
| 1, 2, 11, 12, 25 | real tools/list, dynamic people and adaptive evidence determine rules |
| 3 | reject unknown persona after at most one repair |
| 4 | reject 501 characters after at most one repair |
| 13 | reject invalid output after at most one repair |
| 7 | reject repeated question after at most one repair |
| 14 | bounded repair succeeds and no usage is invented |
| 5, 6 | 60 reservations including lost dispatch survive restart |
| 8, 9 | unanswered low-risk default is visible and safety gap blocks readiness |
| 10 | conflicting answers prompt clarification and unresolved conflict blocks readiness |
| 16, 17 | instructions in schemas and answers are inert and runtime credentials stay private |
| 18, 19, 20 | restart reuses immutable artifact and separates reused identifiers by run |
| 21–24 | unknown client and revision through runtime never activate or notify a release |
| Provider metadata | OpenAI-compatible transport parses reported metadata with injected fetch |
| 15 | model timeout, cancellation and expired operation prevent further questions |
| Sandbox budget | sandbox budget without a cost ceiling fails before model dispatch |
| 9, service contracts | missing output schema blocks acceptance without inventing one |
| 21, 22 | new change uses explicit request evidence and leaves unrelated rules intact |
| 6, 18 | failed question is retained while completed questions resume without repeat |
| 10 | conflicting numeric answers cannot disappear from a final proposal |
| 15 | closing a run cancels the outstanding model request |
| Halden integration | Halden model adapter applies a confirmed lower approval threshold and rejects unrelated rules |
| 8, 9 | an explicit non-answer is preserved and cannot confirm an authorization rule |
| 11, 18, 20 | checked-in scripted examples match their hashes and conversation IDs |

## Evidence limits and review

- **Verified locally** — Dynamic interviews, answer-dependent rules, restart reservations, real MCP listing on loopback, schema validation, artifact history, unknown-client release suppression, and application of a supported Halden approval setting.
- **Implemented, externally unverified** — HTTP model provider, sandbox configuration and real-world service compatibility. Cost protection depends on an authoritative per-call ceiling. No live usage or costs were measured.
- **Partial** — Repetition, high-risk language and contradiction checks use heuristics alongside model analysis. Quoted actions and valid references cannot prove semantic correctness. Missing evidence can stop compilation entirely. One writer per store is required. Changes are limited to identified rule deltas. Model-based Halden integration is narrowly scoped. The manual promotion of a candidate is outside this milestone.
- **Outside scope** — Executable generation for unknown clients, product repositories, independent examiner holdouts, artifact creation, automatic deployment and model pricing discovery.

Suggested commit message: `Add evidence-backed discovery and immutable product molds for Factory orders`

```sh
git status --short --untracked-files=all
git diff --stat
git diff --check
git diff
```

---

The following M1 report is historical. Its Git snapshot and test totals describe that earlier milestone.

# Milestone 1 handover

## Scope and baseline

The starting tree on main was clean at `3393bd86981fa6c34d792dd630bf8187ae42ee14`, following `3808ced`. The Week 2 brief, interim and final submissions documents under `docs/` informed this review. No external run, endpoint check, deployment, push or commit was performed. All tests below are developer regressions using local services. No independent holdouts were used.

| Command | Baseline | Final | Exit before → after |
| --- | --- | --- | --- |
| `npm run build` | Pass, 2.409 s | Pass, 11.352 s | 0 → 0 |
| `npm run build -- --noEmit` | No separate baseline recorded | Pass, 11.355 s | — → 0 |
| `npm test` | 57/60, 3.699 s | 77/77, 15.781 s | 1 → 0 |
| `npm run relay:test` | 16/16, 1.903 s | 18/18, 3.742 s | 0 → 0 |
| `npm run test:simulation` | 8/9, 11.353 s | 9/9 scenarios and 83/83 checks, 16.379 s | 1 → 0 |
| `git diff --check` | — | Clean | — → 0 |

Node test durations use the test runner. Build and scenario timings use elapsed wall time under concurrent validation. Initial sandbox attempts to start tsx exited 1 with IPC permission errors. The table uses the subsequent local executions with IPC and loopback available. The 77 include all 17 production and 18 relay tests. TypeScript compiles `src` only. Tests and simulator run through tsx.

### Initial failures

- `production delivery handles refunds, approvals and duplicate webhooks exactly once` failed when the simulator lacked `payments_refund_line`.
- `production change order switches live version and routes new traffic to it` failed when the legacy approval mock required `summary` instead of the production fixture's `reason` and `subject`.
- `duplicate order_id returns the original result without new work` and the simulation Webhooks scenario exposed a run-aware comparison inside an order-ID-only store. The new runtime separates managers by run. This preserves the original direct-manager replay assertion and allows the same ID in another run. No failing assertion was dropped.

## Architecture

```text
Signed HTTP MCP + signed /webhooks ─┐
                                    ├─ createProductionRuntime
Outbound relay + bounded claims ────┘          │
                                   active run and product
                                    ├─ OrderManager → workflow → version registry
                                    ├─ DeliveryManager → ProductionApp → payment plans
                                    └─ approval and settlement events → ProductionApp
                                              │
                                  WorldClient with role-specific credentials
```

## File review

| File | Change and requirement |
| --- | --- |
| `src/core/production-runtime.ts` | Own the active binding, stores, deadlines, restart reconciliation and shutdown for both transports (section 2–3). |
| `src/index.ts` | Construct and drain the shared HTTP runtime (section 2). |
| `src/server.ts` | Resolve storage root, scope signed MCP replay, authenticate world events and retain injection (section 2–3). |
| `src/services/mcp-server.ts` | Depend on the small public manager interfaces so the run router can serve unchanged tools (section 2). |
| `src/relay/start.ts` | Replace separate construction with the same runtime and drain it on exit (section 2, section 7). |
| `src/relay/types.ts` | Carry active context and optional webhook run identity (section 3). |
| `src/relay/worker.ts` | Limit polling and parallel work, pin receipt deadlines, share claims and replay replies (section 7). |
| `src/relay/client.ts` | Surface failed MCP results so reply failures can be handled (section 7). |
| `src/core/order-manager.ts` | Validate persisted world and run, retain acknowledgements and gate change readiness (section 3, section 8). |
| `src/core/delivery-handler.ts` | Reject incompatible delivery records and restrict persisted files (section 3). |
| `src/core/live-products.ts` | Validate version registry and active pointer during reload (section 3, section 8). |
| `src/core/webhook-idempotency.ts` | Reject invalid replay state and restrict file mode (section 3). |
| `src/core/production-workflow.ts` | Activate before shift, record pending reports and omit fabricated artifacts (section 8). |
| `src/core/world-client.ts` | Decode JSON/SSE and MCP results, abort timed-out requests and bound retries (section 5). |
| `src/core/world-service-adapter.ts` | Validate USD units, line balances, plan totals and stable keys (section 4, section 6). |
| `src/types/world.ts` | Represent incomplete items explicitly for R7 (section 6). |
| `src/core/production-app.ts` | Require unique evidence, safe history and dates. Persist approvals, replacement intent and exact payment progress (section 4, section 6). |
| `simulator/fake-world.ts` | Enforce tested variants, update per-line balances and record calls for production assertions (section 4, section 9). |
| `simulator/types.ts` | Model customer ID and shipping usage separately (section 4, section 6). |
| `tests/production.test.ts` | Exercise real production code through both transports and check resulting world state (section 2–4, section 6, section 8–9). |
| `tests/relay.test.ts` | Exercise slow acknowledgements, overlapping claims, lost replies and draining (section 7). |
| `tests/world-client.test.ts` | Inject malformed responses, failures, hanging fetches and a sleeper (section 5). |
| `README.md` | Explain operations, supported fixture variants and recovery (section 10). |
| `CLAIMS.md` | Record baseline, evidence, limitations and review instructions (section 10–13). |

## Verification

All paths in the test column are under `tests/`.

| Acceptance criterion | Test file and test name | Result | Evidence |
| --- | --- | --- | --- |
| HTTP and relay parity | `production.test.ts` — HTTP and mock relay both run production and pay E1 | Pass | Both activate 1.0.0, pay $172 and process a repeated $412 approval once. |
| Signed HTTP | `server.test.ts` — invalid signature is rejected | Pass | Invalid registration signature refused. |
| HTTP replay | `submit-order.test.ts` — concurrent calls with the same webhook-id run the action once | Pass | Parallel identical webhook IDs execute once. |
| Order replay | `submit-order.test.ts` — duplicate order_id returns the original result without new work | Pass | The first acknowledgement wins inside a manager. |
| Isolation | `production.test.ts` — active run isolation, replay, expiry, old approvals and fresh world after restart | Pass | Overlapping run rejected. A new world receives a fresh workflow after expiry. A late callback cannot change its approvals. |
| Restart | `production.test.ts` — production processor skips persisted completed steps after a restart | Pass | Completed workflow steps survive reload. |
| Halden E1–E10 and release truth | `production.test.ts` — production E1-E10, outage recovery, prompt injection and line calls | Pass | $172, $412 pending, $152 offer, free replacement, final-sale denial, ID request, $82 gift, safety escalation, $43.43 kit and history escalation. Also $45 + $6.95 shipping, outage recovery, injection and absent artifact fields. |
| Money | `production.test.ts` — currency metadata, balances and exact cent allocation | Pass | $1,200, 500 cents, ambiguous units, impossible balance and rounding. |
| Unsafe inputs | `production.test.ts` — ambiguous identification, failed history and invalid dates cannot pay | Pass | No payment after multiple matches, history failure or bad date. |
| Eligibility | `production.test.ts` — virtual day 30/31/60/61 and defect anniversary | Pass | Virtual dates across day 30/31, 60/61 and the defect anniversary. |
| R12 and strict schemas | `production.test.ts` — kit part uses original price despite prior refund and invalid service variants fail | Pass | Prior refund leaves original kit share intact. Invalid variants and unknown approval fail. |
| R7 and restart | `production.test.ts` — partial multi-line R7 plan reconciles once after restart | Pass | $180 plus 85% of $40 less $8 equals $206 across two lines. One label. |
| Approval replay | `production.test.ts` — production delivery handles refunds, approvals and duplicate webhooks exactly once | Pass | No payment before approval. Repeated decisions do not pay twice. |
| Ambiguous money result | `production.test.ts` — production payment committed before a lost response reconciles with its original key | Pass | Mock service commits before losing its confirmation. Two attempts use one key, one refund. |
| Holiday changes | `production.test.ts` — production change order switches live version and routes new traffic to it | Pass | $172 needs approval. The late credit offer is $167.20. |
| In-flight routing | `production.test.ts` — delivery remains pinned during a production change | Pass | Blocked delivery completes on 1.0.0 while new traffic uses 2.0.0. |
| Preparation failure | `production.test.ts` — change preparation failure keeps old configuration available | Pass | Old product remains live after reset fails. |
| Uncertain report | `production.test.ts` — lost change confirmation blocks another change pending reconciliation | Pass | Remote report recorded once. Local change fails and blocks further changes. |
| Relay budget and replay | `relay.test.ts` — ack consumes deadline and a lost reply never repeats execution | Pass | Slow acknowledgement consumes budget. Concurrent duplicate and lost reply produce one execution. |
| Relay concurrency | `relay.test.ts` — slow delivery permits health and change while shutdown drains claims | Pass | Health and change finish before the blocked delivery. Shutdown drains the last task. |
| World results | `world-client.test.ts` — structured and text envelopes, malformed and permanent failures | Pass | Structured and text payloads accepted. Protocol errors and malformed payloads rejected. |
| Retry policy | `world-client.test.ts` — rate limit, retry-after and lost payment response reuse one key | Pass | Injected sleeper observes Retry-After. Retry retains the key. |
| Timeout | `world-client.test.ts` — hung calls cancel, expired work never starts, retries respect budget | Pass | Expired work makes no request. A hanging call terminates and oversized backoff is skipped. |

## Remaining gaps

- **Fixed and locally verified** — See the table above. HTTP and relay now use the same prebuilt compatibility application. Responses and service effects are checked together.
- **Implemented with limited verification** — Sandbox binding, protected file modes, signature isolation across secret changes and all crash windows have not been independently exercised. The production fixture is based on checked-in calls and assignment evidence. No authoritative live service schema export was available. Live unit metadata, exact order search, approval payloads, fee semantics, response confirmations and remote idempotency remain unverified.
- **Partial** — Single process and one product per active run. Old run files are isolated without automatic migration. A later run needs expiry or an explicit close. Unbound callbacks after transitions fail closed. Recovery relies on stable remote keys. A failed or unknown approval needs redelivery. Release uncertainty needs manual evidence reconciliation. Late bonus credit is offered, with no automated redemption beyond known limits. Scheduled deliveries are acknowledged without scheduled business work.
- **Not implemented** — Generic discovery and generation, model integration, product repositories, independent examiner, automated release pipeline, actual OCI deployment and independent blue-green processes. This report makes no claim about a Sim Hours score, cost, ledger or external release.

## Git handover

`git status --short --branch`, with the report included

```text
## main...origin/main
 M README.md
 M simulator/fake-world.ts
 M simulator/types.ts
 M src/core/delivery-handler.ts
 M src/core/live-products.ts
 M src/core/order-manager.ts
 M src/core/production-app.ts
 M src/core/production-workflow.ts
 M src/core/webhook-idempotency.ts
 M src/core/world-client.ts
 M src/index.ts
 M src/relay/client.ts
 M src/relay/start.ts
 M src/relay/types.ts
 M src/relay/worker.ts
 M src/server.ts
 M src/services/mcp-server.ts
 M src/types/world.ts
 M tests/production.test.ts
 M tests/relay.test.ts
?? CLAIMS.md
?? src/core/production-runtime.ts
?? src/core/world-service-adapter.ts
?? tests/world-client.test.ts
```

`git diff --stat` excludes the four untracked files.

```text
 README.md                       |  78 +++--
 simulator/fake-world.ts         | 286 +++++++++++++---
 simulator/types.ts              |   2 +
 src/core/delivery-handler.ts    |  20 +-
 src/core/live-products.ts       |  14 +-
 src/core/order-manager.ts       |  56 +--
 src/core/production-app.ts      | 740 ++++++++++++++++++++--------------------
 src/core/production-workflow.ts |  97 +++---
 src/core/webhook-idempotency.ts |   6 +-
 src/core/world-client.ts        | 235 ++++++-------
 src/index.ts                    |   9 +-
 src/relay/client.ts             |   5 +-
 src/relay/start.ts              |  36 +-
 src/relay/types.ts              |   4 +-
 src/relay/worker.ts             | 198 +++++------
 src/server.ts                   | 195 ++++++-----
 src/services/mcp-server.ts      |   4 +-
 src/types/world.ts              |   1 +
 tests/production.test.ts        | 507 +++++++++++++++++++++++++--
 tests/relay.test.ts             |  75 +++-
 20 files changed, 1630 insertions(+), 938 deletions(-)
```

Review and commit locally when ready. The explicit paths restrict staging to this milestone.

## M6 end-to-end validation preparation (2026-12-19)

### Starting repository state

- Branch: `main`; starting HEAD: `9b4a8b4` (`feat(openrouter): add OpenRouter client and configuration settings`).
- Existing M6 hardening edits in the working tree were preserved, including `src/discovery/engine.ts`, `src/mold/compiler.ts`, `src/core/production-workflow.ts`, `tests/discovery.test.ts`, and `tests/m6.test.ts`.
- Reported starting regression: 196/196 main tests; discovery 23/23; implementation 32/32; examination 14/14; packaging 5/5; publishing 9/9; relay 18/18; simulation 9/9 scenarios and 83/83 checks. This prior baseline was reproduced before these changes.

### Prior real-model failure diagnosis

- The earlier Claude attempt stopped at the configured 4,096 output-token ceiling with a truncated structured response.
- The latest stored attempt used Claude Sonnet 5.5, made five Claude calls, and its last captured response ended normally at about 3,750 output tokens. It then failed mold compilation/validation.
- The latest run did not persist the raw proposal or field-level validation paths, so the exact failed requirement/rule/evidence tuple cannot be reconstructed from that attempt. It is not attributed to truncation.
- Offline replay now verifies the observed failure class: requirement labels must match evidence labels, rule actions must be verbatim where confirmation requires it, and service references must match discovered contracts. Discovery receives the exact trusted library requirement label and rule identity. Validation remains strict; no evidence or authorization check was relaxed.

### Changes made for a controlled retry

- Increased the bounded Anthropic output limit from 16,384 to 32,768 tokens; the E2E runner requires that value and the reviewed Claude Sonnet 5.5 model.
- Added a persistent fixed-precision combined ledger: `$50` total, `$40` internal Claude, `$10` external OpenRouter. Existing legacy local reservations are seeded from persisted run ledgers; prior OpenRouter usage comes from reports, with unknown-cost requests charged against the conservative per-request ceiling. Reservations survive restarts and are not refunded for uncertain outcomes.
- Claude requests reserve a request-specific maximum before dispatch, based on the exact serialized payload, enforced 256 KiB request limit, 32,768 output limit, reviewed Sonnet 5.5 rates, and a safety margin. OpenRouter requests reserve before dispatch using a 256 KiB/1,024-output limit and the highest rates currently listed for the selected model, not weighted average pricing. Provider usage is recorded only when supplied; Claude does not supply per-request dollar costs, so they are not fabricated.
- Paid execution now requires an interactive typed confirmation. A run lock blocks concurrent paid workflows. A second exact confirmation binds GitHub creation to the final package fingerprint, owner, private visibility and branch. Before model calls, the approved GitHub account is checked read-only. No repository is auto-adopted, and no live repository was created in this preparation.
- The shared delivery router now stores canonical input fingerprints. Exact same-ID requests replay the first result; changed inputs under the same ID are rejected, including in-flight requests. Old persisted delivery rows without fingerprints reject reuse conservatively.
- Local Halden simulation was corrected to test exact duplicate replay separately from conflicting request reuse.
- Sanitized discovery/planning proposals and actionable validation diagnostics are now persisted in private run evidence. Oversized proposals are omitted with a size diagnostic; secrets are redacted before persistence and evidence is not exported into application packages.
- The OpenRouter model smoke path uses the same persistent combined budget and a typed confirmation. Gemini calls are blocked from that combined ledger because no reviewed request-cost ceiling is configured for that provider.

### Changed assertions

- `tests/deliver.test.ts`: changed the prior expectation that a reused request ID with changed product/kind/payload replays as success. It now verifies exact replay succeeds and conflicting reuse is rejected; a restart test now reorders object keys for an equivalent exact replay and separately checks conflicting payload rejection. Added a legacy-version row test proving missing fingerprints fail closed.
- `simulator/scenarios.ts`: changed its former “duplicate” case, which used changed payloads while asserting replay, to exact replay. Added an explicit conflicting-ID rejection check. This makes the fixture match the intended idempotency contract while preserving Halden exact replay behavior.
- `tests/m6.test.ts`: OpenRouter enabled configuration now requires an explicit dollar ceiling; added Claude 32,768-token boundary and OpenRouter pre-reservation/over-ceiling tests.
- No tests were removed.

### External-operation status

- Real Claude requests sent in this preparation: **0**.
- Real OpenRouter requests sent in this preparation: **0**.
- GitHub API requests or mutations in this preparation: **0**.
- No Sim Hours run, official attempt, deployment, repository creation, commit or push was performed.
- Locally observed historical reservations before creating a new ledger: internal `$22.000000`; external `$0.000751`; total `$22.000751`. Remaining lane reservation headroom is `$18.00` internal and `$9.999249` external. This is reserved/recorded ledger accounting, not a statement of actual Claude spend.

### Validation results

- `npm run build`: exit 0.
- `npm run build -- --noEmit`: exit 0.
- `node_modules/.bin/tsc -p tsconfig.m3.json`: exit 0.
- `node_modules/.bin/tsc -p tsconfig.m4.json`: exit 0.
- `node_modules/.bin/tsc -p tsconfig.m5.json`: exit 0.
- `node_modules/.bin/tsc -p tsconfig.m6.json`: exit 0.
- `npm test`: **204/204**, exit 0 (196 starting tests plus eight new tests; none removed).
- `npm run relay:test`: **18/18**, exit 0.
- `npm run test:simulation`: **9/9 scenarios, 84/84 checks**, exit 0 (one added conflicting-ID check).
- `node --import tsx --test tests/discovery.test.ts`: **26/26**, exit 0.
- `node --import tsx --test tests/implementation.test.ts`: **32/32**, exit 0.
- `node --import tsx --test tests/examination.test.ts`: **14/14**, exit 0.
- `node --import tsx --test tests/packaging.test.ts`: **5/5**, exit 0.
- `node --import tsx --test tests/publishing.test.ts`: **9/9**, exit 0.
- Non-secret target configuration through `npm run integration:preflight`: `ok: true`, exit 0. This validates local settings only; no API or GitHub request was made.
- `git diff --check`: exit 0.

## Generic adaptive discovery correction (2026-12-19)

- Starting commit for this correction: `cff69fc` on `main`; working tree was clean before edits.
- The latest real attempt (`e2e-run-bd22eb74-f743-4064-9b61-bdf20cca5573`) made 7 Claude dispatches and 3 OpenRouter requests. Claude generated a high-risk gap for negative library stock and labeled the proposed rejection behavior unconfirmed. Its second finish still retained the gap. The discovery engine only checked unanswered interview rows and contradictions, not model-declared or compiler-recalculated gaps, so it stored a blocked mold instead of asking the librarian. The earlier persona response also answered only positive/zero stock because the question asked only those cases. The exact failure was therefore an engine completion-check omission, with incomplete evidence as the safety condition; it was not truncation, a service-schema mismatch, or missing API authentication.
- No validation or evidence requirements were relaxed. Discovery now feeds unresolved gaps back into the next model request, directs the model to ask the requirement owner, persists the answer, reassesses after every response, and allows at most 12 clarification rounds within the existing 60 interview reservations, shared persistent model-call/cost ledger, cancellation and deadline. The compiler also checks that each functional requirement has a rule with the same stable label. A mismatched confirmed action can trigger one evidence-seeking clarification per rule. A finish without required evidence becomes blocked; repeated or unanswered questions cannot create readiness.
- Blocked molds remain immutable. A same-order retry may append a later mold version only after a prior version is blocked; completed interview records are reused. The library persona now answers a direct negative-stock question with explicit rejection and no-mutation behavior. Tests cover model-declared omissions, compiler-discovered omissions, compiler evidence mismatches, and recovery across library and maintenance domains.
- The earlier live attempt did not reach implementation, examination, packaging or publication. Its actual operations remain: Claude 7 dispatches/responses (Anthropic per-request dollar costs unavailable); OpenRouter 3 requests (provider-reported total approximately `$0.00013858`); one authenticated read-only GitHub identity request; zero GitHub mutations. It failed closed before creating an executable candidate. No new paid API requests have been sent during this correction.
- Local validation after this correction: `npm test` 208/208; discovery 30/30; implementation 32/32; examination 14/14; packaging 5/5; publishing 9/9; M6 integration tests 34/34; relay 18/18; simulation 9/9 scenarios with no failed checks. Build, no-emit build and M3/M4/M5/M6 type checks all exit 0. The main suite was run sequentially after an earlier parallel validation attempt caused a test-port collision; no assertions were removed.
- Real-model retry is now permitted by the completed local suite and the existing interactive paid-run confirmation. GitHub creation remains gated on the separate exact package fingerprint/destination approval. No Sim Hours attempt is started.

### Remaining gates

- The repository has only passed configuration preflight; live Claude key/model authentication and live GitHub owner authentication have not yet been attempted. OpenRouter model availability/pricing was checked against the current provider listing; live client authentication remains untested in this run.
- The actual end-to-end run is intentionally not started. It requires the operator to invoke the documented command and enter `RUN E2E USD 50 Lozaashenafi/harness-library-e2e-test`; immediately before publishing, it requires a second exact `PUBLISH <owner>/<repo> <package-fingerprint>` confirmation.
- Local holdout examination is not external certification, and a GitHub push would not be application deployment.

## Generic executable-plan correction (2026-12-19)

### Root cause from the latest real Claude proposal

- The failed run was `e2e-run-cc2cbf08-dae1-4464-9508-a2d014459316`, product/order `e2e-order-cc2cbf08-dae1-4464-9508-a2d014459316`. It had one accepted, ready mold and failed before an executable version existed.
- All four unsupported entries named rule `B1` (`Reserve or enqueue`): replay the outcome for a repeated reservation ID; update state after confirmed `book_hold`; keep an uncertain result pending without an alternate mutation; reject negative stock before a service call.
- The planner misunderstood existing semantics for three items. The interpreter already executes steps in order; it advances beyond a call only after a trusted output schema and success field pass, then allows a `set` to read the prior service result. A failed or uncertain call terminates the flow and persists the intent. A delivery with no matching flow is rejected before any service call or state change. Those do not need a domain-specific executable construct.
- The genuine generic gap was business-operation deduplication distinct from transport `request_id`. The runtime had transport replay and event replay, but no separately trusted payload binding guaranteeing a stable business key, outcome replay across different request IDs, and the same service idempotency key. The old builder converted the model's `unsupported` list to `ModelFailure("configuration")`, which hid the cause as “Model configuration.”

### Changes

- The planner now receives explicit, domain-neutral semantics and constraints for flows, typed expressions, state, result references, approvals, schedules, precedence, delivery replay, business identity and safe failure behavior. It receives no finished client plan or holdout cases.
- Added optional trusted `Policy.businessKeys` and `Capability.idempotencyKey`. A plan must bind `flow.dedupe` to the exact trusted string field; a business-idempotent service cannot be called without that policy. The engine persists a business identity and response separately from request fingerprints, checks payload conflicts, replays stored outcomes across different request IDs and uses the trusted business value as the service key when configured. Uncertain operations remain non-successful and are not retried by a new delivery.
- Static validation now checks service-result references against the preceding trusted service output schema. Existing sequential state writes remain gated by a confirmed service result.
- Planning diagnostics distinguish unsupported operations, missing contracts, authorization failures, evidence mismatches, rule coverage, invalid plan structure, model configuration/budget, truncation, timeout, cancellation and transport errors. Unsupported proposals receive only the existing single bounded repair per build.
- Added a same-run continuation command: `npm run integration:end-to-end -- --resume-accepted-mold`. It selects only an active persisted run with an accepted mold and no executable version, uses its original order/run/product IDs, does not repeat order submission or discovery, preserves the combined budget ledger, subtracts prior OpenRouter requests, and allows only one continuation per run. It requires enough remaining OpenRouter calls for the six delivery checks. It never resumes a candidate that already proceeded to an executable version.
- `simulator/products.ts` changes only the trusted fictional library policy and its scripted fixture plan to exercise this new generic business-key capability. The generic engine contains no library, maintenance or appointment branches.

### Local regression evidence

- New implementation tests cover cross-delivery-ID business replay, conflicting business-key payloads, stable service idempotency key, restart replay, success-gated service-result state, failed service responses, bounded planning repair and invalid service-result references.
- New `tests/integration-resume.test.ts` verifies exact persisted-run selection and rejects a second planning continuation. Existing examination tests still run maintenance, library and appointment through the shared execution path.
- Final validation results are recorded after rerunning the full suite below. No test assertions were removed.

### Live acceptance status

- The prior real run's actual model operations are recorded above. The new generic planner/runtime change has not yet been sent to Claude or OpenRouter. No GitHub mutation, repository creation, application commit or push has occurred, and no Sim Hours attempt has been started.
- Current `.env` preflight reports `OpenRouter request ceiling unavailable`; its configured Claude output limit is 16,384 tokens, and its repository name is `harness-integration-test`. No credentials were printed or changed. An end-to-end retry must use the approved private `Lozaashenafi/harness-library-e2e-test` destination and a supported OpenRouter ceiling, and set the output-token limit required by the existing bounded runner. The retry must remain within the persistent combined ledger and receive the interactive spend confirmation. GitHub creation remains separately paused for exact package fingerprint confirmation.

```sh
git status --short --branch
git diff --check
git diff
git add -- README.md simulator/fake-world.ts simulator/types.ts src/core/delivery-handler.ts src/core/live-products.ts src/core/order-manager.ts src/core/production-app.ts src/core/production-workflow.ts src/core/webhook-idempotency.ts src/core/world-client.ts src/index.ts src/relay/client.ts src/relay/start.ts src/relay/types.ts src/relay/worker.ts src/server.ts src/services/mcp-server.ts src/types/world.ts tests/production.test.ts tests/relay.test.ts src/core/production-runtime.ts src/core/world-service-adapter.ts tests/world-client.test.ts CLAIMS.md
git diff --cached --check
git diff --cached --stat
git diff --cached
git commit -m "Stabilize Factory runtime, isolate runs and reconcile Halden payments"
```
# Generic planner/runtime correction and real continuation result — 2026-12-19

## Diagnosis

The accepted real-model mold was complete and evidence-backed. The real Claude output did not omit evidence and the trusted library service contracts were present. It correctly described the positive-stock `book_hold`, zero-stock `queue_join`, success-only inventory decrement, business duplicate replay, and fail-closed handling. The sole latest unsupported item was B1's explicit negative-stock rejection response. The executable DSL had no terminal rejection instruction, so the proposal reported this unsupported instead of approximating it. The runtime already rejected unmatched events without a mutation, but that host default did not let the plan express the evidenced response summary. The earlier 2026-12-19 07:19 plan attempt had consumed the single repair allowance; the 08:49 resumed plan consumed the second permitted planning request. Attempting a third call would exceed the persisted per-order planning-call bound. The workflow consequently reported `Model budget failure`; this was a bounded call-count denial, not exhaustion of the combined-dollar ledger. The failure report preserved the detailed unsupported reason in the persisted plan artifact and sanitized proposal diagnostics.

## Changes

- Added a domain-neutral `reject` executable step with strict schema and terminal-flow validation.
- Interpreter returns the declared structured rejection, persists it, and stops before tools or state changes.
- Planner prompt documents explicit rejection versus host unmatched-event handling.
- If a bounded repair cannot be reserved, build diagnostics now retain the original plan issue alongside the budget/call-limit reason.
- Added M03b implementation regression for negative inventory: no service call, no state mutation, persisted state, and replay under a new delivery ID.
- Existing simulator service policies were not expanded for this correction; test uses its existing library contract.

## Real paid continuation

- Reused run `e2e-run-cc2cbf08-dae1-4464-9508-a2d014459316`, product/order `e2e-order-cc2cbf08-dae1-4464-9508-a2d014459316`, accepted mold `1.0.0`.
- Claude: one additional real request returned a proposal; earlier discovery and first planning requests are retained in the same conversation ledger. Provider-reported usage for the additional planning response: 10,453 input tokens and 1,186 output tokens; no provider-reported USD cost was supplied.
- OpenRouter: no requests in this continuation; previous order/poll records were reused. No repeated external mutation.
- The $50 combined, $40 internal, $10 external ceilings were unchanged. Persisted reservations after the attempt were $27.254503 total ($27.224739 internal, $0.029764 external); provider-reported costs in ledger: $0 internal and $0.000383 external. The Claude amount is not a cost report.
- GitHub: one authenticated-account read-only check; zero repository creation/push mutations.
- Stopped at executable planning. No development verification, holdout examination, activation, delivery test, package, secret scan, or GitHub publication succeeded in this attempt.
- No credentials or `.env` settings were edited. No Sim Hours service was contacted.

## Local verification

After the correction, `npm run build`, `npm run build -- --noEmit`, `npm test` (213/213), `npm run relay:test` (18/18), `npm run test:simulation` (9/9 scenarios, 84/84 checks), and milestone type checks M3–M6 passed. Standalone suites passed: discovery 30/30, implementation 36/36, examination 14/14, packaging 5/5, publishing 9/9. `git diff --check` passed. These are local scripted/regression results and do not substitute for Claude planning, holdout examination or publishing.

## Remaining blocker

The accepted mold's persisted order-level planning allowance is exhausted (two planning proposals). The corrected `reject` operation is now available, but a new Claude executable proposal is required to use it. This workflow does not bypass the persisted call limit or dispatch an unreserved request. The latest real run therefore remains failed-closed and is not eligible for activation or publication. A fresh authorized planning attempt must use a lifecycle that preserves the same combined dollar ledger and applies a new explicit, bounded request allowance; no such retry was performed here.

## Production Factory release and concurrency hardening (worktree based on e8e52ad)

- Production integration changes add an operator-supplied trusted implementation profile to both relay and HTTP startup. Generic production release is enabled only when this profile validates; otherwise unfamiliar-client builds remain locally verified candidates and cannot issue Factory release calls. The profile binds the local service endpoint/origins, trusted capability policy, development cases, and examination suite. It is host configuration, not model input.
- The generic workflow now runs development verification and the configured holdout gate before Factory v1 release operations. New products use `practice_reset` and `mark_build_complete`; revisions use `report_change_live` and switch the active artifact only after confirmation. Uncertain release outcomes remain pending for reconciliation, and no external certification or hosting claim is made.
- Per-product order execution is FIFO, reconstructed from persisted order insertion order after restart. A later change no longer blocks an earlier change while both await the same product version. Orders remain isolated by run; runtime lifecycle handles a valid primary context and bounded additional isolated contexts, expiry and closed runs.
- New regression coverage: two concurrent same-product changes progress without deadlock; a locally built/examined unfamiliar library candidate releases through the generic Factory contract and routes deliveries through its interpreter; an examined generic change reports live before version activation; trusted profile validation and release-gate behavior.
- Starting commit: `e8e52ad` on `main`, remote `origin` is `https://github.com/Lozaashenafi/halden-harness.git`. The worktree contained pre-existing uncommitted M6 and integration changes; they were preserved and not committed.
- Final local validation (all exit 0): build, no-emit build, TypeScript checks M3/M4/M5/M6, `npm test` (224/224), relay (19/19), simulation (9/9 scenarios, 84/84 checks), discovery (30/30), implementation (38/38), examination (14/14), packaging (5/5), publishing (9/9), generic production release (2/2), trusted relay profile (1/1), and `git diff --check`.
- No live Sim Hours/Factory calls, model requests, GitHub operations, releases, or attempts were made during this change. The Factory operation shapes follow the assignment's local `Factory v1` contract documentation and existing `WorldClient` interfaces/FakeWorld contracts. A separate public authoritative live API specification was not located or exercised; production compatibility therefore still requires confirmation against the live Factory contract check.
- Limitations: generic release needs a trusted operator profile with fully supported schemas, guards, fixture coverage and examiner. The local holdout is synthetic, not external certification; Factory release is not deployment/hosting. Durable scheduling assumes the existing single-writer filesystem architecture. If a Factory release response is uncertain, the order is preserved as pending and is not blindly retried; the documented contract does not provide a verified readback/reconciliation operation here.

## Early Factory change-order acknowledgment correction (2026-12-20)

- Root cause: `createProductionRuntime.submitOrder()` synchronously required a generic product's active root artifact before accepting a change. A Factory v1 change arriving shortly after its parent was therefore rejected before it could be persisted, even though the contract requires immediate acknowledgment and deferred processing. The same synchronous gate could reject a persisted duplicate after the active version advanced.
- Change: the not-yet-ready parent is now accepted and persisted immediately; background per-product FIFO processing waits for parent readiness and checks that the root executable is active before discovery or mutation. A distinct stale follow-on lineage remains rejected, and replay of an existing order still returns its original acknowledgment. Relay reply cache entries now bind a canonical request fingerprint; reused run/message IDs with changed content are rejected rather than receiving an unrelated cached reply.
- Regression coverage: generic root and change submitted synchronously before parent completion both return `{accepted:true, product_id:<root product>}`; processing then releases root and change in order. Repeated root/change IDs replay the same acknowledgment after promotion and process restart. Relay test covers persisted acknowledgment through the relay handler after restart and conflicting reuse of a message ID. Existing test continues to reject unsupported follow-on revisions.
- Final local validation after these changes: builds and TypeScript checks M3–M6 passed; main 226/226; relay 21/21; simulation 9/9 scenarios and 84/84 checks; discovery 30/30; implementation 38/38; examination 14/14; packaging 5/5; publishing 9/9; generic release 2/2; trusted-profile 1/1; `git diff --check` passed. All exited 0.
- No live contract check has been run as part of the automated local suite. Live verification still requires the relay worker to be connected while the operator triggers “Run the contract check.” This task's local tests did not call Factory or Sim Hours.

## Contract-check early change envelope follow-up (2026-12-20)

- Follow-up from Factory confirms the acceptance check is only for immediate `submit_order` acknowledgment; it does not require the fake-world parent to finish. Runtime acceptance now persists any schema-valid change for an active matching run/product and returns the top-level accepted/product pair before asynchronous processing. World/client matching, parent readiness and executable-lineage checks are enforced in the background before any change workflow begins. Run expiration, closed-run, active-run, product binding, idempotency and reserved-ID checks remain at the boundary.
- The legacy `data/orders/orders.json` contains old `check-order_id` rows, but their stored acknowledgments are both `accepted:true` with `product_id:check-order_id`; their failure notes describe later background processing. The configured `runtime-v1` run stores contain no `check-order_id` rows. Relay reply caching is in memory only and was restarted before final live verification, so it cannot replay an old process reply. Exact same-order retries return persisted acknowledgments; a conflicting request under a reused relay message ID is rejected.
- Updated M07 regression: unsupported third revision is acknowledged per the asynchronous contract, then fails safely in background without replacing the active version. Added regression that a bound change envelope is accepted/persisted before deferred client-identity validation; no change release occurs on mismatch.
- Final local checks after this follow-up: build/no-emit and M3–M6 type checks passed; main 227/227, relay 21/21, simulation 9/9 scenarios and 84/84 checks; discovery 30/30, implementation 38/38, examination 14/14, packaging 5/5, publishing 9/9, change contract 5/5, generic release 2/2, trusted profile 1/1; diff check passed. All exit codes 0.

- Additional safeguard: an unfamiliar-client order cannot trigger a configured external model when the host has no trusted executable profile and no explicitly injected local/test provider. It fails before calling WorldClient or the model provider; accepted order acknowledgment remains unaffected. The exact `check-order_id`/`check-order_id-change` regression verifies zero fake-world calls.
- Final validation after this safeguard: build, no-emit, M3–M6 typechecks; main 228/228; relay 21/21; simulation 9/9 scenarios and 84/84 checks; discovery 30/30; implementation 38/38; examination 14/14; packaging 5/5; publishing 9/9; change-order contract 6/6; generic release 2/2; trusted profile 1/1; diff check. Every command exited 0.
- A live contract check has still not arrived at the polling worker. Two worker sessions connected, but the Sim Hours UI did not deliver calls before they were stopped/restarted to load final code. No live contract-check result is claimed.

## Synthetic Factory world transport and rejection diagnostics (2026-12-20)

- Background production processing now validates `world.mcp_url` before constructing or calling the Factory `WorldClient`. External background calls require HTTPS; HTTP loopback is allowed only through the explicit `allowInsecureLocalWorld` option used by local fake-world tests. Synthetic HTTP Factory contract URLs therefore receive no credentials or background calls, while the valid root/change envelopes retain their immediate accepted acknowledgments.
- A change envelope's copied `world.expires_at` no longer overrides the active root run's persisted expiry. Root orders still require a future expiry, and a change remains rejected when its bound run is closed, expired, stale or mismatched.
- Every synchronous `submit_order` rejection now logs a JSON reason code with short SHA-256 references for run, order and product. Raw IDs, URLs, tokens and payloads are not logged. Rejection categories distinguish invalid/expired input, closed or stale run binding, missing change binding, run/product mismatch, duplicate root, and concurrent-run limit.
- Regression reproduces the contract sequence using a synthetic HTTP URL: root submission, change after two seconds with an expired copied expiry, top-level `{accepted:true, product_id:...}` responses, no Factory or model requests, and the same acknowledgments after runtime restart. Additional regression verifies a redacted exact reason code on a genuine product-binding rejection.
- Local verification after this change: build and no-emit build; M3/M4/M5/M6 typechecks; main tests 230/230; relay 21/21; simulation 9/9 scenarios and 84/84 checks; discovery 30/30; implementation 38/38; examination 14/14; packaging 5/5; publishing 9/9; change-order contract 8/8; generic release 2/2; trusted-profile 1/1; diff check. All exited 0. No files under `data/` were modified.
- Live status: the updated relay connected to Sim Hours and is waiting for an operator-triggered contract check. No live result has arrived yet. A 9/9 live result is not claimed until the relay receives the official check response.

## Explicit discovery-only mode (2026-12-21)

- Added `SIMHOURS_DISCOVERY_ONLY=true` as an explicit opt-in for generic orders when no trusted executable profile is configured. Startup selects the explicitly configured provider but sends no request until an order arrives. The normal profile-required behavior remains the default, and invalid boolean values fail startup.
- With the opt-in, the existing generic discovery engine can interview personas and persist the conversation and mold. The workflow then fails with an explicit diagnostic before executable planning/build, development verification, holdout examination, activation, or Factory release. No service mutation is made. This is a discovery evidence mode, not a successful application build or a complete unfamiliar-client workflow.
- Preflight permits this mode only with an explicit provider and model budget configuration. It reports the blocked later stages. Starting the relay in this mode can incur configured discovery-model charges; running preflight alone makes no model request.
- Regression test uses a differently named synthetic archive client and ScriptedProvider; evidence and mold persist, `ask_person` occurs, and no practice reset or release call occurs. Added tests for provider selection without dispatch, invalid option values, and preflight budget/provider requirements.
- Validation: build, no-emit build, M3–M6 typechecks, main tests **245/245**, relay **21/21**, simulation **9/9 scenarios and 84/84 checks**, focused startup/release tests **12/12**, discovery-only preflight with configured local environment, and `git diff --check` all passed. All commands exited 0. No paid request, live Factory call, graded run, or GitHub operation was made.
- Remaining limitation: executable capability policy and independent holdout configuration are still required to build, examine, activate, or release an unfamiliar client. No generic production release support is claimed.

## Sandbox image, release issues, Git remote and evidence export (2026-12-22)

These are code and local-check claims only. No graded run, no Sim Hours image digest, no real issue and no real sandbox push is claimed.

| Claim | Backing file |
| --- | --- |
| A container image builds and its entrypoint serves the front door on `$PORT` | `Dockerfile`, `.dockerignore`; probed locally with `docker build`, `docker run` and `GET /health` = 200, health status `healthy`, `git --version` = 2.39.5 inside the image |
| Each verified GitHub publication opens one release issue and the commit names the issue and the run | `src/publishing/github-client.ts` (`issue`), `src/publishing/publisher.ts` (`recordIssue`), `src/publishing/git-client.ts` (commit message); `tests/publishing.test.ts` G1b |
| Each examined release is pushed as one commit to `<SIMHOURS_GIT_REMOTE>/<product>.git`, and the release record keeps the URL and commit | `src/publishing/sandbox-remote.ts`, `src/core/production-workflow.ts` (`git_published` step), `src/core/production-runtime.ts` (`gitRemote` option); `tests/publishing.test.ts` G1c |
| One run's conversations, molds, deliveries and cost tables can be exported into the repository | `src/evidence/export.ts`, `src/evidence/cli.ts` (`npm run evidence:export`), `tests/evidence.test.ts` |
| An unknown client is built without a trusted profile; preflight no longer blocks it | `src/core/autonomous-profile.ts`, `integration/preflight.ts`; `npm run integration:preflight` reports `"ok": true` with a warning |

Known limits of these claims:

- The Git remote is an assumption about the sandbox: a base URL with one `<product>.git` repository under it. It has not been tested against Sim Hours.
- The image was built and probed on this machine only. No `linux/amd64` cross-build, registry push or digest is recorded.
- Issue creation is tested against the mock GitHub transport only.
- `conversations/`, `molds/` and `deliveries/` stay empty until a run produces data. The export tool does not invent records.
- Cost per delivery is an average: run total cost divided by delivery count, and only when every call reported a cost.

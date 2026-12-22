# Harness design and check locations

This is the code-path map for the checked-in M1–M6 harness. It describes what is implemented locally; it does not claim that this repository completed the graded SimHours run.

## Runtime path

`src/index.ts` starts the native HTTP MCP service. `src/relay/start.ts` starts the outbound relay worker. Both call the shared `createProductionRuntime` in `src/core/production-runtime.ts`; order validation and durable acknowledgements use `src/core/order-manager.ts`, background product work uses `src/core/production-workflow.ts`, and delivery handling uses the shared version-aware runtime. The exact Factory tool contracts are in `src/contract/tools.ts`. The current contract regressions are in `tests/change-order-contract.test.ts` and `tests/relay-trusted-profile.test.ts`.

For generic products, discovery persists questions and answers in `src/discovery/conversation-store.ts`, derives evidence-backed specifications in `src/mold/compiler.ts`, and stores immutable molds through `src/mold/store.ts`. `src/implementation/builder.ts` asks the configured provider for the declarative plan in `src/implementation/schema.ts`; `src/execution/engine.ts` interprets validated plans and gates service calls. The trusted host profile is `src/core/trusted-profile.ts`. No model-generated code is evaluated.

Development checks are in `src/verification/local-verifier.ts` and `tests/implementation.test.ts`. The separate local synthetic holdout suite is in `src/examination/`; it runs through the shared interpreter in isolated state and records observed coverage. `src/examination/gate.ts` binds eligibility to the candidate fingerprints. These tests are authored in this repository, so they are not independent external examiner evidence.

Standalone packaging is in `src/packaging/`; signed local publication is in `src/publishing/`. The publisher checks release eligibility, exact package hashes and secrets before restricted Git/GitHub operations. Each verified publication also opens one GitHub release issue in the product repository through `GitHubClient.issue`, and the release commit names that issue and the run (`src/publishing/git-client.ts`). When the platform gives only a plain Git remote (`SIMHOURS_GIT_REMOTE`) and no GitHub API, `src/publishing/sandbox-remote.ts` pushes the examined package as one commit per release to `<remote>/<product>.git` and records the repository URL and commit in the release record. A push is repository publication, not hosting.

## What the checks prove

`npm test`, `npm run relay:test`, and `npm run test:simulation` prove the checked-in unit, relay and fictional loopback scenarios. `tests/examination.test.ts` and `simulator/examine-products.ts` prove the local synthetic examination flow. They do not establish real SimHours contract acceptance, external deployment, public traffic routing, independent examiner certification, or autonomous generalization to arbitrary professional clients. See `RESULTS.md` and `RELEASES.md` for current outcomes and the evidence boundaries.

## Production boundary

The relay and the front door can reach the SimHours Factory contract when valid runtime credentials and service availability permit it. An operator profile keeps precedence. Without one, a generic client is built autonomously: the policy, delivery contracts and examiner are derived from the discovered mold (`src/core/autonomous-profile.ts`), and the same release gate must still pass. An accepted mold alone is not a deployment.

## Deployment, traffic and the change-over

`Dockerfile` builds the sandbox image: a Debian slim runtime with Node and git, the compiled `dist/`, and an entrypoint that serves the front door on `$PORT` with `HOST=0.0.0.0`. Working files default to `/app/workdir`, which is the volume Sim Hours mounts. `SIMHOURS_WORKDIR` overrides it.

Delivery is version aware. Each run keeps a product registry (`src/core/live-products.ts`) and a per-version artifact root. A delivery carries its own `request_id`; the delivery manager (`src/core/delivery-handler.ts`) persists the first result for that id and returns the same result for a repeat, so a retry cannot repeat a side effect. Each result names the version that served it.

A change goes live in one step. The new version is examined, qualified and packaged, then pushed to the product Git remote, then activated locally, and only then reported to the world with `report_change_live`. Activation swaps the active version pointer, so deliveries arriving during the switch are served by either the old or the new version, never by no version. An uncertain report leaves the previous version active and blocks later changes until reconciliation.

## Evidence export and cost tables

`npm run evidence:export` copies one run into the folders that grading reads: the question-and-answer log per order into `conversations/`, each mold into `molds/`, each delivery into `deliveries/<run>.json`, and a cost and token table per stage and per order into `ledger/costs.json` and the generated block in `RESULTS.md`. The tables come from saved model call records (tokens and provider cost per call), so a table appears only after a run that made model calls. The checked-in repository currently holds the export tool, not a graded run.

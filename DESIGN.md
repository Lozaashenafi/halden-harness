# Harness design and check locations

This is the code-path map for the checked-in M1–M6 harness. It describes what is implemented locally; it does not claim that this repository completed the graded SimHours run.

## Runtime path

`src/index.ts` starts the native HTTP MCP service. `src/relay/start.ts` starts the outbound relay worker. Both call the shared `createProductionRuntime` in `src/core/production-runtime.ts`; order validation and durable acknowledgements use `src/core/order-manager.ts`, background product work uses `src/core/production-workflow.ts`, and delivery handling uses the shared version-aware runtime. The exact Factory tool contracts are in `src/contract/tools.ts`. The current contract regressions are in `tests/change-order-contract.test.ts` and `tests/relay-trusted-profile.test.ts`.

For generic products, discovery persists questions and answers in `src/discovery/conversation-store.ts`, derives evidence-backed specifications in `src/mold/compiler.ts`, and stores immutable molds through `src/mold/store.ts`. `src/implementation/builder.ts` asks the configured provider for the declarative plan in `src/implementation/schema.ts`; `src/execution/engine.ts` interprets validated plans and gates service calls. The trusted host profile is `src/core/trusted-profile.ts`. No model-generated code is evaluated.

Development checks are in `src/verification/local-verifier.ts` and `tests/implementation.test.ts`. The separate local synthetic holdout suite is in `src/examination/`; it runs through the shared interpreter in isolated state and records observed coverage. `src/examination/gate.ts` binds eligibility to the candidate fingerprints. These tests are authored in this repository, so they are not independent external examiner evidence.

Standalone packaging is in `src/packaging/`; signed local publication is in `src/publishing/`. The publisher checks release eligibility, exact package hashes and secrets before restricted Git/GitHub operations. It is an optional host feature, not a product capability. A GitHub push is repository publication, not hosting or deployment.

## What the checks prove

`npm test`, `npm run relay:test`, and `npm run test:simulation` prove the checked-in unit, relay and fictional loopback scenarios. `tests/examination.test.ts` and `simulator/examine-products.ts` prove the local synthetic examination flow. They do not establish real SimHours contract acceptance, external deployment, public traffic routing, independent examiner certification, or autonomous generalization to arbitrary professional clients. See `RESULTS.md` and `RELEASES.md` for current outcomes and the evidence boundaries.

## Production boundary

The relay can reach the SimHours Factory contract when valid runtime credentials and service availability permit it. Generic product release requires trusted capability and examination profiles; an accepted mold alone is not a deployment. The checked-in code does not package and launch a SimHours sandbox image, route graded traffic to a generated application, create assignment issues, or provide a verified production cutover for in-flight traffic. The latest local Factory contract regression passes, but a post-fix live 9/9 contract result is not present in this audit.

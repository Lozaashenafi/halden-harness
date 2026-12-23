# Local Sim Hours Simulator

This directory holds a local simulator for the Halden Trail Factory contract v1
workflow. It calls the real harness HTTP server and managers. It does not claim
official Sim Hours compliance.

## Commands

```bash
npm run sim:start          # Start the fake world, fake app and real harness front door
npm run test:simulation    # Run the 9 end-to-end scenarios and print the report
npm test                   # Existing harness unit tests
npm run build              # TypeScript build for src/
npm run demo:live         # Live demo: Start button, real model, real answers, GitHub push, viewer page
```

## Live demo

`npm run demo:live` runs the real production workflow on this machine. No Sim
Hours account is needed. It uses a fictional client, a local world and local
people. The people answer each question with a real model.

Two modes:

- Default: the host has no trusted profile. It derives the contracts from the
  discovered mold, as it does for an unknown client in the sandbox. The run may
  fail if the model does not follow the strict mold schema. That failure is a
  real result, not a bug in the demo.
- `DEMO_SCRIPTED_PLANNER=true`: the deterministic library fixture plans the
  mold, while the person still answers with a real model. This is the path that
  reaches a live release today.

The demo opens a viewer page. The run does not start on its own: press **Start
the simulation**. The page shows the six phases with the current one lit, the six
questions and the model answers as a chat, the count of answered questions, the
mold the host learned (people, service contracts, rules, completeness), the
workflow steps with their times, and the release (repository and commit).

When `GITHUB_TOKEN` and `GITHUB_OWNER` are set, each run creates a private GitHub
repository for the product and pushes the released version to it. The viewer
shows the repository link and the commit. `DEMO_GITHUB_PUSH=false` keeps the
release in a local bare repository instead. If GitHub does not answer, the run
tells you and uses the local remote, so the demo still finishes.

Environment:

- `LOCAL_MODEL_ENABLED=true`, `LOCAL_MODEL_BUDGET_USD`, `MODEL_MAX_REQUEST_USD`,
  `MODEL_ID` and `MODEL_PROVIDER` select the planning model. The initial local
  budget is USD 3.00.
- `DEMO_MODEL=openrouter` uses OpenRouter for the planner.
- `DEMO_PERSON_MODEL=openrouter` uses OpenRouter for the person answers; the
  person must answer inside the 8 second world tool timeout.
- `DEMO_PERSONA_BUDGET_USD` caps the person answers (default USD 0.40).
- `DEMO_ALLOW_HIGH_BUDGET=true` permits a local budget above USD 3.00.
- `DEMO_SCRIPTED_PLANNER=true` uses the deterministic planner.

Set the budgets low. A real run spends real money.

`sim:start` prints the local URLs, tokens, signing secret and storage directory.
All services use loopback HTTP on local ports.

## Files

- `fake-factory.ts` — Sim Hours factory driver: signs MCP calls, checks response
  schemas, records response times and handles webhook-id reuse.
- `fake-world.ts` — Fake world MCP server: `view`, `ask_person`,
  `mark_build_complete`, `report_change_live`, `practice_reset`, and Halden Trail
  scenario services with practice and live copies.
- `fake-app.ts` — Fake Halden Trail application: versions, returns policy,
  approvals, actions, and the Standard Webhooks endpoint.
- `fake-webhooks.ts` — Signed `approval.decided` and `refund.settled` sender with
  retries.
- `harness-runtime.ts` — Starts the real `createHttpServer`, `OrderManager`,
  `DeliveryManager`, and webhook-id store. Supplies the local workflow adapter
  and delivery route.
- `scenarios.ts` / `run-scenarios.ts` — The 9 scenarios and the report runner.
- `start.ts` — Interactive local environment entry point.

## What is real and what is simulated

Real harness code tested: MCP front door, Standard Webhooks authentication,
`describe`, `submit_order`, `order_status`, `deliver`, `OrderManager` background
state and persistence, `DeliveryManager` `request_id` replay and persistence,
webhook-id replay and error handling.

Simulated locally: world tools and services, scripted people replies, the
Halden Trail app and policy engine, product versions, approval webhooks, the
order workflow adapter, and the in-process version switch.

Relay transport is now implemented in src/relay and can be started with
npm run relay:start and tested with npm run relay:test. Production workflow
features remain unimplemented.

Still needed for official Sim Hours: a real order workflow, live app version
routing and blue-green switching in production code, an app webhook receiver,
one-open-run enforcement, deadline handling, and the real Sim Hours environment.

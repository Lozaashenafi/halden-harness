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
```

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

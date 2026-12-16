# Halden Trail Delivery Harness

## Commands

```bash
npm test                  # Harness unit tests
npm run build             # TypeScript build for src/
npm run sim:start         # Local simulator
npm run test:simulation   # Simulator scenarios
npm run relay:start       # Start the Sim Hours relay worker
npm run relay:test        # Relay transport tests
```

## Relay transport

The harness remains the MCP server. The relay worker is an MCP client that connects
out to Sim Hours using `SIMHOURS_RELAY_KEY`, `SIMHOURS_RELAY_URL`, and
`SIMHOURS_RELAY_WAIT_S` (default 20). It long-polls `endpoint_inbox_next`,
acknowledges with `endpoint_inbox_ack`, executes real harness handlers, and replies
with `endpoint_reply`. Outbound events use `run_webhook_send`.

The relay worker uses the production workflow. It calls the world tools with each
order's Factory token (view, ask_person, practice_reset, mark_build_complete,
report_change_live), persists workflow progress, and stores released versions in
a live product registry. Deliveries route by product_id to the live version and
use the app token for the Help Desk, Payments and Team Chat services. Relay
webhook items for approval.decided and refund.settled are handled with persistent
idempotency. Production code does not import simulator adapters.

No real Sim Hours relay key is available in this repository, so real connectivity
has not been verified. Automated relay tests use a local fake relay server. The
production workflow currently builds the Halden Trail returns policy from
discovery and change text; arbitrary new-client code generation is not included.
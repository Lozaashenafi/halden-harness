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

Production workflow features such as discovery, build completion, live version
routing, app webhook handling, and deadline-aware processing are not implemented;
the relay worker uses the real managers only and does not use simulator adapters.

No real Sim Hours relay key is available in this repository, so real connectivity
has not been verified. Automated relay tests use a local fake relay server.
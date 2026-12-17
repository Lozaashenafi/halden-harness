# Halden Trail Delivery Harness

A TypeScript Factory v1 endpoint for a **prebuilt Halden returns application**. HTTP and relay share the production runtime. The order workflow interviews a limited set of personas, configures a policy, resets practice services and registers a version. A reset and configuration checks do not constitute an independent examination.

## Start one transport

Install dependencies with `npm ci`. Set secrets through the environment or a private local `.env` file. Use one process per storage root.

- **HTTP** requires `REGISTRATION_SECRET` from endpoint registration. Run `npm start` or `npm run dev` for watch mode. Defaults are `HOST=127.0.0.1`, `PORT=3000`, `MCP_PATH=/mcp` and `SIGNATURE_MAX_AGE_SECONDS=300` (1–300). A sandbox can use `HOST=0.0.0.0 PORT=3000 npm start`. GET `/health` is public. POST `/mcp` requires signed Factory requests. POST `/webhooks` verifies the active world's webhook secret. No relay key is required.
- **Relay** requires `SIMHOURS_RELAY_KEY`. Set `SIMHOURS_RELAY_URL` to override the Sim Hours relay and `SIMHOURS_RELAY_WAIT_S` to 0–25 seconds (default 20). Run `npm run relay:start`. Keep it connected. The worker polls one inbox at a time, processes at most four items concurrently and drains claims on shutdown. It retries a failed reply with the same response. The in-memory reply cache lasts for the process lifetime.
- **Both** resolve a relative `ORDERS_DIR` (default `data/orders`) under `SIMHOURS_WORKDIR` or the process working directory. Absolute paths take precedence. Orders supply per-run credentials. Factory calls use `factory_token`, while live ticket and payment tools use `app_token`.

## Local verification

```sh
npm run build
npm run build -- --noEmit
npm test
npm run relay:test
npm run test:simulation
npm run sim:start
```

The last command starts an interactive local simulator. The preceding tests use fake services. `npm test` includes production and relay tests. The nine simulation scenarios also exercise a separate fake application. See [CLAIMS.md](CLAIMS.md) for the evidence boundary.

## State and recovery

`runtime-v1/runs.json` binds one active run to one product until `world.expires_at` or an explicit in-process `closeRun(runId)`. There is no new public close tool. Conflicting submissions fail. Status and delivery use the active binding. Each run has a SHA-256 directory containing its own orders, progress, versions, delivery responses, ticket outcomes, approvals and financial plans. HTTP replay keys include the run and webhook ID. Relay claims include the run and message ID. A duplicate order within one manager replays its first acknowledgement. A subsequent run gets a new manager even if the order ID repeats.

Keep the entire directory private. Orders contain credentials. New runtime directories use mode 0700 and files use 0600 with temporary-file rename. This is single-writer local storage without distributed locks or cross-file transactions. Leave legacy stores in place as historical evidence. They are outside the new namespace. Never copy old pending approvals into an active run. On incompatible state, stop, preserve the directory and reconcile against trusted records before recovery. Do not delete records to force a retry.

Approval decisions require a known ID, matching ticket subject and wire amount, reviewer and valid decision. An action, when supplied, must match. Unknown decisions fail for redelivery. After a run transition, unscoped relay callbacks are rejected. HTTP callbacks require a distinct active signing secret. Factory calls lacking a run ID depend on the one-open-run guarantee.

Money plans record the version, units, exact lines and stable keys before execution. A restart attempts unfinished eligible plans with the same keys. If confirmation is missing, compare service records with the persisted plan before intervening. Never switch payment tool or key to resolve a timeout. Replacement intents resume on ticket retry. Multiple replacements go to a person. There is no autonomous background retry queue.

The initial version is available before `mark_build_complete`. During changes, existing deliveries retain their configuration. A definite rejection rolls back the pointer. A pending or uncertain `report_change_live` blocks further changes. Preserve workflow progress and compare the remote version with both recorded versions before manual reconciliation. This is configuration switching within one process.

## Contract evidence and limits

The Week 2 brief and interim documents under `docs/` define Factory and Halden behavior. The production calls at `3393bd8` and the local simulator supply implementation examples. No authoritative live service schema export was available for this work. The following are **fixture contracts**, with strict alternatives in `simulator/fake-world.ts`. Live compatibility remains unverified.

| Tool family | Production fixture | Older simulator-only forms |
| --- | --- | --- |
| Ticket lookup and history | `helpdesk_get_ticket(ticket_id)` and `helpdesk_customer_returns(customer, days)` with ID or email | `customer_email, days, at` |
| Ticket updates | `helpdesk_reply` and `helpdesk_note` with `ticket_id, text` and `helpdesk_set_ticket_status(ticket_id, status)` | `body`, `note` and `helpdesk_set_status` |
| Orders | `payments_find_orders(query)` by number or email, then `payments_get_order(order_id)` | Direct email or order number lookup |
| Refund or credit | `payments_refund_line` or `payments_credit_line` with order ID, line ID, amount and reason. Credit also takes customer | Order-level `payments_refund` and `payments_credit` |
| Replacement and label | `payments_replacement` and `payments_label` with order and line IDs. Label takes `free` | `items` or `mode` on an order |
| Team Chat | `teamchat_request_approval(channel, subject, reason, amount)` | `ticket_id, summary` replace subject and reason |

Mutations above include `idempotency_key`. Payment confirmations require success and matching order, line and amount. Older forms are for the simulator's separate application. Production never tries them as fallback. Ticket and order fixtures may be flat or nested. The client accepts JSON or SSE, structured MCP results or JSON text, and Sim Hours success or error envelopes.

Orders require `amounts_minor` or `currency_unit` (major/minor), with USD as the only supported currency. The simulator uses major USD. Line allocation uses cents. The fixture label records a mode without deducting money, so the app subtracts $8 once. Shipping requires its own line for defect refunds. Holiday late credit is an offer after the fee and bonus. Redemption beyond service limits remains unverified. The application does not generate arbitrary products, provision repositories, build images or run independent examiners.

# Verified Delivery Harness — Milestone 2

The harness can now interview an unfamiliar client and save a **mold**, a versioned product specification with evidence. An accepted specification means the development requirements passed local checks. Only the existing Halden compatibility application can serve real deliveries.

## Try the synthetic maintenance desk

After `npm ci`, run these commands with a Node version supporting `--import tsx` and local loopback sockets.

```sh
node --import tsx simulator/discover.ts
node --import tsx --test tests/discovery.test.ts
```

The first command prints a fresh temporary output directory. To choose your own empty export directory, pass its path after `simulator/discover.ts`. Existing files are protected. The fixture uses an in-process scripted provider and a local HTTP MCP service. No API key is needed. Run outside a metered sandbox if you have no authoritative model budget configuration.

See the [complete initial conversation](examples/maintenance/desk.json), [accepted mold](examples/maintenance/1.0.0.json), [change conversation](examples/maintenance/revise.json) and [candidate revision](examples/maintenance/2.0.0.json). These scripted examples show an inspection interval changing from 14 days to seven. The lockout rule stays intact. No maintenance application was built.

## Production discovery

```text
HTTP or relay → run-bound OrderManager → background production workflow
                                             │
                          factory view + paginated MCP tools/list
                                             ↓
                     sanitized data → model → validated ask or finish
                                         │              │
                               reserve question         │
                               ask_person ↺             ↓
                                 evidence → compiler → immutable mold
```

For an unfamiliar client, submit a normal Factory request with model configuration present. Acknowledgement stays asynchronous. A ready mold is saved, then the order reports Factory `failed` with an implementation-pending note because no executable exists. Inspect `order_status` and the mold's `completeness`. A blocked specification, bad configuration or exhausted budget also produces a failure note. No arbitrary client reaches Halden policy initialization, delivery routing or release notification.

The exact client name `Halden Trail` selects the M1 compatibility path by default. Set `HALDEN_COMPAT=off` to disable it. Set `DISCOVERY_MODE=model` to use generic discovery for Halden as well. The model path only applies a single confirmed `approval limit` rule with the exact action form `The approval limit is $150.`, allowing whole-dollar limits up to $250. Other values in that range are read from evidence. This is a narrow adapter for the existing prebuilt application. Additional rules or unsupported interfaces can prevent deployment. Model-based revisions remain separate candidates. Legacy mode retains the original policy and change parser with a visibly labeled interview.

## Model settings

Configure through private environment variables. Never put values in orders or source control.

| Variable | Purpose |
| --- | --- |
| `MODEL_ID` | Required provider model identifier |
| `MODEL_BASE_URL`, `MODEL_API_KEY` | Local configuration for an OpenAI-compatible base URL including its API prefix and a key |
| `SIMHOURS_MODEL_OPENAI_BASE_URL`, `SIMHOURS_MODEL_API_KEY` | Sandbox configuration. If any sandbox setting is present the local endpoint and key are ignored |
| `SIMHOURS_BUDGET_USD` | Positive run budget. When present, model dispatch requires a known cost ceiling |
| `MODEL_MAX_REQUEST_USD` | Operator-supplied, authoritative maximum charge per request, including input and output. Leave unset if unknown. Never use an estimate |
| `DISCOVERY_TIMEOUT_MS` | Default 120000, maximum 3600000, bounded by the active run deadline |
| `DISCOVERY_MODEL_CALLS` | Default and maximum 124 calls per order, including repairs |

The HTTP adapter posts JSON to `/chat/completions` over HTTPS or local loopback HTTP, disables redirects, requests JSON output and limits generation to 4096 tokens. Each model call has at most 20 seconds. The provider records identifiers, input and output tokens and metered `usage.cost_usd` only when supplied. A required budget reserves the entire configured ceiling before each attempt, including uncertain failures. Reservations are conservative limits, separate from usage. Missing pricing blocks metered execution. There is no automatic pricing lookup. Tests use a script or an injected fetch response.

## Evidence and decisions

The model receives the request, sanitized brief, virtual time, real people, tool schemas and prior answers as data. Only the engine can call discovery tools. It validates the persona, priority, question, reason and requirement. Near-duplicate detection compares normalized words. A question consumes one of 60 slots before dispatch, even when its response is lost. Each question is limited to 500 characters. Invalid proposals receive one bounded repair. The engine requests clarification for conflicting or incomplete high-risk evidence and tracks simple numeric conflicts independently.

Inside each private `runtime-v1/<run hash>/` directory, identifiers in paths are SHA-256 hashes of the respective IDs.

- `conversations/<run>/<product>/<order>.json` contains an ordered, atomically replaced record list. Pending, failed and unanswered rows survive restarts. A stable source ID combines the identity hash with a sequence. Per-run cost reservations are stored separately.
- `products/<run>/<product>/molds/<version>.json` contains a validated mold and its SHA-256 JSON fingerprint. Finalization publishes a new file without replacing an existing revision. A repeated order reuses the artifact. The accepted base is distinct from later candidates and blocked revisions.
- Export only the reviewed conversation snapshots and mold files. Keep private order stores and budget metadata out of submission evidence. Redaction strips known credentials and common instruction patterns. Review free text for confidential client information before sharing.

Schema version 1 covers identity, objective, service contracts, rules, approvals, precedence, application interface, persistent state, virtual time, verification goals, defaults, decisions and change history. Confirmed actions require quoted evidence. Derived decisions and assumptions remain labeled. Missing output or input schemas, high-risk gaps and unresolved contradictions block readiness. Completeness is a development check. It provides no independent examiner result.

Changes start from the accepted base. The model proposes a rule delta using fresh evidence or an explicit change request. Existing rules must be identified by their requirement label or ID. A complete respecification cannot replace unrelated fields. Non-rule changes require further design. No candidate is automatically promoted. Semantic repetition and conflict detection are heuristic, and live model and service compatibility are unverified.

## M1 transport and compatibility reference

The compatibility implementation is a **prebuilt Halden returns application**. HTTP and relay share the production runtime. The order workflow interviews a limited set of personas, configures a policy, resets practice services and registers a version. A reset and configuration checks do not constitute an independent examination.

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

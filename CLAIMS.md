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

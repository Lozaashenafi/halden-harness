# History: milestone setup notes (M3 to M6)

This file is the old README. It keeps the setup and validation notes for each
milestone. For the project overview, start with [README.md](README.md).

# Verified Delivery Harness — Milestone 6

M6 adds a real Anthropic Claude provider, a separate Gemini external MCP test client and an explicitly authorized real GitHub publication path behind the existing M5 publisher. All M1–M5 behavior remains in place. Automated tests use mocked model and GitHub responses and local loopback services. No paid model call and no real GitHub mutation occurs by default.

## Sandbox container and evidence export

The code submission needs a container image, a Git remote for product repositories, release issues, checked-in conversations and molds, and cost tables. This checkout now has code for each.

Build and run the image locally:

```sh
docker build -t halden-harness:sandbox .
docker run --rm -p 8080:8080 \
  -e PORT=8080 -e REGISTRATION_SECRET=whsec_<base64-signing-key> \
  -e SIMHOURS_MODEL_OPENAI_BASE_URL=<url> -e SIMHOURS_MODEL_API_KEY=<key> \
  -e SIMHOURS_BUDGET_USD=5.00 -e MODEL_ID=<model> \
  -e SIMHOURS_GIT_REMOTE=<git base url> -e SIMHOURS_WORKDIR=/app/workdir \
  halden-harness:sandbox
```

The entrypoint is `node dist/index.js`. The front door listens on `$PORT` and `HOST=0.0.0.0`, so the sandbox can reach `/health` and `/mcp`. Working files default to the `/app/workdir` volume.

| Setting | Use |
| --- | --- |
| `PORT`, `HOST` | Front door address. `HOST` defaults to `0.0.0.0` in the image. |
| `REGISTRATION_SECRET` | Sim Hours signing secret, shown once at registration as `whsec_...`. |
| `SIMHOURS_MODEL_OPENAI_BASE_URL`, `SIMHOURS_MODEL_API_KEY`, `MODEL_ID` | Model service and model name. In sandbox mode the harness reads only these, never your personal keys. |
| `SIMHOURS_BUDGET_USD` | Model budget for the sandbox run. |
| `SIMHOURS_GIT_REMOTE` | Base URL of the sandbox Git service. Each product is pushed to `<base>/<product>.git`, one commit per release. |
| `SIMHOURS_GIT_TOKEN` | Optional token for that Git service. |
| `SIMHOURS_WORKDIR` | Working directory for run state. Defaults to `/app/workdir` in the image. |

Each verified GitHub publication also opens one release issue in the product repository, and the release commit names that issue and the run. Without a trusted profile the harness still builds an unknown client: it derives the policy, delivery contracts and examiner from the discovered mold, and the release gate must still pass.

After a run, copy its evidence into the repository folders:

```sh
npm run evidence:export                       # latest run under data/orders/runtime-v1
npm run evidence:export -- <run-directory>    # a named run
```

This writes `conversations/<run>/<product>/<order>.json`, `molds/<run>/<product>/<version>.json`, `deliveries/<run>.json`, `ledger/costs.json`, and the generated cost block in `RESULTS.md`. Cost figures come only from saved model call records, so a table appears only after a run that made model calls.

## Assignment evidence and grading readiness

The official code rubric calls for `DESIGN.md`, a ledger, `conversations/`, `deliveries/`, `RELEASES.md`, `RESULTS.md`, `CLAIMS.md`, product repositories, and traceable checks. This checkout now has those evidence entry points, but several explicitly record missing graded-run artifacts. Read [DESIGN.md](DESIGN.md), [RESULTS.md](RESULTS.md), [RELEASES.md](RELEASES.md), [the sanitized ledger](ledger/README.md), [conversation evidence](conversations/README.md), [mold index](molds/README.md), [delivery evidence](deliveries/README.md), and [interview preparation](INTERVIEW_QA.md).

There is a real private Cedar Library product repository whose current remote commit matches its saved package fingerprint and signed destination authorization. The saved integration summary remains `candidate_packaged`, and its recorded storage directory has no retained publisher journal; GitHub denied issue listing (403), so a durable local publication receipt and issue creation are unverified rather than assumed. That repository is published software, not a deployed application. The Claude/OpenRouter integration attempts in the sanitized ledger all failed before an executable version; they are not successful real-model acceptance.

The actual worktree and validation record are documented in [CLAIMS.md](CLAIMS.md). `data/` and `docs/` remain ignored; do not treat local runtime records there as grader-accessible evidence unless a sanitized, verified export is deliberately checked in.

### Synthetic Factory contract checks

The official Factory contract checker sends the exact `world.mcp_url` placeholder `check-mcp_url` with an expired root and no active run. That exact placeholder is handled in the separate bounded `runtime-v1/factory-contract-checks-v1/` store only for an unbound expired new-product order. Plain-HTTP expired synthetic fixtures also use that store. Arbitrary malformed endpoints and expired HTTPS orders remain rejected. The synthetic path acknowledges and persists the root and matching change with a top-level boolean `accepted`, supports same-request replay, rejects conflicting order-ID reuse, returns the root product ID even when a change references another product, and exposes `order_status`. These records never create a real run binding, become active, resume background work, call a world service, or make a product deliverable. `deliver` therefore returns the normal no-active-product result.

All real HTTPS orders retain strict expiry, run and product binding checks. An unbound HTTPS change is still rejected, and a plain-HTTP order with a valid future expiry follows the normal local/real path rather than being treated as an expired synthetic check. The isolated synthetic store is capped at 32 distinct run IDs and does not consume a production run slot. Every order now emits a sanitized route diagnostic with only the endpoint scheme, expiry category, binding presence, hashed IDs and selected branch; it omits hosts and credentials. A synthetic change returns its persisted root product ID even when the checker supplies a different change product reference, while replay fingerprints still reject conflicting reuse.

## M6 setup and safe operations

### Claude API setup (internal model)

1. Create an Anthropic API key in the Anthropic Console. Keep it in the local `.env` file only.
2. Set `MODEL_PROVIDER=anthropic`, `ANTHROPIC_API_KEY`, `MODEL_ID` (a Claude model available to your account; no model ID is hardcoded) and `MODEL_MAX_OUTPUT_TOKENS` (1–16384).
3. Provide `LOCAL_MODEL_BUDGET_USD=3.00`, `MODEL_MAX_REQUEST_USD` (for example `0.25`) and set `LOCAL_MODEL_ENABLED=true` only for an authorized local run.
4. Do not set `SIMHOURS_BUDGET_USD` for personal Claude testing. Sim Hours sandbox settings select sandbox credentials and reject mixed Anthropic selection. Set `LOCAL_MODEL_ALLOW_HIGHER_BUDGET=true` only after a deliberate budget decision; the initial budget is $3.00.

Every discovery, planning and repair request reserves the configured maximum request cost before dispatch in the shared persistent reservation ledger. The 60-question limit and planning call limit remain. The request stops when the configured budget is exhausted. Provider usage is recorded only when the provider supplies it. A missing budget, missing ceiling or missing credential fails closed. The provider returns errors for invalid output, timeouts, cancellation and transport failures; the existing bounded repair path remains. API keys are redacted from prompts, evidence, reports and packages.

### OpenRouter API setup (external MCP test client)

The recommended external test client lives under `clients/openrouter/`. Set `OPENROUTER_API_KEY`, `OPENROUTER_MODEL` to a model slug enabled for your account, `OPENROUTER_MAX_REQUESTS` (1–50; use 8–10 for the full two-phase fixture because the cap is shared across discovery and delivery), then explicitly set `OPENROUTER_CLIENT_ENABLED=true`. There is no default model, no Gemini fallback and no automatic model selection. OpenRouter's compatible chat-completions endpoint is used with function calling; API usage and model pricing depend on the selected route and account. The account's weekly $3 allowance is administered by OpenRouter, while the client request count is bounded locally.

The client uses function calls against the shared HTTP MCP runtime through the existing local loopback adapter. The adapter signs each request only after validating the four documented contract tools (`describe`, `submit_order`, `order_status`, `deliver`). The model gets no Factory or application credentials, Anthropic/GitHub keys, signing secret, hidden expectations, filesystem or shell access, and cannot call host-only examination, packaging, activation or publishing operations. HTTP 429 stops the run; no fallback is attempted. The Gemini client remains available for compatibility, but do not enable both external clients at once.

### Real GitHub configuration

Use the M5 publisher unchanged. Set `GITHUB_OWNER` (expected `Lozaashenafi`), `GITHUB_REPOSITORY` (proposed `harness-integration-test`), private `GITHUB_VISIBILITY`, `GITHUB_BRANCH`, and one credential source: `GITHUB_TOKEN` (fine-grained, scoped) or `GITHUB_USE_GH_CLI=true` for an approved local GitHub CLI credential. Never put tokens in remote URLs, Git config, packages or logs. `GITHUB_PUBLISH_ENABLED=false` by default. The real transport verifies the authenticated account matches the approved owner before mutations and adds an exact repository allowlist. Signed Ed25519 claims bind the exact package fingerprint, owner, repository, private visibility, branch, previous SHA and actions. Public destinations remain blocked. A failed or missing examination, missing coverage obligations, changed package or secret scan failure blocks all publication mutations.

### Safe integration commands

```sh
npm run integration:preflight   # validates configuration; prints no secrets; no external mutation
npm run integration:models      # model calls only when explicitly enabled and within limits
npm run integration:authorize   # operator signs exact package and destination (separate approval)
npm run integration:publish     # GitHub mutations only with signed authorization and approval
```

For OpenRouter, put its key in local `.env`; never paste it into chat or commit it. The combined E2E test accepts only `deepseek/deepseek-v4.1-flash-1214`, at most 12 requests, and a configured request ceiling of at least `$0.13`. Requests are limited to 256 KiB and 1,024 output tokens. The reservation uses the highest provider rates currently listed on the [OpenRouter model page](https://openrouter.ai/deepseek/deepseek-v4.1-flash-1214), plus a margin; it does not use a weighted average. Gemini remains disabled for this workflow. No fallback is attempted.

`integration:models` is the smaller provider smoke test. For the single end-to-end exercise, use `integration:end-to-end`: Claude Sonnet 5.5 is the internal discovery and implementation provider, while OpenRouter is an external fictional MCP client. They remain separate. The planner receives no credentials; the trusted holdout examiner and publisher remain local trusted components. Reports under `data/integration/reports/` are sanitized. Raw model proposals are not substituted with scripted plans.

`integration:authorize` requires `PUBLISH_ISSUER`, `PUBLISH_PRIVATE_KEY_FILE`, and `PUBLISH_APPROVE_DESTINATION=<owner>/<repository>` matching the approved destination. It re-verifies the packaged candidate and writes a signed authorization file. `integration:publish` additionally requires `PUBLISH_APPROVE_PACKAGE=<exact package fingerprint>` and the same destination approval, re-verifies examination, eligibility, coverage obligations, package inventory and secret scan, verifies the GitHub account identity, then uses the M5 durable journal and idempotent recovery path.

### Unified Claude → OpenRouter → package workflow

`npm run integration:end-to-end` runs one fictional Cedar Library order through one fresh run ID, product ID and executable version. OpenRouter first submits the pre-bound order to the loopback HTTP MCP endpoint and polls its status. The shared production workflow uses the configured metered Anthropic provider for both evidence-backed discovery and executable planning; this command never supplies the fixture's `ScriptedProvider`. It then requires development verification, the separate local holdout examination, guarded local activation, and OpenRouter delivery calls against that exact version. The harness independently checks response/version bindings, the actual fictional service calls, duplicate suppression and the persisted inventory state before packaging.

Discovery now recalculates readiness from unanswered/high-risk evidence, model-declared gaps, open contradictions, compiler-generated gaps, and coverage between functional requirement labels and rule identities. It prioritizes a targeted question when a gap remains, requires the model to ask the appropriate persona, stores the answer before reassessing, and can perform up to 12 clarification rounds within the existing 60 interview reservations, persistent model-call/cost ledger and run deadline. Compiler evidence mismatches can trigger one evidence-seeking clarification per rule; unrelated invalid proposals still receive only the bounded repair. An unanswered or repeated follow-up remains explicitly blocked. A blocked mold stays immutable; a corrected attempt under the same order is appended as a new version and reuses completed interview evidence rather than repeating persona calls.

The E2E runner applies a persistent combined ceiling of `$50`: at most `$40` for internal Claude requests and `$10` for OpenRouter. It seeds historical internal reservations from existing integration run ledgers and historical OpenRouter charges from sanitized reports; where an old external report has no cost, it conservatively reserves `$0.13` per request. Reservations are not refunded after interrupted or uncertain calls. A file lock prevents overlapping E2E runs. Each Claude request is bounded by the exact serialized request size, 32,768 output tokens, current documented Claude Sonnet 5.5 rates, and a 10% plus `$0.005` margin; the configured hard ceiling must be `$0.95`–`$1.00`. The provider reports input/output token usage but no per-call dollar cost, so reports identify Claude cost as unavailable and show reservations separately. See [Anthropic model pricing and limits](https://platform.claude.com/docs/en/models/sonnet-5-5/overview). The current output cap is deliberately much higher than the earlier failing 4,096-token setting.

For the combined run configure `MODEL_PROVIDER=anthropic`, `MODEL_ID=claude-sonnet-5-5`, `MODEL_MAX_OUTPUT_TOKENS=32768`, `LOCAL_MODEL_ENABLED=true`, `LOCAL_MODEL_BUDGET_USD=40.00`, `LOCAL_MODEL_ALLOW_HIGHER_BUDGET=true`, `MODEL_MAX_REQUEST_USD=1.00`, `MODEL_REQUEST_TIMEOUT_MS=120000`, `DISCOVERY_TIMEOUT_MS=300000`, `DISCOVERY_MODEL_CALLS=124`, `OPENROUTER_CLIENT_ENABLED=true`, `OPENROUTER_MODEL=deepseek/deepseek-v4.1-flash-1214`, `OPENROUTER_MAX_REQUESTS=12`, `OPENROUTER_MAX_REQUEST_USD=0.13`, `GEMINI_CLIENT_ENABLED=false`, `GITHUB_PUBLISH_ENABLED=true`, `GITHUB_OWNER=Lozaashenafi`, `GITHUB_REPOSITORY=harness-library-e2e-test`, `GITHUB_VISIBILITY=private`, `GITHUB_BRANCH=main`, and `PUBLISH_APPROVE_DESTINATION=Lozaashenafi/harness-library-e2e-test`. Keep credentials and signing key in the local environment only. The code rejects a different model or destination for this run.

After delivery verification the command creates and re-verifies a standalone package, runs its secret scanner, and writes the end-to-end-only pointer `data/integration/end-to-end-latest.json`. A new attempt marks that pointer `in_progress`, so a failure cannot resume an unrelated stale package. When operator signing-key settings and the exact `PUBLISH_APPROVE_DESTINATION` are present, it prepares a short-lived signature bound to that exact package. With GitHub publishing disabled it stops at `awaiting_operator_approval`; with publishing enabled it displays the private owner/repository, branch and package fingerprint and waits for the operator to type the exact `PUBLISH <owner>/<repository> <fingerprint>` phrase. A non-interactive invocation never contacts GitHub. The first command does not automatically reuse an old candidate.

```sh
env MODEL_PROVIDER=anthropic MODEL_ID=claude-sonnet-5-5 MODEL_MAX_OUTPUT_TOKENS=32768 \
  LOCAL_MODEL_ENABLED=true LOCAL_MODEL_BUDGET_USD=40.00 LOCAL_MODEL_ALLOW_HIGHER_BUDGET=true \
  MODEL_MAX_REQUEST_USD=1.00 MODEL_REQUEST_TIMEOUT_MS=120000 DISCOVERY_TIMEOUT_MS=300000 \
  DISCOVERY_MODEL_CALLS=124 OPENROUTER_CLIENT_ENABLED=true \
  OPENROUTER_MODEL=deepseek/deepseek-v4.1-flash-1214 OPENROUTER_MAX_REQUESTS=12 \
  OPENROUTER_MAX_REQUEST_USD=0.13 GEMINI_CLIENT_ENABLED=false \
  GITHUB_PUBLISH_ENABLED=true GITHUB_OWNER=Lozaashenafi \
  GITHUB_REPOSITORY=harness-library-e2e-test GITHUB_VISIBILITY=private GITHUB_BRANCH=main \
  PUBLISH_APPROVE_DESTINATION=Lozaashenafi/harness-library-e2e-test \
  npm run integration:preflight
npm run integration:end-to-end
# If interrupted after packaging, inspect the durable report and package before:
npm run integration:end-to-end:resume
```

The non-secret values above override local `.env` settings for this run; API and GitHub credentials plus `PUBLISH_ISSUER` and `PUBLISH_PRIVATE_KEY_FILE` must already be configured privately in `.env` or the shell. The combined ledger is fixed at `$50` (`$40` internal, `$10` external); it cannot be raised with environment settings.

The runner requires an interactive confirmation before any external model call. It prints the combined cap, existing reservations and proposed destination, then waits for `RUN E2E USD 50 Lozaashenafi/harness-library-e2e-test`. After the candidate is examined and packaged, it separately prints the exact package fingerprint, owner, private visibility and branch and requires the matching `PUBLISH <owner>/<repository> <fingerprint>` phrase immediately before real GitHub operations. GitHub owner identity is checked read-only before repository creation. No repository is created or adopted before that final confirmation. If the process is killed, the run lock remains as an unresolved marker and must be reviewed before retry; budget reservations remain charged against the ceiling.

The resume command revalidates/signs the exact stored package and requires an interactive confirmation before it calls the real publisher. Repository creation, push and remote-SHA verification can occur only after that confirmation and a valid signed authorization. A GitHub push is repository publication, not deployment or external production verification. Failed stages retain a sanitized report under `data/integration/reports/` and do not proceed to publication.

### First authorized end-to-end test

1. Set the E2E configuration above in local `.env` (do not paste credentials here), including `GITHUB_PUBLISH_ENABLED=true`, the exact proposed destination and an operator Ed25519 signing key file. Run `npm run integration:preflight`; it checks configuration only and does not prove live API authentication or model availability.
2. In an interactive terminal run `npm run integration:end-to-end`. Review the printed `$50` maximum and type the first exact confirmation to permit paid model requests. It uses one fresh run/product/version lineage, the actual Claude API and the actual OpenRouter API, then tests, examines, activates locally, delivers fictional requests, packages and scans the candidate.
3. Before any GitHub mutation, review the exact candidate fingerprint and type the second exact confirmation. The publisher revalidates eligibility, package integrity, signature, account owner and repository identity before create/push. If an unrelated repository already exists, publication blocks for reconciliation; it is never adopted by name alone. `integration:end-to-end:resume` makes no model requests and is only for a durable `candidate_packaged` record.

### Known limitations and boundaries

- Unknown client domains still require independently authored trusted capability contracts, policies and holdout fixtures. The harness does not perform unrestricted software generation and adds no client-specific logic to the interpreter.
- Automated M6 tests use mocked Anthropic, Gemini and OpenRouter responses and mocked GitHub REST responses with real local MCP, Git and loopback fixtures. The combined spend-ledger tests use temporary storage and do not dispatch requests.
- Automated tests use mocked Anthropic/OpenRouter APIs and local signed MCP calls. Any actual Claude or OpenRouter requests and real GitHub operations are recorded in the current handover; they are not inferred from a passing local suite.
- External certification and a graded Sim Hours sandbox run remain unsupported. The image, the sandbox Git push and release issues exist in code and in local checks; none has run against Sim Hours yet.
- Credentials stay in `.env` or operator-local key files outside the repository. Never commit them or place them in generated packages or reports.

## Run M5 locally

```sh
node_modules/.bin/tsc -p tsconfig.m5.json
node --import tsx --test tests/packaging.test.ts
node --import tsx --test tests/publishing.test.ts
node --import tsx simulator/package-products.ts
node --import tsx simulator/publish-products.ts
```

Both demos accept a new export directory as their first argument. The publishing demo retains the local bare repositories and prints their paths. Its GitHub URLs are simulated labels. Review the [M5 samples](examples/m5) for source archives and publication reports.

## Packaging and verification

```text
Immutable mold and executable → M4 eligibility → M5 coverage obligations
  → reviewed source export → independent build and development smoke
  → security scan and private package receipt
  → operator-signed authorization → repository identity check
  → staged Git commit → non-force push → exact remote SHA verification
```

M5 calls the active run's release gate and validates the original artifacts, policy, report and eligibility. Publication requires examiner-defined positive and negative obligations mapped to the trusted policy's rule classifications. A positive obligation needs a successful runtime outcome, an expected service call for that rule and an observed persistent transition on the bound subject. A negative obligation requires explicit observed prevention. A rejection-only library suite can satisfy M4's prevention evidence and still fail the M5 gate. Schema 3 reports add a successful-execution trace. Historical reports and eligibility records remain immutable.

A standalone project contains pinned dependencies, reviewed runtime source, the exact plan, a minimal runtime projection, capability contracts, a sanitized public smoke scenario, summary evidence and an immutable package manifest. The projection carries machine-required rules, delivery schemas and service bindings. The export excludes the private mold and transcripts, the full holdout report, service responses, state, credentials and publishing code. The manifest binds the original examined runtime and the exported source tree separately. The host compares the inventory and manifest with its own immutable package receipt before authorizing publication.

The packager scans explicit paths and hashes bounded text files, rejecting unexpected entries, symlinks, hard links, known secret values and credential patterns. Verification copies only the installed pinned dependencies into a temporary project outside the harness. It runs the TypeScript compiler and the exported development smoke tests without package lifecycle hooks or network installation. The smoke tests exercise state restart, approval and replay, virtual inspection boundaries, library reservations and appointment ownership. A new guard must first be added as a reviewed runtime module. Arbitrary closures and dynamically loaded guard code block export.

### Run an exported project

Use Node.js 22 or later. Inside the unpacked project, run `npm ci --ignore-scripts`, `npm run build`, and `npm test`. The harness demos use the installed dependency cache and do not need an npm download. Fill the generated `.env.example` as a private `.env` and start with `node --env-file=.env dist/standalone/main.js`.

| Setting | Purpose |
| --- | --- |
| `PRODUCT_ENV` | `local` permits loopback HTTP service and listening addresses. Explicit `operator` mode permits an authorized HTTPS service endpoint. |
| `PRODUCT_SERVICE_URL`, `PRODUCT_APP_TOKEN` | Authorized MCP service URL and application-scoped token |
| `PRODUCT_CALLBACK_SECRET` | Standard Webhooks signing secret for POST `/deliver` and `/webhooks` |
| `PRODUCT_EXPIRES_AT` | Runtime deadline at or before the examined run's expiration |
| `PRODUCT_ID` | Optional assertion against the immutable manifest product |
| `PRODUCT_STATE_DIR` | Private storage root, namespaced by run, product and version |
| `PRODUCT_HOST`, `PRODUCT_PORT` | Listener address and port. GET `/health` reports product and version. |

Each exported version uses one process per state directory. Moving in-flight state across standalone versions or hosting a blue-green deployment requires separate cutover integration.

## Authorize and publish from a trusted host

Open the examined run using the same host profile and private storage. Use `runtime.packageProduct(version)` and `runtime.verifyPackage(version)` to obtain the verified package fingerprint. Construct a publisher in the trusted host with `runtime.publication(config)`. This is a programmatic host API. No public MCP method, relay tool or generated application can publish.

For a separately approved real operation, configure `enabled: true`, an Ed25519 public key and issuer, the exact allowed owners and owner types, approved commit identity, and scoped GitHub credentials. Use `new GitHubClient(apiToken)` and `new GitClient({ name, email, token: gitToken })`. Keep these credentials in the host. Use a token with access to the owner and destination. Fine-grained repository creation requires Administration write. Reading Git references requires Contents read, and Git push requires write access to the repository. The adapter uses the documented user or organization creation endpoint, repository metadata and Git ref endpoint. Organization policy, repository rules and credential access can still block an operation. [GitHub repository REST API](https://docs.github.com/en/rest/repos/repos?apiVersion=2026-03-10) · [GitHub Git-reference API](https://docs.github.com/en/rest/git/refs) · [GitHub authentication](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/about-authentication-to-github)

The operator signs `signingBytes("publish", claims)` with their private Ed25519 key and encodes the signature as base64url. Claims include schema, issuer, nonce, run, product, version, package fingerprint, owner, repository, visibility, branch, previous SHA, actions and expiration. Use `visibility: "private"` by default. A public destination requires explicit signed visibility and authority opt-in. Sign `actions: ["create", "push"]` and `previous: null` for creation. Sign `actions: ["push"]` and the known verified SHA for a revision. Then use `publisher.authorize({ value: claims, signature })`, `publisher.publish(id)` and `publisher.status(id)`. The nonce is the publication ID. Unkeyed package hashes provide a consistency check. The signature authenticates intent independently.

## Publication recovery

The journal persists authorization, repository creation intent, authoritative repository ID, commit identity, push intent and confirmed remote SHA. Git initializes a fresh project repository, checks staged paths and blob contents, and creates a deterministic commit. The trusted pre-push check compares Git's advertised old SHA with the signed expected SHA. Git pushes without force and the publisher checks GitHub's repository ID and branch SHA before recording `remote_verified`. A subsequent revision adds a child commit in the same repository.

After an interrupted push, call `publisher.reconcile(id)` while the authorization and run remain valid. If the remote now has the intended commit, reconciliation records success. If it still has the expected parent, the publisher can rebuild the identical commit and retry the non-force push. Any different head blocks. A lost create result never triggers a second create automatically. An operator must confirm the repository ID and creation marker, then sign `signingBytes("reconcile-create", proof)` with the original nonce, authorization fingerprint, repository ID and proof expiry. Pass the signed proof to `publisher.reconcile(id, proof)`. The publisher checks the authoritative destination and empty branch before adopting it.

M5 supports one private storage writer and the existing sequential revision restriction. Timed-out external operations may need operator reconciliation. Secret scanning provides defense in depth and still warrants human review of exported business content. The assignment's official sandbox remote, issues, registries, deployment evidence, and production release notifications require separate integration and authorization. Repository publication does not establish any of those outcomes.

---

# Verified Delivery Harness — Milestone 4

M4 adds a local synthetic behavioral examination and a release gate for executable candidates. A candidate must pass development verification and a separate holdout before it can become locally release eligible. The existing shared runtime still delivers to the activated implementation. This milestone provides local evidence and leaves the external release contract outside the gate.

## Run the local examination

```sh
node_modules/.bin/tsc -p tsconfig.m4.json
node --import tsx --test tests/examination.test.ts
node --import tsx simulator/examine-products.ts
```

Use installed dependencies and a development environment with loopback access. The demo builds fictional maintenance, library and appointment candidates with a scripted provider. It examines each, qualifies and activates passing candidates, then shows a failed revision leaving its parent active. It exports reports, eligibility and evidence to a temporary directory. Pass a new directory as the first argument to select an export location. Read the historical schema 1 samples under [examples/m4](examples/m4). The command generates schema 2 reports.

## Examination and local release

```text
Mold → plan → development verified candidate
                         ↓
                 frozen fingerprints
                         ↓
  host-supplied holdout → isolated shared interpreter → report
                         ↓
       passing score and mandatory checks → local eligibility
                         ↓
         expected-parent check → explicit local activation
```

The host injects the examination configuration separately from discovery and local development cases. The planner receives its existing mold and verified contracts. It has neither a holdout API nor file tools. The examiner reads the published candidate, fingerprints the mold, plan, manifest, capability policy and runtime source files, and fingerprints its own suite version, cases and service responses. It checks identity again after running the cases. The same application interpreter executes each case in a separate temporary state store with independently declared service responses. There is no connection to the candidate's services or active state. The examiner persists initial case state before executing any actions. Restart actions reopen that temporary store while the fictional service retains its receipts. The fixture source is available to repository reviewers. An external deployment would need a private examiner service or equivalent access separation.

Strict cases support initial state, virtual deliveries, same-ID and aliased deliveries, bounded callback and recovery actions, one-shot malformed, offline and lost responses, and restart. The oracle compares exact service order and arguments, distinguishes original service effects from idempotent replay, and checks callback outcomes, persistent state, forbidden actions and version attribution. Cases and responses are limited to 256 KiB per suite, 48 cases, 24 actions and 32 service dispatches per case, with a 15-second examination deadline. The synthetic appointment app uses future slots in canonical UTC seconds (`YYYY-MM-DDTHH:mm:ssZ`). The guard and service reject alternate spellings, offsets, fractional seconds and invalid calendar dates. The app records the owner and appointment and checks both on cancellation.

Scores are integer percentages from weighted passing cases. The report separates functional, safety, authorization, state, recovery and regression scores. An untested category has a null score. The gate requires 100% evidenced rule coverage, at least 90% weighted points, and every mandatory case to pass. Report schema 2 separates examiner-declared coverage, observed completed-step coverage, and evidenced coverage. It records dispatched rules separately, including dispatches with lost or invalid responses. Evidenced coverage credits a declared rule in a passing case when a step completed or a specific negative action returned the expected outcome with neither a completed step nor a dispatch for that rule. A case may observe a rule during one action and demonstrate its prevention during another. Any safety or authorization failure, forbidden operation or protected dispatch without a matching approval blocks qualification. The examiner checks the actual dispatch against the observed approval request and callback for that delivery, subject, operation and version. These are local synthetic scores, with no Sim Hours score claimed.

The private examination directory under the product stores a write-once report and eligibility record per version. Each eligibility record binds run, product, artifact, executable and policy fingerprints, runtime, suite version, report hash, outcome and expiration. Hosts use `examineLocal(version)`, `qualifyLocal(version)` and `activateExaminedLocal(version, expectedParent)`. The activation history retains the receipt fingerprint. Deliveries and pending callbacks load the pinned version with its receipt. Runs opened with an examination gate require it on restart. The separate M3 development activation path is available when creating a development run. No HTTP or relay tool exposes activation. Historical implementation manifests and failed reports are preserved. Schema 1 reports are historical evidence and cannot qualify through the schema 2 gate. Use a fresh local run to reproduce them with current examination evidence. A stale candidate cannot replace its parent.

## Safety, budget and scope

An event alias must preserve the virtual timestamp and payload. A new delivery can escalate an existing routine incident on the same asset to hazardous. It may lock and notify, then leaves a durable hold requiring reconciliation. Earlier approval or uncertain work cannot clear the new hazard. Reusing an existing request ID with different content remains a conflict. A signed approval callback can be redelivered under its original webhook ID and continue an unfinished job with the same idempotency key.

Examination is deterministic and makes zero model calls. Discovery and planning keep the shared persistent run budget and 60-question limit. Examination-driven repair is explicitly blocked in M4. The current store binds one immutable implementation to each mold version and the configured host does not supply a reserved fresh suite. No repair dispatch, budget charge, or reuse of failed holdouts occurs. Revisions after the first promoted change remain restricted by M3 lineage.

A future trusted publisher can use the eligibility record as a consistency check inside trusted storage after rechecking its identity, report, expiration and active run. Publishing requires separately authenticated authorization. The local fingerprints are unkeyed hashes and provide no authentication if a writer can replace the records and hashes together. Remote repository creation, commits, pushes and deployment require separate integration and authorization. Generated applications receive no publishing privileges. Verification is local to fictional services and scripted proposals. The tests do not establish real-model generalization, external examiner certification or production service compatibility.

## M3 development runtime

## Run the executable demo

Use the repository's installed dependencies and a Node version supporting `--import tsx` and loopback sockets. Use an isolated development shell without live model or sandbox settings.

```sh
npm run build
node_modules/.bin/tsc -p tsconfig.m3.json
node --import tsx --test tests/implementation.test.ts
node --import tsx simulator/build-and-run.ts
```

The demo starts fictional MCP services on 127.0.0.1 and injects a ScriptedProvider. It submits real local orders, waits for background work, explicitly activates candidates and sends deliveries. It prints a fresh export directory. An optional argument selects a **new** directory. Timestamps and fingerprints vary between runs. See the [14-day result](examples/m3/plant14/1.0.0/results.json), [28-day result](examples/m3/plant28/1.0.0/results.json), [seven-day revision](examples/m3/plant14/2.0.0/results.json) and [library result](examples/m3/library/1.0.0/results.json).

## M3 final hardening

The local suite now includes 32 implementation tests. The full suite passed 132/132, with 18/18 relay tests, 23/23 discovery tests and 9/9 simulation scenarios covering 83 checks. See [the validation record](CLAIMS.md) for commands and limitations.

**Request identity.** For a valid, bounded generic envelope the private store records a SHA-256 digest of the parsed delivery, including kind, virtual timestamp and payload. Object keys are sorted recursively. Array order and scalar types matter. Identical retries preserve the first response across restarts and promotions. A changed request under a known ID is rejected before service dispatch, including rejected requests and aliases for previously processed events. Legacy entries without a verifiable digest fail closed. Use a new request and event ID for a new incident.

**Approval recovery.** A signed POST to `/webhooks` must pass the existing active-world signature, timestamp and run checks. The engine checks the callback against the complete pending approval. A matching approved callback resumes unfinished work at its persisted step. Before confirmation it can reissue only the original validated intent under the same key. After confirmation it advances without resending the mutation. Only a completed decision returns a duplicate acknowledgement. An unconfirmed continuation reports failure so the trusted caller can retry. There is no timer or background retry. Service-side idempotency must survive the retry window.

**Concurrent hazards.** The host policy identifies the hazard flag and an authorized lock and notification pair. A new hazard during pending or uncertain work, or a stale hazard, creates a durable subject hold. Only lockout and notification can run for that event. A lost lock receipt is retained separately so notification can still be attempted. The application rejects ordinary fulfillment, blocks earlier clearances and prevents resuming a conflicting mutation. The subject stays held for manual reconciliation. No automatic unlock or hold-removal operation is provided. Events are serialized, so a hazard cannot preempt a request already on the wire.

**Policy binding.** Manifest schema 2 pins the declarative policy, guard ID and a digest of the guard's JavaScript source. Changing them invalidates the candidate and active routing. Keep guards deterministic and put configuration in the bound policy. Bump the guard ID when changing captured configuration or imported code, which source hashing cannot inspect. A different compiler can change the source digest. Rebuild and verify in a fresh isolated local store with the intended profile. Preserve the old store and reconcile outstanding jobs before any cutover. The checked-in examples are historical schema 1 snapshots. Run the demo above for current manifests. No historical version is overwritten.

**Discovery compatibility.** Opening an M2 conversation converts each string contradiction to an open, high-risk, unattributed record with a deterministic ID. The migration preserves existing structured entries and evidence, without guessing which source can resolve a legacy note. These notes require evidence review and block builds.

## What executes

```text
HTTP / relay → run-bound OrderManager → discovery → immutable mold
    → Provider proposal → static checks → staging → isolated development verifier
    → immutable candidate → explicit local activation
deliver → shared runtime → active plan interpreter → capability checks → app WorldClient
                         ↘ existing Halden compatibility path
```

The host injects a trusted LocalProfile into createProductionRuntime. It supplies a fixed loopback endpoint, supported requirements, service permissions, subject and event keys, authorization checks, a fake service factory and development cases. New domains need their own verified contracts and test cases. The model receives sanitized data, the plan schema and declarative contract definitions. It cannot register a service or activate a version. The scripted responses in simulator/products.ts are test inputs. No model runs on delivery.

Plan schema 1 supports 16 flows, 12 ordered steps per flow, four service calls and one approval per flow. Plans are limited to 64 KiB and deliveries and decoded service responses to 32 KiB. Trusted hazard routing takes precedence. Otherwise the first matching flow wins by lowest referenced rule priority, then declaration order. Both `when` and the exception guard `unless` must be boolean. Expressions allow one binary operation over literals or own-property references to input, state or the last result. Paths allow up to five safe components. Current service and delivery contracts admit flat required strings, integers and booleans. Operators are eq, ne, gt, lt, contains, and, or, add, sub and mul. Integers and arithmetic results are bounded to ±10¹². Steps set state, schedule an interval, call a capability, request approval or escalate. Responses use handled, deferred or rejected. Unsupported instructions, loops, arbitrary code, extra fields, free-form rule exceptions, unknown requirements and generic monetary decisions block execution or build.

The application gateway in src/execution/engine.ts enforces the active run, pinned product/version, trusted tool definitions, argument bindings, approval, locks and schema checks. The builder compares raw tools/list schemas to the sanitized mold and trusted definitions. Redaction differences block the build. Factory tools never become application capabilities. Only the host holds the app token. WorldClient uses one attempt with a three-second timeout for application calls.

## Fictional contracts and recovery

- North Mill reports machine.fault with asset, fault_id and hazard. A routine event assigns a technician. A hazard locks the asset, notifies safety and obtains a permit ID. The local approval.decided callback must match run, product, version, delivery, subject, action, approval_id and authorized by value. Only an approved decision from officer permits cleared_dispatch. Rejection leaves the lock in place. Replays preserve the initial deferred response. Approval identity is asserted by the trusted callback channel. These are fictional nonfinancial contracts.
- schedule.inspect supplies asset and tick. The first due date follows assignment or clearance. A valid tick at or after due time advances from virtual_now by 1–3650 whole 24-hour days after successful execution. A new interval affects new calculations. Previously stored dates remain until recalculated. No background timer triggers a mutation.
- Cedar Library supplies isbn, reservation and stock in copy.request. Positive stock reserves one copy and records remaining stock. Zero joins a queue and records its reference. Stock is authoritative per event. The two services have distinct idempotent operations.
- The fixtures deduplicate writes by idempotency_key. The engine serializes operations per product, records intent before dispatch, and checkpoints confirmations and step positions. The key hashes run, product, version, delivery, flow and step. Unconfirmed calls block their subject. No automatic retries or alternative mutations occur. After checking the service contract, a trusted local operator can use the active context's implementation().engine.resume(requestId) for a pending or uncertain job with the same key. No exactly-once guarantee applies to arbitrary external systems.

## Private storage and activation

Under runtime-v1/&lt;run hash&gt;/products/&lt;run hash&gt;/&lt;product hash&gt;/ the molds directory retains the original history. builds/&lt;version&gt;/ records stages and failure diagnostics. implementations/&lt;version&gt;/ contains manifest, executable-plan, service-contracts, traceability and verification-report JSON files. A staging directory is renamed after verification. Only complete version directories can load. activation/active.json holds a checked history and private-state.json holds replay results, jobs, approvals, confirmations, locks and schedules. Keep private files local. One process owns each store. Hashes detect inconsistencies and require trusted storage. They cannot prove semantic correctness or protect against a writer replacing every file.

Use runtime.activateLocal("1.0.0", null) then runtime.activateLocal("2.0.0", "1.0.0") from the trusted simulator host after successful builds. No transport exposes promotion. The expected parent and fingerprints must match. In-flight work and approvals retain their original version. M2 roots revisions at the accepted mold, so follow-on changes after promoting a revision are explicitly refused. Reopening a runtime requires the same profile and available service. The demo exports reviewed examples and discards its private store.

## Planning budget and evidence

Discovery and implementation share a synchronous per-run reservation ledger. The first metered reservation pins the budget. Both budget and ceiling are positive decimal USD with up to six fractional digits, compared as integer microdollars. Uncertain calls retain their full reservation. A reported overcharge blocks later dispatch. Calls are limited to 124 per order including at most two planning attempts. Interviews remain capped at 60 reservations. A conflict remains open until an original source gives an explicit correction tied to its ID. The rule must cite that correction and use the replacement. Unattributed conflicts block building. Detection of natural-language contradictions is heuristic.

## Discovery-only M2 example

After `npm ci`, run these commands with a Node version supporting `--import tsx` and local loopback sockets.

```sh
node --import tsx simulator/discover.ts
node --import tsx --test tests/discovery.test.ts
```

The first command prints a fresh temporary output directory. To choose your own empty export directory, pass its path after `simulator/discover.ts`. Existing files are protected. The fixture uses an in-process scripted provider and a local HTTP MCP service. No API key is needed. Run outside a metered sandbox if you have no authoritative model budget configuration.

See the [complete initial conversation](examples/maintenance/desk.json), [accepted mold](examples/maintenance/1.0.0.json), [change conversation](examples/maintenance/revise.json) and [candidate revision](examples/maintenance/2.0.0.json). These scripted examples show an inspection interval changing from 14 days to seven. The lockout rule stays intact. This older example stops at discovery. The M3 demo above supplies the additional contracts needed for execution.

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

For an unfamiliar client, submit a normal Factory request with model configuration present. Acknowledgement stays asynchronous. Without an injected local profile, the workflow saves the mold and reports missing trusted contracts. Even a verified local candidate reports Factory `failed` with a candidate note because external deployment is unavailable. Inspect `order_status` and the mold's `completeness`. A blocked specification, bad configuration or exhausted budget also produces a failure note. No arbitrary client reaches Halden policy initialization, delivery routing or release notification.

The exact client name `Halden Trail` selects the M1 compatibility path by default. Set `HALDEN_COMPAT=off` to disable it. Set `DISCOVERY_MODE=model` to use generic discovery for Halden as well. The model path only applies a single confirmed `approval limit` rule with the exact action form `The approval limit is $150.`, allowing whole-dollar limits up to $250. Other values in that range are read from evidence. This is a narrow adapter for the existing prebuilt application. Additional rules or unsupported interfaces can prevent deployment. Model-based revisions remain separate candidates. Legacy mode retains the original policy and change parser with a visibly labeled interview.

## Model settings

Configure through private environment variables. Never put values in orders or source control.

| Variable | Purpose |
| --- | --- |
| `MODEL_ID` | Required provider model identifier |
| `MODEL_BASE_URL`, `MODEL_API_KEY` | Local configuration for an OpenAI-compatible base URL including its API prefix and a key |
| `SIMHOURS_MODEL_OPENAI_BASE_URL`, `SIMHOURS_MODEL_API_KEY` | Sandbox configuration. Setting the sandbox budget, endpoint or key selects sandbox mode. All three and MODEL_ID must be nonblank. Local credentials never fill missing sandbox values |
| `SIMHOURS_BUDGET_USD` | Required run budget for metered providers. Setting it also selects sandbox credentials for the configured adapter |
| `MODEL_MAX_REQUEST_USD` | Operator-supplied, authoritative maximum charge per request, including input and output. Leave unset if unknown. Never use an estimate |
| `MODEL_REQUEST_TIMEOUT_MS` | Per model call limit. Default 20000, maximum 3600000, bounded by the active operation deadline |
| `DISCOVERY_TIMEOUT_MS` | Default 120000, maximum 3600000, bounded by the active run deadline |
| `DISCOVERY_MODEL_CALLS` | Default and maximum 124 calls per order, including repairs |

The HTTP adapter posts JSON to `/chat/completions` over HTTPS or local loopback HTTP, disables redirects, requests JSON output and limits generation to 4096 tokens. Each model call has at most `MODEL_REQUEST_TIMEOUT_MS` (default 20 seconds), bounded by the active operation deadline. The provider records identifiers, input and output tokens and metered `usage.cost_usd` only when supplied. A required budget reserves the entire configured ceiling before each attempt, including uncertain failures. Reservations are conservative limits, separate from usage. Missing pricing blocks metered execution. There is no automatic pricing lookup. Tests use a script or an injected fetch response.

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

`runtime-v1/runs.json` retains a primary run plus up to three additional, run-isolated contexts (four open contexts maximum). This lets Factory contract checks run without replacing an existing assignment. Every context is bound to one run and one product, with a SHA-256 directory containing its own orders, progress, versions, delivery responses, ticket outcomes, approvals and financial plans. A still-valid primary is preferred by local lifecycle operations; after it expires, a sole unambiguous live context can be selected. Order status searches isolated contexts and reports ambiguity if an order ID is reused across them. Delivery routes by product only when that product identifies exactly one open context; duplicate product bindings fail closed. Relay requests carrying a run ID are checked against the matching context. Unscoped callbacks are rejected when multiple contexts or prior closed runs make the binding ambiguous. Contexts expire with their Factory world binding; `closeRun(runId)` remains an in-process trusted operation, with no public close tool. HTTP replay keys include run and webhook ID; relay claims include run and message ID. Duplicate orders replay the first acknowledgement within their run, while a different run gets a separate manager and store even if an order ID repeats.

Background Factory calls require an HTTPS `world.mcp_url`. Contract-check synthetic HTTP worlds may still submit valid orders and receive the normal immediate acknowledgment, but the background workflow stops before sending credentials or requests to that endpoint. Change-order validity is bound to the active root run's persisted expiration, not a copied expiry value on the change envelope; an expired root run still rejects changes. HTTP loopback fake worlds are enabled only by the explicit `allowInsecureLocalWorld` option used by local tests. Synchronous submit-order rejection logs contain a static reason code and short SHA-256 references for run/order/product; raw identifiers, URLs and credentials are not logged.

Accepted orders are persisted in receipt order. Pending work is reconstructed from that durable order list after restart and processed FIFO per product; unrelated products may progress independently. A later change cannot block an earlier change in the same queue. A change still waits for the prior order to become live, and an unresolved release report blocks further changes.

Keep the entire directory private. Orders contain credentials. New runtime directories use mode 0700 and files use 0600 with temporary-file rename. This is single-writer local storage without distributed locks or cross-file transactions. Leave legacy stores in place as historical evidence. They are outside the new namespace. Never copy old pending approvals into an active run. On incompatible state, stop, preserve the directory and reconcile against trusted records before recovery. Do not delete records to force a retry.

Approval decisions require a known ID, matching ticket subject and wire amount, reviewer and valid decision. An action, when supplied, must match. Unknown decisions fail for redelivery. Unscoped relay callbacks are rejected when run binding is ambiguous. HTTP callbacks require a distinct active signing secret.

Money plans record the version, units, exact lines and stable keys before execution. A restart attempts unfinished eligible plans with the same keys. If confirmation is missing, compare service records with the persisted plan before intervening. Never switch payment tool or key to resolve a timeout. Replacement intents resume on ticket retry. Multiple replacements go to a person. There is no autonomous background retry queue.

The initial version is available before `mark_build_complete`. During changes, existing deliveries retain their configuration. A definite rejection rolls back the pointer. A pending or uncertain `report_change_live` blocks further changes. Preserve workflow progress and compare the remote version with both recorded versions before manual reconciliation. This is configuration switching within one process.

## Generic Factory release profile

The HTTP and relay entry points resolve trusted host policy and the configured model provider before opening their listeners. An operator profile is optional. When a profile is present, startup validates the one selected model provider and passes it into discovery and implementation planning. When it is absent, an unfamiliar client is built autonomously, as the reference harness does: the host derives its executable contracts and examiner from the discovered mold. Provider construction performs no network request. There is no paid-provider fallback. An invalid provider configuration stops startup instead of accepting an order and failing during its background build.

```sh
export SIMHOURS_TRUSTED_PROFILE=/absolute/path/to/operator-reviewed-profile.mjs
npm run integration:preflight
npm run relay:start
# or, for the signed HTTP front door:
npm start
```

The module must export a default object `{ local, examination }`. `local` supplies trusted capability schemas, authorization guard, local fake service and development cases; `local.trustedWorldOrigins` lists exact HTTPS origins that may be used by Factory-issued worlds. `examination` supplies the separately authored holdout suite and fictional oracle services. This is host configuration executed by the relay process. Never generate or load it from a model proposal, mold, or product package. If it is absent or invalid, Halden compatibility remains available and an unknown client is built autonomously from its discovered mold; the derived examination must still pass before release.

Without a profile, the host derives the policy from the discovered mold: app-scope service schemas become capabilities, delivery kinds become delivery contracts, confirmed rule labels become requirements, and approvals, schedules, exceptions and escalations map onto the discovered services and rule labels. The same derivation supplies smoke development cases and one holdout case per executable flow. If a mold cannot satisfy the contract invariants, the order fails with a precise reason instead of a silent build, and release still requires the derived examination to pass. This path is weaker than an operator profile: it has no trusted business key, so plans cannot claim business-level deduplication, and its examiner is derived from the plan rather than authored separately.

An operator may instead stop after discovery by setting `SIMHOURS_DISCOVERY_ONLY=true`. Startup then requires a selected and budgeted model provider. The harness can ask the client's people, persist the conversation, and compile/save an evidence-backed mold. It stops immediately after discovery: it cannot plan executable behavior, run development verification, examine, activate, or release. This mode is useful for collecting requirements and may spend the configured discovery budget. Turn it off by unsetting it or setting it to `false`. With a valid trusted profile present, normal profile-gated behavior applies.

```sh
SIMHOURS_DISCOVERY_ONLY=true npm run integration:preflight
SIMHOURS_DISCOVERY_ONLY=true npm run relay:start
```

With this profile, unfamiliar orders use the existing evidence-backed discovery and planner, deterministic builder, local development verifier, and M4 holdout gate. The processor then resets Factory practice state and calls the contract-v1 release operation: `mark_build_complete` for a new product or `report_change_live` for a change. The candidate is activated only after its holdout is release eligible; an existing version remains active while a change is reported, and an uncertain report blocks later changes for reconciliation. Delivered generic products use the activated executable interpreter and trusted capability policy. These Factory operations make a version available within the Factory run; they do not claim external hosting, external independent examination, or production certification. No live contract check is run by the test suite.

A trusted profile must match the actual service schemas returned by the world, and model-proposed scopes, modes or guard decisions are never trusted. The autonomous derivation keeps the same rule for the evidence: it copies schemas from the discovered mold, and the builder rejects any contract drift against the live tool list. This prevents made-up capabilities, but the derived contracts are host inference, not an operator review. The holdout gate is local synthetic examination, not an external examiner.

When production starts without a profile and discovery-only mode is off, generic orders run the autonomous path. When they stop, their sanitized reason is persisted in the order status. With discovery-only mode on, orders may interview and save a mold, then stop before implementation. Halden compatibility remains available. For local end-to-end verification, the synthetic library profile is run under a different fictional client name; it passes discovery, executable planning, development verification, holdout examination, activation, Factory release calls and delivery through the shared generic runtime. That local fixture uses a scripted provider and does not establish real-model generalization or Larkspur service compatibility.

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

## Generic executable planning and recovery

The implementation planner receives the strict plan schema and the nonsecret trusted capability contract. Its instructions describe flow conditions, sequential tool calls, service-result references, state writes, virtual-time intervals, approvals, precedence, idempotency, and the limits of error handling. A service call must return a schema-valid success before later steps can run; a following `set` can safely read fields from that result. An uncertain call stops the flow with its durable mutation intent for reconciliation. There is no generated JavaScript or shell execution.

Delivery replay by `request_id` and business-operation deduplication are separate. Trusted policy may bind a delivery kind to one stable string field with `businessKeys`; plans must repeat that exact binding as `flow.dedupe`. The runtime persists the business identity and outcome across restart, rejects reuse with changed payload, and can use the business key as the service idempotency key when the trusted capability declares that mode. Models cannot choose the trusted field or permission.

Unsupported plan declarations, schema errors, rule-coverage failures, missing service contracts and authorization errors now produce distinct diagnostics. One bounded planning repair is allowed per build; it does not turn an unsupported operation into an accepted one. `npm run integration:end-to-end -- --resume-accepted-mold` resumes only a persisted failed implementation whose accepted mold has no executable version. It reuses the original run/order and budget ledger, skips the completed order submission and discovery, and permits one continuation per run. The external model client needs five remaining OpenRouter requests for four delivery actions and its final response; request-ID conflict and service-failure checks then use the same authenticated local MCP adapter without more model requests. Resume refuses if the run is ambiguous, the configured request allowance is too small, or that continuation was already attempted.

The declarative runtime remains deliberately bounded. It does not express arbitrary loops, custom algorithms, filesystem/network access, or general exception branches. If a client's requirements exceed trusted service contracts or these operations, the build must remain blocked with a specific diagnostic; broader support requires reviewed generic runtime capabilities and corresponding examination coverage.
# Generic planner/runtime correction (2026-12-19)

The executable representation now includes a strict terminal `reject` step. Plans can use it for evidenced invalid or prohibited inputs and return a bounded structured rejection without a service call or business-state mutation. The step is validated, terminates execution, and its result is persisted for delivery/business replay. Planner guidance describes it separately from host default rejection for unmatched events.

The latest real Claude continuation reused the accepted Cedar Library mold and same run/product IDs. Claude's latest proposal marked only B1 negative-stock response as unsupported because the DSL lacked an explicit rejection response. A previous planning call had already consumed the one bounded repair slot. The request ledger denied further planning; dollar budgets were not changed. The run stopped before activation, external delivery tests, packaging, or GitHub mutation. See `CLAIMS.md` for request counts and verification.

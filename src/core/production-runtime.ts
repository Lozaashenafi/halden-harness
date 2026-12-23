import { Packager } from "../packaging/builder.js";
import { Publisher, type PublishingConfig } from "../publishing/publisher.js";
import { ReleaseGate, type ExaminationConfig } from "../examination/gate.js";
import { Artifacts } from "../implementation/builder.js";
import type { LocalProfile } from "../verification/local-verifier.js";
import type { Options } from "../discovery/engine.js";
import { MoldStore } from "../mold/store.js";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { deriveAutonomousExamination } from "./autonomous-profile.js";
import { z } from "zod";
import { OrderManager } from "./order-manager.js";
import { DeliveryManager } from "./delivery-handler.js";
import { ProductionApp, type ProductionWebhookEvent } from "./production-app.js";
import { LiveProductStore } from "./live-products.js";
import { ProductionWorkflowStore, createProductionOrderProcessor } from "./production-workflow.js";
import { operationDeadline } from "./world-client.js";
import type { OrderInput } from "../types/order.js";
import type { DeliverInput } from "../types/delivery.js";

export function storageRoot(env = process.env) {
  return path.resolve(env.SIMHOURS_WORKDIR || ".", env.ORDERS_DIR || "data/orders");
}
const binding = z.object({
  run: z.string().min(1),
  product: z.string().min(1),
  expires: z.number().finite(),
  secretHash: z.string().optional(),
  examinationRequired: z.literal(true).optional(),
});
type Binding = z.infer<typeof binding>;
const manifest = z.object({
  version: z.literal(1),
  active: binding.nullable(),
  additional: z.array(binding).default([]),
  closed: z.array(z.string()),
  priorSecrets: z.array(z.string()),
});
type RuntimeManifest = z.infer<typeof manifest>;
const hash = (s: string) => createHash("sha256").update(s).digest("hex");
const MAX_OPEN_RUNS = 4;
const MAX_SYNTHETIC_CHECK_RUNS = 32;
const FACTORY_CONTRACT_CHECK_MCP_PLACEHOLDER = "check-mcp_url";

function isSyntheticContractEndpoint(value: string) {
  if (value.trim() === FACTORY_CONTRACT_CHECK_MCP_PLACEHOLDER) return true;
  try {
    const endpoint = new URL(value);
    return endpoint.protocol === "http:" && !endpoint.username && !endpoint.password && !endpoint.hash;
  } catch {
    return false;
  }
}

function sanitizedEndpointScheme(value: string) {
  try {
    return new URL(value).protocol.slice(0, -1).toLowerCase();
  } catch {
    return "invalid";
  }
}

function sanitizedEndpointPreview(value: string) {
  const trimmed = value.trim();
  const containsCredentialMarker = /(?:token|secret|password|api[_-]?key|bearer|ghp_|sk-ant-|sk-or-)/i.test(trimmed);
  const containsLongOpaqueValue = /[A-Za-z0-9_-]{24,}/.test(trimmed);
  if (
    trimmed.length > 0 &&
    trimmed.length <= 96 &&
    /^[A-Za-z0-9 ._:/-]+$/.test(trimmed) &&
    !containsCredentialMarker &&
    !containsLongOpaqueValue
  ) return trimmed;
  return `[redacted endpoint value; length=${trimmed.length}; ref=${hash(trimmed).slice(0, 12)}]`;
}

function expiryClassification(value: string, now: number) {
  if (!value.trim()) return "missing";
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return "invalid";
  return parsed <= now ? "expired" : "valid";
}

function stableValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableValue);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, child]) => [key, stableValue(child)]),
  );
}

function syntheticOrderFingerprint(order: OrderInput) {
  const { world, ...identity } = order;
  // The contract checker can reuse an order ID with a missing, expired, or
  // refreshed synthetic expiry. Everything that identifies the request and
  // bound synthetic world remains part of the replay fingerprint.
  return hash(JSON.stringify(stableValue({ identity, world: { ...world, expires_at: undefined } })));
}

function syntheticWorldMatches(a: OrderInput["world"], b: OrderInput["world"]) {
  const project = (world: OrderInput["world"]) => ({
    mcp_url: world.mcp_url,
    factory_token: world.factory_token,
    app_token: world.app_token,
    webhook_secret: world.webhook_secret,
    inbound_url: world.inbound_url,
    inbound_secret: world.inbound_secret,
  });
  return JSON.stringify(stableValue(project(a))) === JSON.stringify(stableValue(project(b)));
}

function rejectOrder(o: OrderInput, reason: string, message: string, product: string) {
  // Keep identifiers and world credentials out of logs. Short hashes let
  // operators correlate a rejection with a local order record safely.
  console.warn(JSON.stringify({
    event: "factory_submit_order_rejected",
    reason,
    kind: o.kind,
    run_ref: hash(o.run_id).slice(0, 12),
    order_ref: hash(o.order_id).slice(0, 12),
    product_ref: hash(product).slice(0, 12),
  }));
  return { accepted: false, message };
}

function wait(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error("Run cancelled"));
    const cleanup = () => signal?.removeEventListener("abort", onAbort);
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      cleanup();
      reject(new Error("Run cancelled"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

// Run directories isolate all manager keys and callbacks. A primary assignment
// context is retained while bounded, additional Factory check runs use separate
// managers and directories.
export function createProductionRuntime({
  storageDir = storageRoot(),
  now = Date.now,
  discovery,
  local,
  examination,
  factoryRelease = false,
  allowInsecureLocalWorld = false,
  requireTrustedProfile = false,
  allowDiscoveryOnlyWithoutProfile = false,
  autonomousBuild = false,
  gitRemote = process.env.SIMHOURS_GIT_REMOTE?.trim() || undefined,
  gitLocalRoot = process.env.SIMHOURS_GIT_LOCAL_ROOT?.trim() || undefined,
}: {
  storageDir?: string;
  now?: () => number;
  local?: LocalProfile;
  discovery?: Options;
  examination?: ExaminationConfig;
  factoryRelease?: boolean;
  /** Opt in only for local loopback fixture services. */
  allowInsecureLocalWorld?: boolean;
  /** Production entry points require both a host policy and configured model provider. */
  requireTrustedProfile?: boolean;
  /** Explicit production mode that permits discovery only; build/release remain blocked. */
  allowDiscoveryOnlyWithoutProfile?: boolean;
  /** Build unknown clients autonomously from the discovered mold. */
  autonomousBuild?: boolean;
  /** Sandbox Git remote base URL for product repositories (SIMHOURS_GIT_REMOTE). */
  gitRemote?: string;
  /** Local bare-repository root for a demo remote instead of an http remote. */
  gitLocalRoot?: string;
} = {}) {
  const root = path.join(storageDir, "runtime-v1");
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  fs.chmodSync(root, 0o700);
  const contractChecksRoot = path.join(root, "factory-contract-checks-v1");
  fs.mkdirSync(contractChecksRoot, { recursive: true, mode: 0o700 });
  fs.chmodSync(contractChecksRoot, 0o700);
  const contractCheckManagers = new Map<string, OrderManager>();
  const file = path.join(root, "runs.json");
  let state = fs.existsSync(file)
    ? manifest.parse(JSON.parse(fs.readFileSync(file, "utf8")))
    : {
        version: 1 as const,
        active: null,
        additional: [] as Binding[],
        closed: [] as string[],
        priorSecrets: [] as string[],
      };
  const persist = (next: RuntimeManifest) => {
    fs.writeFileSync(file + ".tmp", JSON.stringify(next), { mode: 0o600 });
    fs.renameSync(file + ".tmp", file);
    state = next;
  };
  // Contract checks use their own persisted OrderManagers. These records never
  // create a run binding, enter active routing, or resume background work.
  for (const entry of fs.readdirSync(contractChecksRoot, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.isSymbolicLink() || !/^[a-f0-9]{64}$/.test(entry.name)) continue;
    fs.chmodSync(path.join(contractChecksRoot, entry.name), 0o700);
    const orderFile = path.join(contractChecksRoot, entry.name, "orders.json");
    if (!fs.existsSync(orderFile)) continue;
    try {
      const saved = JSON.parse(fs.readFileSync(orderFile, "utf8")) as {
        orders?: Array<{ order?: { run_id?: unknown } }>;
      };
      const run = saved.orders?.[0]?.order?.run_id;
      if (typeof run !== "string" || hash(run) !== entry.name) continue;
      const manager = new OrderManager({
        storageDir: path.join(contractChecksRoot, entry.name),
        runId: run,
        resumePending: false,
      });
      contractCheckManagers.set(run, manager);
    } catch {
      console.warn(JSON.stringify({ event: "synthetic_contract_store_unavailable", run_ref: entry.name.slice(0, 12) }));
    }
  }
  function syntheticManager(run: string, create = false) {
    const existing = contractCheckManagers.get(run);
    if (existing) return existing;
    const directory = path.join(contractChecksRoot, hash(run));
    if (!create) return undefined;
    if (contractCheckManagers.size >= MAX_SYNTHETIC_CHECK_RUNS) return undefined;
    try {
      // A prior process may have created the isolated directory before its
      // first atomic order write. Reopen it instead of treating the directory
      // itself as capacity exhaustion; OrderManager validates run identity.
      if (fs.existsSync(directory)) {
        const entry = fs.lstatSync(directory);
        if (entry.isSymbolicLink() || !entry.isDirectory()) return undefined;
      } else {
        fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
      }
      fs.chmodSync(directory, 0o700);
      const manager = new OrderManager({
        storageDir: directory,
        runId: run,
        resumePending: false,
      });
      contractCheckManagers.set(run, manager);
      return manager;
    } catch {
      console.warn(JSON.stringify({
        event: "synthetic_contract_store_unavailable",
        run_ref: hash(run).slice(0, 12),
      }));
      return undefined;
    }
  }
  function submitSyntheticContractOrder(manager: OrderManager, order: OrderInput) {
    const prior = manager.getOrder(order.order_id);
    if (prior) {
      if (syntheticOrderFingerprint(prior.order) !== syntheticOrderFingerprint(order))
        return rejectOrder(order, "synthetic_replay_conflict", "Conflicting synthetic order replay", prior.product_id);
      const root = manager.rootOrderRecord();
      return order.kind === "change" && root
        ? { accepted: true, product_id: root.product_id }
        : { ...prior.acknowledgment };
    }
    if (order.kind === "new_product") {
      const original = manager.originalOrder(order.product_id ?? order.order_id);
      if (original)
        return rejectOrder(order, "synthetic_root_already_bound", "Synthetic run already has a root order", order.product_id ?? order.order_id);
      return manager.submitOrder(order);
    }
    const root = manager.rootOrderRecord();
    const original = root?.order;
    if (
      !original ||
      typeof order.product_id !== "string" ||
      original.client_name !== order.client_name ||
      !syntheticWorldMatches(original.world, order.world)
    )
      return rejectOrder(order, "synthetic_change_binding_mismatch", "Synthetic change does not match its root order", order.product_id);
    const acknowledgment = manager.submitOrder(order);
    return { accepted: acknowledgment.accepted, product_id: root.product_id };
  }
  const savePrimary = (active: Binding | null) =>
    persist({ ...state, active });
  const saveAdditional = (additional: Binding[]) =>
    persist({ ...state, additional });
  const markClosed = (run: string, secretHash?: string) => {
    persist({
      ...state,
      active: state.active?.run === run ? null : state.active,
      additional: state.additional.filter((item) => item.run !== run),
      closed: state.closed.includes(run) ? state.closed : [...state.closed, run],
      priorSecrets: secretHash && !state.priorSecrets.includes(secretHash)
        ? [...state.priorSecrets, secretHash]
        : state.priorSecrets,
    });
  };
  const tasks = new Set<Promise<unknown>>();
  function track<T>(p: Promise<T>) {
    tasks.add(p);
    void p.then(
      () => tasks.delete(p),
      () => tasks.delete(p),
    );
    return p;
  }
  function open(b: Binding) {
    const dir = path.join(root, hash(b.run));
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const products = new LiveProductStore({ storageDir: dir });
    const workflowStore = new ProductionWorkflowStore(dir);
    const cancel = new AbortController();
    const processor = createProductionOrderProcessor({
      storageDir: dir,
      products,
      workflowStore,
      discovery,
      local,
      examination,
      factoryRelease,
      allowInsecureLocalWorld,
      requireTrustedProfile,
      allowDiscoveryOnlyWithoutProfile,
      autonomousBuild,
      gitRemote,
      gitLocalRoot,
      onAutonomousProfile: (derived) => {
        autonomousLocal = derived;
      },
      signal: cancel.signal,
    });
    let orders!: OrderManager;
    const waitForChangeReadiness = async (order: OrderInput) => {
      if (order.kind !== "change") return;
      const productId = order.product_id;
      const original = orders.originalOrder(productId);
      if (!original) throw new Error("Change order has no parent product order.");
      if (
        original.world.mcp_url !== order.world.mcp_url ||
        original.world.app_token !== order.world.app_token ||
        original.world.webhook_secret !== order.world.webhook_secret
      )
        throw new Error("Change does not match bound world.");
      if (original.client_name !== order.client_name)
        throw new Error("Change does not match the bound product client.");
      const acceptedMold = new MoldStore(dir, order)
        .history()
        .some((m) => m.disposition === "accepted" && m.client === order.client_name);

      for (;;) {
        if (cancel.signal.aborted) throw new Error("Run cancelled before change processing.");
        if (workflowStore.needsReconciliation())
          throw new Error("Change blocked by unresolved release reconciliation.");
        if (orders.canChange(productId, acceptedMold, order.client_name, order.order_id)) {
          // A change is accepted at the Factory boundary as soon as its
          // envelope and run/product binding are valid. Requirements such as
          // an active root executable are processing prerequisites, so check
          // them here after the parent has become ready rather than rejecting
          // the asynchronous Factory order submission.
          if (local && original.client_name.trim() !== "Halden Trail") {
            let activeVersion: string | null;
            try {
              activeVersion = new Artifacts(dir, original, local).active();
            } catch {
              throw new Error("Local activation unavailable for change processing.");
            }
            if (activeVersion !== "1.0.0")
              throw new Error("Local changes require the active root specification.");
          }
          return;
        }

        const parent = orders.getOrder(original.order_id);
        if (!parent || parent.state === "failed")
          throw new Error("Change blocked because the parent product did not become live.");

        const deadline = operationDeadline.getStore() ?? Infinity;
        if (deadline - Date.now() <= 0)
          throw new Error("Change processing deadline expired while waiting for its parent.");
        await wait(Math.min(50, Math.max(1, deadline - Date.now())), cancel.signal);
      }
    };
    orders = new OrderManager({
      storageDir: dir,
      runId: b.run,
      processor: (o, c) =>
        operationDeadline.run(Date.now() + b.expires - now(), async () => {
          await waitForChangeReadiness(o);
          return processor(o, c);
        }),
    });
    const app = new ProductionApp({
      storageDir: dir,
      products,
      resolveWorld: (id) => orders.getWorldForProduct(id),
    });
    let generic: ReturnType<typeof createGeneric> | undefined;
    // Derived by the order processor once an unfamiliar client's mold exists.
    let autonomousLocal: LocalProfile | undefined;
    function createGeneric() {
      const profile = local ?? autonomousLocal;
      const original = orders.originalOrder(b.product);
      if (!original || !profile) throw Error("Local implementation unavailable");
      const artifacts = new Artifacts(dir, original, profile);
      const configured =
        examination ??
        (local ? undefined : deriveAutonomousExamination((version) => artifacts.load(version)));
      if (b.examinationRequired && !configured) throw Error("Examiner configuration required");
      const valid = () => contextForRun(b.run)?.orders === orders && !cancel.signal.aborted;
      const gate = configured && new ReleaseGate(artifacts, configured, valid, now, b.expires);
      const engine = artifacts.engine(
        valid,
        gate
          ? (version, eligibility) => {
              if (gate.readEligible(version).fingerprint !== eligibility)
                throw Error("Unexamined activation");
            }
          : undefined,
      );
      return { artifacts, engine, gate };
    }
    const implementation = () => (generic ??= createGeneric());
    const deliveries = new DeliveryManager({
      storageDir: dir,
      handler: (i) => app.handleDelivery(i),
    });
    return { orders, app, deliveries, products, b, workflowStore, dir, cancel, implementation };
  }
  let current = state.active && state.active.expires > now() ? open(state.active) : undefined;
  const additional = new Map<string, ReturnType<typeof open>>();
  for (const run of state.additional) {
    if (run.expires > now() && run.run !== current?.b.run) additional.set(run.run, open(run));
  }
  function contextForRun(run: string) {
    if (current?.b.run === run && current.b.expires > now()) return current;
    const context = additional.get(run);
    return context && context.b.expires > now() ? context : undefined;
  }
  function contexts() {
    return [current, ...additional.values()].filter(
      (context): context is NonNullable<typeof context> => !!context && context.b.expires > now(),
    );
  }
  function active() {
    if (current && current.b.expires > now()) return current;
    const remaining = [...additional.values()].filter((context) => context.b.expires > now());
    return remaining.length === 1 ? remaining[0] : undefined;
  }
  function activeExecutable(context: ReturnType<typeof open>) {
    try {
      const candidate = context.implementation();
      return candidate.artifacts.active() ? candidate : undefined;
    } catch {
      return undefined;
    }
  }
  function closeRun(run: string) {
    const context = contextForRun(run);
    if (!context) throw new Error("Run is not active");
    context.cancel.abort();
    track(context.orders.waitForIdle());
    if (current === context) current = undefined;
    additional.delete(run);
    markClosed(run, context.b.secretHash);
  }
  function submitOrder(o: OrderInput) {
    const expires = Date.parse(o.world.expires_at);
    const product = o.product_id ?? o.order_id;
    const bound = contextForRun(o.run_id);
    const priorSynthetic = contractCheckManagers.get(o.run_id);
    const endpointScheme = sanitizedEndpointScheme(o.world.mcp_url);
    const syntheticEndpoint = isSyntheticContractEndpoint(o.world.mcp_url);
    const expiry = expiryClassification(o.world.expires_at, now());
    const placeholderEndpoint = o.world.mcp_url.trim() === FACTORY_CONTRACT_CHECK_MCP_PLACEHOLDER;
    const syntheticRootExpiry = placeholderEndpoint ? expiry === "expired" : expiry !== "valid";
    const syntheticEligible = !bound && syntheticEndpoint && (
      !!priorSynthetic || (o.kind === "new_product" && syntheticRootExpiry)
    );
    const selectedBranch = state.closed.includes(o.run_id)
      ? "reject_closed_run"
      : syntheticEligible
        ? "isolated_synthetic_contract"
        : bound
          ? "bound_real_run"
          : o.kind === "change"
            ? "reject_unbound_change"
            : expiry === "valid"
              ? "open_real_run"
              : "reject_expired_root";
    console.info(JSON.stringify({
      event: "factory_submit_order_route",
      kind: o.kind,
      run_ref: hash(o.run_id).slice(0, 12),
      order_ref: hash(o.order_id).slice(0, 12),
      product_ref: hash(product).slice(0, 12),
      endpoint_scheme: endpointScheme,
      endpoint_preview: endpointScheme === "invalid" ? sanitizedEndpointPreview(o.world.mcp_url) : undefined,
      synthetic_endpoint: syntheticEndpoint,
      bound_run: !!bound,
      synthetic_run_seen: !!priorSynthetic,
      expiry,
      selected_branch: selectedBranch,
      synthetic_root_product_matches: priorSynthetic?.rootOrderRecord()
        ? priorSynthetic.rootOrderRecord()!.product_id === product
        : undefined,
    }));
    if (["__proto__", "constructor", "prototype"].some((id) => id === o.order_id || id === product))
      return rejectOrder(o, "reserved_identifier", "Reserved identifier", product);
    if (state.closed.includes(o.run_id))
      return rejectOrder(o, "run_closed", "Run is closed", product);
    if (syntheticEligible) {
      const manager = priorSynthetic ?? syntheticManager(o.run_id, o.kind === "new_product");
      if (!manager)
        return rejectOrder(o, "synthetic_check_capacity", "Synthetic contract-check capacity reached", product);
      return submitSyntheticContractOrder(manager, o);
    }
    if (!Number.isFinite(expires))
      return rejectOrder(o, "invalid_order_expiry", "Invalid order expiry", product);
    let ctx = bound;
    if (!ctx) {
      if (o.kind !== "new_product")
        return rejectOrder(o, "change_run_not_active", "Change requires an active, unexpired run binding", product);
      if (expires <= now())
        return rejectOrder(o, "expired_root_order", "New product order has expired", product);
      if (fs.existsSync(path.join(root, hash(o.run_id))))
        return rejectOrder(o, "stale_run_binding", "Run binding cannot be reopened", product);
      if (contexts().length >= MAX_OPEN_RUNS)
        return rejectOrder(o, "concurrent_run_limit", "Concurrent run limit reached", product);
      const b = {
        run: o.run_id,
        product,
        expires,
        examinationRequired: examination ? (true as const) : undefined,
        secretHash: o.world.webhook_secret ? hash(o.world.webhook_secret) : undefined,
      };
      ctx = open(b);
      if (!current && (!state.active || state.active.expires <= now())) {
        current = ctx;
        savePrimary(b);
      } else {
        additional.set(b.run, ctx);
        saveAdditional([...state.additional.filter((item) => item.run !== b.run), b]);
      }
    }
    // The root order's persisted expiry is the authoritative run deadline.
    // A change envelope may be delivered after its copied world expiry field
    // has elapsed; reject only if the bound run itself has expired.
    if (o.kind === "new_product" && expires <= now())
      return rejectOrder(o, "expired_root_order", "New product order has expired", product);
    if (ctx.b.run !== o.run_id)
      return rejectOrder(o, "run_binding_mismatch", "Run binding mismatch", product);
    const prior = ctx.orders.getOrder(o.order_id);
    if (prior) return prior.acknowledgment;
    if (ctx.b.product !== product)
      return rejectOrder(o, "product_binding_mismatch", "Product does not match the active run", product);
    if (o.kind === "new_product" && ctx.orders.getWorldForProduct(product))
      return rejectOrder(o, "duplicate_product_root", "Product already has a root order", product);
    return ctx.orders.submitOrder(o);
  }
  function bounded<T>(b: Binding, ms: number, fn: () => Promise<T>) {
    return track(
      operationDeadline.run(
        Math.min(
          operationDeadline.getStore() ?? Infinity,
          Date.now() + Math.min(ms, b.expires - now()),
        ),
        fn,
      ),
    );
  }
  function deliver(i: DeliverInput) {
    const matches = contexts().filter((context) => context.b.product === i.product_id);
    if (matches.length > 1)
      return Promise.resolve({
        request_id: i.request_id,
        status: "rejected" as const,
        summary: "Product identity is ambiguous across active runs.",
      });
    const ctx = matches[0];
    const executable = ctx && activeExecutable(ctx);
    if (ctx && executable && ctx.orders.canServe(i.product_id)) {
      return bounded(ctx.b, 120000, async () => ({
        request_id: i.request_id,
        ...(await executable.engine.deliver(executable.artifacts.active()!, i)),
      }));
    }
    if (ctx && local && i.product_id === ctx.b.product && !ctx.orders.canServe(i.product_id)) {
      try {
        const { artifacts, engine } = ctx.implementation();
        const version = artifacts.active();
        if (version)
          return bounded(ctx.b, 120000, async () => ({
            request_id: i.request_id,
            ...(await engine.deliver(version, i)),
          }));
      } catch {
        /* unavailable or invalid local implementation */
      }
    }
    if (!ctx || i.product_id !== ctx.b.product || !ctx.orders.canServe(i.product_id))
      return Promise.resolve({
        request_id: i.request_id,
        status: "rejected" as const,
        summary: "No active product",
      });
    return bounded(ctx.b, 120000, () => ctx.deliveries.deliver(i));
  }
  async function handleWebhook(event: ProductionWebhookEvent & { runId?: string }) {
    const ctx = event.runId ? contextForRun(event.runId) : active();
    if (!ctx || (!event.runId && (additional.size > 0 || state.closed.length > 0)))
      throw new Error("Unbound webhook");
    const executable = activeExecutable(ctx);
    if (executable) {
      if (factoryRelease && !ctx.orders.canServe(ctx.b.product))
        throw Error("Generic application has not reached the Factory release stage.");
      if (!local?.policy.approvalEvent || event.type !== local.policy.approvalEvent)
        throw Error("Unsupported local callback");
      return bounded(ctx.b, 10000, () => executable.engine.decide(event.data));
    }
    if (local && !ctx.orders.canServe(ctx.b.product)) {
      if (!local.policy.approvalEvent || event.type !== local.policy.approvalEvent)
        throw Error("Unsupported local callback");
      return bounded(ctx.b, 10000, () => ctx.implementation().engine.decide(event.data));
    }
    return bounded(ctx.b, 10000, () => ctx.app.handleWebhook(event));
  }
  if (current && current.orders.canServe(current.b.product)) {
    const ctx = current;
    void bounded(ctx.b, 120000, () => ctx.app.reconcile()).catch(() =>
      console.error("Payment reconciliation pending"),
    );
  }
  return {
    orderManager: {
      submitOrder,
      getOrderStatus: (id: string) => {
        const managers = [
          ...contexts().map((context) => context.orders),
          ...contractCheckManagers.values(),
        ];
        const found = managers
          .map((manager) => manager.getOrderStatus(id))
          .filter((status): status is NonNullable<typeof status> => !!status);
        if (found.length > 1)
          return { state: "failed" as const, note: "Order identity is ambiguous across runs." };
        return found[0];
      },
    },
    hasRun: (run: string) => !!contextForRun(run) || contractCheckManagers.has(run),
    packageProduct(version: string) {
      const ctx = active();
      const app = ctx?.implementation();
      if (!app?.gate) throw Error("Local examination required");
      return track(new Packager(app.artifacts, app.gate).packageProduct(version));
    },
    verifyPackage(version: string) {
      const app = active()?.implementation();
      if (!app?.gate) throw Error("Local examination required");
      return new Packager(app.artifacts, app.gate).verify(version);
    },
    publication(config: PublishingConfig) {
      const ctx = active();
      const app = ctx?.implementation();
      if (!ctx || !app?.gate) throw Error("Local examination required");
      return new Publisher(
        app.artifacts,
        app.gate,
        config,
        () => active() === ctx && !ctx.cancel.signal.aborted,
      );
    },
    examineLocal(version: string) {
      const ctx = active();
      const gate = ctx?.implementation().gate;
      if (!gate) throw Error("Local examination unavailable");
      return track(gate.examine(version));
    },
    qualifyLocal(version: string) {
      const gate = active()?.implementation().gate;
      if (!gate) throw Error("Local examination unavailable");
      return gate.qualify(version);
    },
    activateExaminedLocal(version: string, expected: string | null) {
      const ctx = active();
      if (!ctx) throw Error("No local run");
      const { artifacts, gate } = ctx.implementation();
      if (!gate) throw Error("Local examination unavailable");
      const receipt = gate.readEligible(version);
      artifacts.activate(version, expected, receipt.fingerprint);
    },
    activateLocal(version: string, expected: string | null) {
      const ctx = active();
      if (examination || ctx?.b.examinationRequired)
        throw Error("Development activation disabled for examined runtime");
      if (!ctx || !local) throw Error("No local run");
      ctx.implementation().artifacts.activate(version, expected);
    },
    uniqueWebhookSecret: (secret: string) =>
      contexts().some((context) => context.b.secretHash === hash(secret)) &&
      !state.priorSecrets.includes(hash(secret)),
    deliveryManager: { deliver },
    handleWebhook,
    closeRun,
    active,
    async shutdown() {
      await Promise.all(contexts().map((context) => context.orders.waitForIdle()));
      await Promise.all([...contractCheckManagers.values()].map((manager) => manager.waitForIdle()));
      await Promise.allSettled([...tasks]);
    },
  };
}
export type ProductionRuntime = ReturnType<typeof createProductionRuntime>;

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
  closed: z.array(z.string()),
  priorSecrets: z.array(z.string()),
});
const hash = (s: string) => createHash("sha256").update(s).digest("hex");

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

// One open Factory run and one product per endpoint. Directory boundaries
// isolate all manager keys, including callbacks still holding an old instance.
export function createProductionRuntime({
  storageDir = storageRoot(),
  now = Date.now,
  discovery,
  local,
  examination,
}: {
  storageDir?: string;
  now?: () => number;
  local?: LocalProfile;
  discovery?: Options;
  examination?: ExaminationConfig;
} = {}) {
  const root = path.join(storageDir, "runtime-v1");
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  const file = path.join(root, "runs.json");
  let state = fs.existsSync(file)
    ? manifest.parse(JSON.parse(fs.readFileSync(file, "utf8")))
    : { version: 1 as const, active: null, closed: [] as string[], priorSecrets: [] as string[] };
  const save = (active: Binding | null) => {
    const closed = state.active ? [...state.closed, state.active.run] : state.closed;
    const next = {
      version: 1 as const,
      active,
      closed,
      priorSecrets: state.active?.secretHash
        ? [...state.priorSecrets, state.active.secretHash]
        : state.priorSecrets,
    };
    fs.writeFileSync(file + ".tmp", JSON.stringify(next), { mode: 0o600 });
    fs.renameSync(file + ".tmp", file);
    state = next;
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
      signal: cancel.signal,
    });
    let orders!: OrderManager;
    const waitForChangeReadiness = async (order: OrderInput) => {
      if (order.kind !== "change") return;
      const productId = order.product_id;
      const original = orders.originalOrder(productId);
      if (!original) throw new Error("Change order has no parent product order.");
      const acceptedMold = new MoldStore(dir, order)
        .history()
        .some((m) => m.disposition === "accepted" && m.client === order.client_name);

      for (;;) {
        if (cancel.signal.aborted) throw new Error("Run cancelled before change processing.");
        if (workflowStore.needsReconciliation())
          throw new Error("Change blocked by unresolved release reconciliation.");
        if (orders.canChange(productId, acceptedMold, order.client_name, order.order_id))
          return;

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
    function createGeneric() {
      if (b.examinationRequired && !examination) throw Error("Examiner configuration required");
      const original = orders.originalOrder(b.product);
      if (!original || !local || original.client_name.trim() === "Halden Trail")
        throw Error("Local implementation unavailable");
      const artifacts = new Artifacts(dir, original, local);
      const valid = () => active()?.orders === orders && !cancel.signal.aborted;
      const gate = examination && new ReleaseGate(artifacts, examination, valid, now, b.expires);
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
  function active() {
    return current && current.b.expires > now() ? current : undefined;
  }
  function closeRun(run: string) {
    if (state.active?.run !== run) throw new Error("Run is not active");
    current?.cancel.abort();
    if (current) track(current.orders.waitForIdle());
    save(null);
    current = undefined;
  }
  function submitOrder(o: OrderInput) {
    const expires = Date.parse(o.world.expires_at);
    const product = o.product_id ?? o.order_id;
    if (["__proto__", "constructor", "prototype"].some((id) => id === o.order_id || id === product))
      return { accepted: false, message: "Reserved identifier" };
    if (!Number.isFinite(expires) || expires <= now() || state.closed.includes(o.run_id))
      return { accepted: false, message: "Invalid or closed run" };
    if (state.active && state.active.expires <= now()) closeRun(state.active.run);
    if (!current) {
      if (
        o.kind !== "new_product" ||
        state.closed.includes(o.run_id) ||
        fs.existsSync(path.join(root, hash(o.run_id)))
      )
        return { accepted: false, message: "Cannot reopen run" };
      const b = {
        run: o.run_id,
        product,
        expires,
        examinationRequired: examination ? (true as const) : undefined,
        secretHash: o.world.webhook_secret ? hash(o.world.webhook_secret) : undefined,
      };
      const next = open(b);
      save(b);
      current = next;
    }
    if (current.b.run !== o.run_id) return { accepted: false, message: "Another run is active" };
    const prior = current.orders.getOrder(o.order_id);
    if (prior) return prior.acknowledgment;
    const world = current.orders.getWorldForProduct(product);
    if (
      local &&
      o.kind === "change" &&
      current.orders.originalOrder(product)?.client_name.trim() !== "Halden Trail"
    ) {
      // M2 anchors all deltas to the accepted root. Refuse stale follow-ons before interviewing.
      try {
        if (current.implementation().artifacts.active() !== "1.0.0")
          return {
            accepted: false,
            message: "Local changes require the active root specification",
          };
      } catch {
        return { accepted: false, message: "Local activation unavailable" };
      }
    }
    if (
      o.kind === "change" &&
      world &&
      (world.mcp_url !== o.world.mcp_url ||
        world.app_token !== o.world.app_token ||
        world.webhook_secret !== o.world.webhook_secret)
    )
      return { accepted: false, message: "Change does not match bound world" };
    if (
      o.kind === "change" &&
      current.orders.originalOrder(product)?.client_name !== o.client_name
    )
      return { accepted: false, message: "Change does not match the bound product client" };
    if (
      current.b.product !== product ||
      (o.kind === "new_product" && current.orders.getWorldForProduct(product))
    )
      return { accepted: false, message: "Invalid product or unresolved release" };
    return current.orders.submitOrder(o);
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
    const ctx = active();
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
    const ctx = active();
    if (!ctx || (event.runId && event.runId !== ctx.b.run) || (!event.runId && state.closed.length))
      throw new Error("Unbound webhook");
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
      getOrderStatus: (id: string) => active()?.orders.getOrderStatus(id),
    },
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
      state.active?.secretHash === hash(secret) && !state.priorSecrets.includes(hash(secret)),
    deliveryManager: { deliver },
    handleWebhook,
    closeRun,
    active,
    async shutdown() {
      await current?.orders.waitForIdle();
      await Promise.allSettled([...tasks]);
    },
  };
}
export type ProductionRuntime = ReturnType<typeof createProductionRuntime>;

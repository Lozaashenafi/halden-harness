import { TemporaryFailure } from "./world-client.js";
import fs from "node:fs";
import path from "node:path";

import type { OrderInput, OrderProcessor, OrderProcessorContext } from "../types/order.js";
import type { WorldBuildCompleteResult, WorldChangeLiveResult, WorldView } from "../types/world.js";
import { WorldClient, WorldToolError } from "./world-client.js";
import {
  LiveProductStore,
  createBasePolicy,
  deriveChangePolicy,
  validatePolicyConfig,
  type PolicyConfig,
} from "./live-products.js";

const STORE_FILE_NAME = "workflow-progress.json";
const STORE_VERSION = 1;
const MAX_QUESTIONS = 12;

export type WorkflowProgress = {
  order_id: string;
  steps: Record<string, string>;
  view?: WorldView;
  answers?: Record<string, string>;
  product_id?: string;
  version?: string;
  policy?: PolicyConfig;
  previous_version?: string;
  release?: {
    version: string;
    product_id: string;
    repo_url?: string;
    commit_sha?: string;
    image_digest?: string;
    notes?: string;
  };
  updated_at: string;
};

type WorkflowStoreFile = {
  version: number;
  orders: Record<string, WorkflowProgress>;
};

type ProductionOrderProcessorOptions = {
  storageDir: string;
  products?: LiveProductStore;
  workflowStore?: ProductionWorkflowStore;
};

function isWorkflowProgress(value: unknown): value is WorkflowProgress {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const progress = value as Partial<WorkflowProgress>;
  return (
    typeof progress.order_id === "string" &&
    progress.order_id.length > 0 &&
    Boolean(progress.steps) &&
    typeof progress.steps === "object" &&
    !Array.isArray(progress.steps) &&
    Object.values(progress.steps).every(
      (t) => typeof t === "string" && Number.isFinite(Date.parse(t)),
    ) &&
    typeof progress.updated_at === "string"
  );
}

/** Persistent record of completed workflow steps for each order. */
export class ProductionWorkflowStore {
  private readonly storageDir: string;
  private readonly storePath: string;
  private readonly records = new Map<string, WorkflowProgress>();

  constructor(storageDir: string) {
    this.storageDir = storageDir;
    this.storePath = path.join(storageDir, STORE_FILE_NAME);

    if (!fs.existsSync(this.storePath)) {
      return;
    }

    const text = fs.readFileSync(this.storePath, "utf8");
    const parsed = JSON.parse(text) as Partial<WorkflowStoreFile>;

    if (
      !parsed ||
      parsed.version !== STORE_VERSION ||
      typeof parsed.orders !== "object" ||
      parsed.orders === null ||
      Array.isArray(parsed.orders)
    ) {
      throw new Error("Workflow progress store file is not valid.");
    }

    for (const [orderId, progress] of Object.entries(parsed.orders)) {
      if (isWorkflowProgress(progress) && progress.order_id === orderId) {
        this.records.set(orderId, progress);
      } else throw new Error("Invalid workflow record");
    }
  }

  get(orderId: string): WorkflowProgress {
    const existing = this.records.get(orderId);
    if (existing) {
      return structuredClone(existing);
    }

    return {
      order_id: orderId,
      steps: {},
      updated_at: new Date().toISOString(),
    };
  }

  needsReconciliation() {
    return [...this.records.values()].some(
      ({ steps }) => steps.report_pending && !steps.change_live_reported && !steps.report_rejected,
    );
  }

  hasStep(orderId: string, step: string): boolean {
    return Boolean(this.records.get(orderId)?.steps[step]);
  }

  markStep(
    orderId: string,
    step: string,
    patch: Partial<Omit<WorkflowProgress, "order_id" | "steps" | "updated_at">> = {},
  ): WorkflowProgress {
    const existing = this.records.get(orderId) ?? this.get(orderId);
    existing.steps[step] = new Date().toISOString();
    Object.assign(existing, patch);
    existing.updated_at = new Date().toISOString();
    this.records.set(orderId, existing);
    this.persist();
    return structuredClone(existing);
  }

  private persist(): void {
    fs.mkdirSync(this.storageDir, { recursive: true });
    const orders: Record<string, WorkflowProgress> = {};
    for (const [orderId, progress] of this.records) {
      orders[orderId] = progress;
    }

    const store: WorkflowStoreFile = {
      version: STORE_VERSION,
      orders,
    };
    const text = JSON.stringify(store, null, 2);
    const tempPath = `${this.storePath}.${process.pid}.tmp`;
    fs.writeFileSync(tempPath, text, { mode: 0o600 });
    fs.renameSync(tempPath, this.storePath);
  }
}

function roleQuestion(role: string | undefined): string {
  const lower = (role ?? "").toLowerCase();
  if (/(finance|payment|account|billing)/.test(lower)) {
    return "What are the approval limit, fee rules and refund caps for this request?";
  }
  if (/(support|operations|customer|service)/.test(lower)) {
    return "What return rules, exceptions, success measures and handoff rules should the app use?";
  }
  if (/(it|tech|system|engineer|data)/.test(lower)) {
    return "What systems, errors, approvals and retries should the app use?";
  }
  return "What rules, exceptions and approval limits should the app use for this request?";
}

function discoveryQuestions(
  people: WorldView["people"],
): Array<{ step: string; personaId: string; question: string }> {
  const known: Record<string, string> = {
    rosa: "What does success mean for the refund desk?",
    tomas: "What are the approval limit and fee rules?",
    ivy: "What are the return rules and reply style?",
    sam: "What systems, errors and approvals should we handle?",
  };

  const result: Array<{
    step: string;
    personaId: string;
    question: string;
  }> = [];

  for (const person of people ?? []) {
    if (result.length >= MAX_QUESTIONS) {
      break;
    }
    if (!person || typeof person.id !== "string" || person.id.trim().length === 0) {
      continue;
    }
    const personaId = person.id.trim();
    const question = (known[personaId] ?? roleQuestion(person.role)).slice(0, 500);
    result.push({
      step: `ask:${personaId}`,
      personaId,
      question,
    });
  }

  return result;
}

function releaseRecord(product_id: string, version: string) {
  return {
    product_id,
    version,
    notes: "Prebuilt Halden policy configuration. No generated artifacts or independent examiner.",
  };
}

function assertBuildComplete(
  result: WorldBuildCompleteResult,
  orderId: string,
  productId: string,
  version: string,
): void {
  if (
    !result ||
    result.order_id !== orderId ||
    (result.product_id !== undefined && result.product_id !== productId) ||
    result.version !== version
  ) {
    throw new Error("mark_build_complete did not confirm the release.");
  }
}

function assertChangeLive(result: WorldChangeLiveResult, orderId: string, version: string): void {
  if (!result || result.order_id !== orderId || result.version !== version) {
    throw new Error("report_change_live did not confirm the live version.");
  }
}

/**
 * Production order processor.
 *
 * It uses the Factory credentials in each order to call view, ask_person,
 * practice_reset, mark_build_complete and report_change_live. It registers
 * each built version in the persistent product registry and records completed
 * steps so a restart does not repeat them.
 */
export function createProductionOrderProcessor(
  options: ProductionOrderProcessorOptions,
): OrderProcessor {
  const products = options.products ?? new LiveProductStore({ storageDir: options.storageDir });
  const workflow = options.workflowStore ?? new ProductionWorkflowStore(options.storageDir);

  return async (order, context) => {
    const { updateStatus } = context;
    const factory = new WorldClient(order.world.mcp_url, order.world.factory_token);

    if (order.kind === "new_product") {
      await processNewProduct(order, updateStatus, factory, products, workflow);
      return;
    }

    await processChangeOrder(order, updateStatus, factory, products, workflow);
  };
}

async function discover(
  order: OrderInput,
  factory: WorldClient,
  workflow: ProductionWorkflowStore,
): Promise<void> {
  if (workflow.hasStep(order.order_id, "discovery")) {
    return;
  }

  let progress = workflow.get(order.order_id);
  let view = progress.view;

  if (!workflow.hasStep(order.order_id, "view")) {
    view = await factory.view<WorldView>();
    if (!Array.isArray(view.people)) throw new Error("Invalid world view");
    progress = workflow.markStep(order.order_id, "view", { view });
  }

  const answers = { ...(progress.answers ?? {}) };

  for (const item of discoveryQuestions(view?.people)) {
    if (workflow.hasStep(order.order_id, item.step)) {
      continue;
    }
    const reply = await factory.askPerson<{ reply?: string }>(item.personaId, item.question);
    answers[item.step] = typeof reply?.reply === "string" ? reply.reply : "";
    progress = workflow.markStep(order.order_id, item.step, { answers });
  }

  workflow.markStep(order.order_id, "discovery", {
    view,
    answers,
  });
}

async function processNewProduct(
  order: InputNewProduct,
  updateStatus: OrderProcessorContext["updateStatus"],
  factory: WorldClient,
  products: LiveProductStore,
  workflow: ProductionWorkflowStore,
): Promise<void> {
  const productId = order.product_id ?? order.order_id;

  updateStatus({
    state: "discovering",
    stage: "analyse",
    note: "Asking the client's people questions.",
  });

  await discover(order, factory, workflow);

  updateStatus({
    state: "building",
    stage: "implement",
    note: "Configuring the prebuilt Halden application.",
  });

  let progress = workflow.get(order.order_id);
  const version = progress.version ?? "1.0.0";
  const policy = progress.policy ?? createBasePolicy();
  validatePolicyConfig(policy);

  products.registerVersion(productId, version, policy);
  progress = workflow.markStep(order.order_id, "version_registered", {
    product_id: productId,
    version,
    policy,
  });

  updateStatus({
    state: "testing",
    stage: "evaluate",
    note: "Validated configuration. Resetting practice services.",
  });

  if (!workflow.hasStep(order.order_id, "practice_reset")) {
    await factory.call("practice_reset", {});
    workflow.markStep(order.order_id, "practice_reset");
  }

  updateStatus({
    state: "deploying",
    stage: "deploy",
    note: `Deploying version ${version}.`,
  });

  // The shift may deliver traffic before the acknowledgement reaches us.
  products.activateVersion(productId, version);
  if (!workflow.hasStep(order.order_id, "build_complete")) {
    const release = releaseRecord(productId, version);
    const result = await factory.call<WorldBuildCompleteResult>("mark_build_complete", {
      order_id: order.order_id,
      release,
    });
    assertBuildComplete(result, order.order_id, productId, version);
    progress = workflow.markStep(order.order_id, "build_complete", {
      product_id: productId,
      version,
      policy,
      release,
    });
  }

  if (!workflow.hasStep(order.order_id, "live_activated")) {
    workflow.markStep(order.order_id, "live_activated", {
      product_id: productId,
      version,
    });
  }

  updateStatus({
    state: "live",
    stage: "deploy",
    release: version,
    note: `Released version ${version}.`,
  });
  void progress;
}

type InputNewProduct = Extract<OrderInput, { kind: "new_product" }>;
type InputChange = Extract<OrderInput, { kind: "change" }>;

async function processChangeOrder(
  order: InputChange,
  updateStatus: OrderProcessorContext["updateStatus"],
  factory: WorldClient,
  products: LiveProductStore,
  workflow: ProductionWorkflowStore,
): Promise<void> {
  const productId = order.product_id;
  const liveBefore = products.getLiveVersion(productId);

  if (!liveBefore) {
    throw new Error(`No live version is available for product ${productId}.`);
  }

  const currentPolicy =
    products.getVersionConfig(productId, liveBefore)?.policy ?? createBasePolicy();

  updateStatus({
    state: "discovering",
    stage: "analyse",
    note: `Reviewing the change order. Version ${liveBefore} stays live.`,
  });

  // Change requests carry their policy delta. Avoid repeating the full
  // new-product interview before reporting a time-sensitive live change.
  if (order.request_text.trim().length === 0) {
    throw new Error("Change order needs request_text before a version can be built.");
  }

  let progress = workflow.get(order.order_id);
  const version = progress.version ?? products.nextVersion(productId);
  const policy =
    progress.policy ?? deriveChangePolicy(currentPolicy, order.request_text, order.virtual_now);
  validatePolicyConfig(policy);

  progress = workflow.markStep(order.order_id, "version_registered", {
    product_id: productId,
    version,
    policy,
    previous_version: progress.previous_version ?? liveBefore,
  });

  products.registerVersion(productId, version, policy);

  updateStatus({
    state: "building",
    stage: "implement",
    note: `Configuring version ${version}. Version ${liveBefore} stays live.`,
  });

  updateStatus({
    state: "testing",
    stage: "evaluate",
    note: `Validated configuration ${version}. Resetting practice services.`,
  });

  if (!workflow.hasStep(order.order_id, "practice_reset")) {
    await factory.call("practice_reset", {});
    workflow.markStep(order.order_id, "practice_reset");
  }

  updateStatus({
    state: "deploying",
    stage: "deploy",
    note: `Starting version ${version} as a policy configuration.`,
  });

  if (!workflow.hasStep(order.order_id, "change_live_reported")) {
    if (workflow.hasStep(order.order_id, "report_pending"))
      throw new Error("Unconfirmed change report requires reconciliation");
    workflow.markStep(order.order_id, "report_pending");
    products.activateVersion(productId, version);

    const release = releaseRecord(productId, version);
    const rollbackVersion = progress.previous_version ?? liveBefore;
    try {
      const result = await factory.call<WorldChangeLiveResult>("report_change_live", {
        order_id: order.order_id,
        version,
      });
      assertChangeLive(result, order.order_id, version);
    } catch (error) {
      if (
        error instanceof TemporaryFailure ||
        !(error instanceof WorldToolError) ||
        !["forbidden", "invalid_input", "build_not_complete", "http_403", "http_401"].includes(
          error.code,
        )
      ) {
        workflow.markStep(order.order_id, "report_uncertain");
        throw new Error("Change report uncertain. Reconcile before further changes.");
      }
      try {
        if (products.getLiveVersion(productId) === version) {
          products.activateVersion(productId, rollbackVersion);
        }
        workflow.markStep(order.order_id, "report_rejected");
      } catch {
        throw new Error("Rollback uncertain. Reconcile before further changes.");
      }

      if (error instanceof WorldToolError) {
        throw new Error(`report_change_live failed: ${error.message}`);
      }
      throw error;
    }

    progress = workflow.markStep(order.order_id, "change_live_reported", {
      product_id: productId,
      version,
      policy,
      previous_version: progress.previous_version ?? liveBefore,
      release,
    });
  } else {
    products.activateVersion(productId, version);
  }

  updateStatus({
    state: "live",
    stage: "deploy",
    release: version,
    note: `Version ${version} is live.`,
  });
  void progress;
}

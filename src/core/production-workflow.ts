import { Artifacts, build } from "../implementation/builder.js";
import type { LocalProfile } from "../verification/local-verifier.js";
import { ReleaseGate, type ExaminationConfig } from "../examination/gate.js";
import { discoverAndCompile, type Options } from "../discovery/engine.js";
import { sanitizer } from "../discovery/conversation-store.js";
import { ModelFailure } from "../models/provider.js";
import type { Mold } from "../mold/schema.js";
import { TemporaryFailure } from "./world-client.js";
import { pushReleaseToRemote } from "../publishing/sandbox-remote.js";
import fs from "node:fs";
import path from "node:path";

import type { OrderInput, OrderProcessor, OrderProcessorContext } from "../types/order.js";
import type { WorldBuildCompleteResult, WorldChangeLiveResult, WorldView } from "../types/world.js";
import { normalizeWorldView, WorldClient, WorldToolError } from "./world-client.js";
import {
  deriveAutonomousExamination,
  deriveAutonomousProfile,
} from "./autonomous-profile.js";
import {
  LiveProductStore,
  createBasePolicy,
  deriveChangePolicy,
  validatePolicyConfig,
  type PolicyConfig,
} from "./live-products.js";

const STORE_FILE_NAME = "workflow-progress.json";
const STORE_VERSION = 1;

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
  discovery?: Options;
  local?: LocalProfile;
  examination?: ExaminationConfig;
  factoryRelease?: boolean;
  allowInsecureLocalWorld?: boolean;
  requireTrustedProfile?: boolean;
  allowDiscoveryOnlyWithoutProfile?: boolean;
  /** Derive the executable contracts from the discovered mold when no operator profile exists. */
  autonomousBuild?: boolean;
  /** Publish the derived profile so the host can serve its released version. */
  onAutonomousProfile?: (local: LocalProfile) => void;
  /** Sandbox Git remote base URL (SIMHOURS_GIT_REMOTE). Each product is one repository under it. */
  gitRemote?: string;
  /** Local bare-repository root for a demo or test remote instead of an http remote. */
  gitLocalRoot?: string;
  signal?: AbortSignal;
};

function validateFactoryWorldTransport(mcpUrl: string, allowInsecureLocalWorld = false) {
  let endpoint: URL;
  try {
    endpoint = new URL(mcpUrl);
  } catch {
    throw new Error("Factory world calls blocked: invalid MCP endpoint.");
  }
  if (endpoint.username || endpoint.password || endpoint.hash)
    throw new Error("Factory world calls blocked: endpoint contains prohibited URL components.");
  if (endpoint.protocol === "https:") return;
  const loopback = ["localhost", "127.0.0.1", "::1", "[::1]"].includes(endpoint.hostname);
  if (allowInsecureLocalWorld && endpoint.protocol === "http:" && loopback) return;
  throw new Error("Factory world calls blocked: background world operations require HTTPS.");
}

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

// Only a tighter, explicitly confirmed approval limit is safely configurable.
// A generic candidate never switches an already live application.
export function compatiblePolicy(m: Mold) {
  const rule = m.rules[0];
  const match = rule?.action.match(/^The approval limit is \$(\d+)\.$/);
  if (
    m.client !== "Halden Trail" ||
    !m.completeness.ready ||
    m.parent ||
    m.rules.length !== 1 ||
    rule?.source !== "confirmed" ||
    rule.requirement.toLowerCase() !== "approval limit" ||
    !match ||
    Number(match[1]) > 250 ||
    m.specification.application.deliveries.some((d) => d.kind !== "ticket.created") ||
    m.specification.application.schedules.length ||
    m.services.some(
      (s) =>
        ![
          "helpdesk_get_ticket",
          "payments_get_order",
          "payments_refund_line",
          "teamchat_request_approval",
        ].includes(s.name),
    )
  )
    throw Error("Mold saved. Unsupported Halden requirements. No deployment.");
  return { ...createBasePolicy(), approvalLimit: Number(match[1]) };
}

function releaseRecord(product_id: string, version: string) {
  return {
    product_id,
    version,
    notes: "Prebuilt Halden policy configuration. No generated artifacts or independent examiner.",
  };
}

function genericReleaseRecord(
  product_id: string,
  version: string,
  remote?: { repoUrl: string; commit: string },
) {
  return {
    product_id,
    version,
    ...(remote ? { repo_url: remote.repoUrl, commit_sha: remote.commit } : {}),
    notes: "Validated executable application; local development verification and configured local holdout passed. External independent examination and hosting are not claimed.",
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
    const halden =
      order.client_name.trim() === "Halden Trail" && process.env.HALDEN_COMPAT !== "off";
    const generic = !halden || !!options.discovery || process.env.DISCOVERY_MODE === "model";
    // An unfamiliar client is built autonomously: the host derives its
    // executable contracts from the discovered mold, so no operator profile is
    // required. Explicitly injected providers remain available to deterministic
    // local workflows, and an operator profile still takes precedence.
    const autonomous = !halden && !options.local && options.autonomousBuild;
    if (
      !halden &&
      !options.local &&
      !autonomous &&
      options.requireTrustedProfile &&
      !options.allowDiscoveryOnlyWithoutProfile
    )
      throw Error("Generic production build blocked: trusted implementation profile is required.");
    if (!halden && !options.discovery?.provider)
      throw Error(
        options.local || autonomous
          ? "Generic production build blocked: a configured model provider is required."
          : "Generic production build blocked: trusted implementation profile and configured model provider are required.",
      );
    // Factory contract checks can supply a synthetic world URL. Never send
    // credentials or background mutations to a non-HTTPS external endpoint.
    // Loopback HTTP is available only through an explicit local-test option.
    validateFactoryWorldTransport(order.world.mcp_url, options.allowInsecureLocalWorld);
    const factory = new WorldClient(order.world.mcp_url, order.world.factory_token);
    let discoveredPolicy: PolicyConfig | undefined;
    if (generic) {
      const progress = (note: string) =>
        updateStatus({ state: "discovering", stage: "analyse", note });
      let result: Mold;
      try {
        const policy = options.local?.policy;
        result = await discoverAndCompile(order, options.storageDir, factory, {
          ...options.discovery,
          implementationContract: policy
            ? {
                requirements: structuredClone(policy.requirements),
                constraints: structuredClone(policy.constraints),
                deliveries: structuredClone(policy.deliveries),
                schedules: structuredClone(policy.schedules),
                approvals: structuredClone(policy.approvals),
                escalations: structuredClone(policy.escalations),
              }
            : options.discovery?.implementationContract,
          signal: AbortSignal.any(
            [options.signal, options.discovery?.signal].filter((s): s is AbortSignal => !!s),
          ),
          progress,
        });
      } catch (e) {
        const diagnostic = e instanceof Error
          ? String(sanitizer(order)(e.message)).replace(/\s+/g, " ").slice(0, 500)
          : "Unknown discovery error";
        throw Error(
          e instanceof ModelFailure
            ? e.message
            : `Discovery failed (${e instanceof Error ? e.name : "Error"}): ${diagnostic}`,
        );
      }
      workflow.markStep(order.order_id, "discovery");
      if (!halden) {
        if (!options.local && !autonomous && !options.allowDiscoveryOnlyWithoutProfile)
          throw Error("Generic production build blocked: trusted implementation profile is required.");
        if (!options.local && !autonomous)
          throw Error(
            "Discovery-only mode completed: discovery evidence and mold were saved; trusted implementation policy and examiner are required before executable planning, build, activation, or release.",
          );
        const local =
          options.local ?? deriveAutonomousProfile(result, order.world.mcp_url);
        if (!options.local) options.onAutonomousProfile?.(local);
        await build(options.storageDir, order, result, local, {
          ...options.discovery,
          signal: AbortSignal.any(
            [options.signal, options.discovery?.signal].filter((s): s is AbortSignal => !!s),
          ),
          progress: (note) => updateStatus({ state: "building", stage: "implement", note }),
        });
        if (!options.factoryRelease)
          throw Error(`Locally verified candidate ${result.version}. External deployment unavailable.`);
        await releaseGenericCandidate(
          options.storageDir,
          order,
          result,
          updateStatus,
          factory,
          workflow,
          local,
          options.examination,
          options.signal,
          options.gitRemote,
          options.gitLocalRoot,
        );
        return;
      }
      if (!result.completeness.ready || result.parent)
        throw Error("Unsupported Halden mold. No activation.");
      discoveredPolicy = compatiblePolicy(result);
    }
    if (order.kind === "new_product") {
      await processNewProduct(order, updateStatus, factory, products, workflow, discoveredPolicy);
      return;
    }

    await processChangeOrder(order, updateStatus, factory, products, workflow);
  };
}

async function releaseGenericCandidate(
  storageDir: string,
  order: OrderInput,
  mold: Mold,
  updateStatus: OrderProcessorContext["updateStatus"],
  factory: WorldClient,
  workflow: ProductionWorkflowStore,
  local: LocalProfile,
  configuredExamination: ExaminationConfig | undefined,
  signal?: AbortSignal,
  gitRemote?: string,
  gitLocalRoot?: string,
) {
  const expires = Date.parse(order.world.expires_at);
  const valid = () => !signal?.aborted && Number.isFinite(expires) && Date.now() < expires;
  const artifacts = new Artifacts(storageDir, order, local);
  const examination =
    configuredExamination ?? deriveAutonomousExamination((version) => artifacts.load(version));
  const gate = new ReleaseGate(artifacts, examination, valid, Date.now, expires);
  updateStatus({ state: "testing", stage: "evaluate", note: "Running independent local holdout examination." });
  if (!workflow.hasStep(order.order_id, "holdout_examined")) {
    const report = await gate.examine(mold.version);
    if (!report.assessment.passed || report.assessment.safetyFailure)
      throw Error("Holdout examination failed; no release was activated.");
    gate.qualify(mold.version);
    workflow.markStep(order.order_id, "holdout_examined", {
      product_id: mold.productId,
      version: mold.version,
      previous_version: mold.parent ?? undefined,
      release: genericReleaseRecord(mold.productId, mold.version),
    });
    workflow.markStep(order.order_id, "release_eligible", {
      product_id: mold.productId,
      version: mold.version,
      release: genericReleaseRecord(mold.productId, mold.version),
    });
  } else {
    const report = await gate.examine(mold.version);
    if (!report.assessment.passed || report.assessment.safetyFailure)
      throw Error("Persisted holdout examination is no longer valid.");
    gate.qualify(mold.version);
  }
  // The sandbox gives one plain Git remote and no GitHub API. Each release is
  // pushed there before the world is told the build is complete, so the commit
  // in the release record is the commit the remote holds.
  let remote: { repoUrl: string; commit: string } | undefined;
  if (gitRemote) {
    const saved = workflow.get(order.order_id).release;
    if (workflow.hasStep(order.order_id, "git_published") && saved?.repo_url && saved.commit_sha)
      remote = { repoUrl: saved.repo_url, commit: saved.commit_sha };
    else {
      if (!valid()) throw Error("Run expired before the Git push.");
      updateStatus({
        state: "deploying",
        stage: "deploy",
        note: `Pushing examined version ${mold.version} to the product Git remote.`,
      });
      remote = await pushReleaseToRemote({
        artifacts,
        gate,
        version: mold.version,
        remoteBase: gitRemote,
        token: process.env.SIMHOURS_GIT_TOKEN?.trim() || undefined,
        localRoot: gitLocalRoot,
        valid,
      });
      workflow.markStep(order.order_id, "git_published", {
        product_id: mold.productId,
        version: mold.version,
        release: genericReleaseRecord(mold.productId, mold.version, remote),
      });
    }
  }
  if (!valid()) throw Error("Run expired before Factory release.");

  updateStatus({ state: "testing", stage: "evaluate", note: "Resetting Factory practice services." });
  if (!workflow.hasStep(order.order_id, "practice_reset")) {
    await factory.call("practice_reset", {});
    workflow.markStep(order.order_id, "practice_reset");
  }

  const expected = mold.parent ?? null;
  if (mold.parent) {
    if (
      workflow.hasStep(order.order_id, "report_pending") &&
      !workflow.hasStep(order.order_id, "change_live_reported")
    )
      throw Error("Unconfirmed release requires reconciliation; previous active version is preserved.");
    if (!workflow.hasStep(order.order_id, "change_live_reported")) {
      if (!valid()) throw Error("Run expired before reporting the change.");
      updateStatus({ state: "deploying", stage: "deploy", note: `Reporting examined version ${mold.version}.` });
      workflow.markStep(order.order_id, "report_pending", { previous_version: mold.parent });
      try {
        const result = await factory.call<WorldChangeLiveResult>("report_change_live", {
          order_id: order.order_id,
          version: mold.version,
        });
        assertChangeLive(result, order.order_id, mold.version);
      } catch (error) {
        if (error instanceof TemporaryFailure || !(error instanceof WorldToolError) ||
          !["forbidden", "invalid_input", "build_not_complete", "http_403", "http_401"].includes(error.code))
          throw Error("Change release outcome uncertain. Reconcile before retrying.");
        workflow.markStep(order.order_id, "release_rejected");
        throw Error(`report_change_live failed: ${error.message}`);
      }
      workflow.markStep(order.order_id, "change_live_reported", {
        product_id: mold.productId,
        version: mold.version,
        release: genericReleaseRecord(mold.productId, mold.version, remote),
      });
    }
    if (artifacts.active() !== mold.version)
      artifacts.activate(mold.version, expected, gate.readEligible(mold.version).fingerprint);
  } else {
    updateStatus({ state: "deploying", stage: "deploy", note: `Releasing examined version ${mold.version}.` });
    // Activate before the Factory transition so deliveries arriving as the
    // release acknowledgement is returned can resolve the exact candidate.
    if (artifacts.active() !== mold.version)
      artifacts.activate(mold.version, expected, gate.readEligible(mold.version).fingerprint);
    if (!workflow.hasStep(order.order_id, "build_complete")) {
      if (workflow.hasStep(order.order_id, "build_complete_pending"))
        throw Error("Build release outcome uncertain; reconcile before retrying.");
      workflow.markStep(order.order_id, "build_complete_pending");
      if (!valid()) throw Error("Run expired before Factory build completion.");
      const result = await factory.call<WorldBuildCompleteResult>("mark_build_complete", {
        order_id: order.order_id,
        release: genericReleaseRecord(mold.productId, mold.version, remote),
      });
      assertBuildComplete(result, order.order_id, mold.productId, mold.version);
      workflow.markStep(order.order_id, "build_complete", {
        product_id: mold.productId,
        version: mold.version,
        release: genericReleaseRecord(mold.productId, mold.version, remote),
      });
    }
  }
  workflow.markStep(order.order_id, "live_activated", { product_id: mold.productId, version: mold.version });
  updateStatus({
    state: "live",
    stage: "deploy",
    release: mold.version,
    note: `Factory accepted executable version ${mold.version}; local examination passed. No external certification or hosting is claimed.`,
  });
}

async function legacyHaldenInterview(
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
    view = normalizeWorldView(sanitizer(order)(await factory.view<WorldView>())) as WorldView;
    if (!Array.isArray(view.people)) throw new Error("Invalid world view");
    progress = workflow.markStep(order.order_id, "view", { view });
  }

  const answers = { ...(progress.answers ?? {}) };

  for (const person of (view?.people ?? []).slice(0, 12)) {
    const item = {
      personaId: person.id,
      step: "ask:" + person.id,
      question: "Which requirements and exceptions matter for your role in this returns desk?",
    };
    if (workflow.hasStep(order.order_id, item.step)) {
      continue;
    }
    workflow.markStep(order.order_id, item.step);
    const reply = await factory.askPerson<{ reply?: string }>(item.personaId, item.question);
    answers[item.step] =
      typeof reply?.reply === "string" ? String(sanitizer(order)(reply.reply)) : "";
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
  discoveredPolicy?: PolicyConfig,
): Promise<void> {
  const productId = order.product_id ?? order.order_id;

  updateStatus({
    state: "discovering",
    stage: "analyse",
    note: discoveredPolicy ? "Using validated approval configuration." : "Legacy Halden interview.",
  });

  if (!discoveredPolicy) await legacyHaldenInterview(order, factory, workflow);

  updateStatus({
    state: "building",
    stage: "implement",
    note: "Configuring the prebuilt Halden application.",
  });

  let progress = workflow.get(order.order_id);
  const version = progress.version ?? "1.0.0";
  const policy = progress.policy ?? discoveredPolicy ?? createBasePolicy();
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
    note: discoveredPolicy
      ? `Prebuilt Halden ${version} with confirmed approval limit. Other requirements unverified.`
      : `Legacy Halden compatibility ${version} is live.`,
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
    note: `Prebuilt Halden configuration ${version} is live.`,
  });
  void progress;
}

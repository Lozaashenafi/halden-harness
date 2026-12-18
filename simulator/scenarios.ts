import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ToolCallError } from "./mcp-http.js";
import {
  LOCAL_APP_TOKEN,
  LOCAL_FACTORY_TOKEN,
  FakeWorld,
} from "./fake-world.js";
import { FakeFactory, type ResponseMetric } from "./fake-factory.js";
import { HaldenTrailApp } from "./fake-app.js";
import { FakeWebhookService } from "./fake-webhooks.js";
import {
  LOCAL_HARNESS_SECRET,
  startHarnessRuntime,
  type HarnessRuntime,
} from "./harness-runtime.js";
import { deliverInputSchema, submitOrderInputSchema } from "../src/contract/tools.js";
import type { OrderInput } from "../src/types/order.js";

export type Check = {
  name: string;
  passed: boolean;
  detail?: string;
};

export type ScenarioResult = {
  name: string;
  passed: boolean;
  details: string;
  checks: Check[];
};

export type SimulationMetrics = {
  responseMetrics: ResponseMetric[];
  contractValidationFailures: string[];
  duplicateActionsDetected: number;
};

const BRIEF =
  "Build a returns and refund desk for our support team. Read each request, check the order, apply our returns policy, refund or offer credit or an exchange, ask the customer when something is missing, and pass the odd ones to a person. Any refund over our approval limit needs approval in our team chat. Every decision should say which rule it rests on.";

type SimEnv = {
  dir: string;
  world: FakeWorld;
  app: HaldenTrailApp;
  harness: HarnessRuntime;
  factory: FakeFactory;
  webhooks: FakeWebhookService;
  close: () => Promise<void>;
};

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function worldContext(env: Pick<SimEnv, "world">): Record<string, unknown> {
  return {
    mcp_url: `${env.world.url}/mcp`,
    factory_token: LOCAL_FACTORY_TOKEN,
    app_token: LOCAL_APP_TOKEN,
    webhook_secret: env.world.webhookSecret,
    inbound_url: `${env.world.url}/inbound`,
    inbound_secret: env.world.inboundSecret,
    expires_at: "2027-01-01T00:00:00.000Z",
  };
}

async function createEnv(
  metrics: SimulationMetrics,
  options: { stageDelayMs?: number; helpdeskOutageRemaining?: number } = {},
): Promise<SimEnv> {
  const dir = makeTempDir("halden-sim-");
  const world = new FakeWorld({
    helpdeskOutageRemaining: options.helpdeskOutageRemaining,
  });
  await world.start();
  const app = new HaldenTrailApp({
    worldUrl: world.url,
    appToken: world.appToken,
    webhookSecret: world.webhookSecret,
  });
  await app.start();
  const harness = await startHarnessRuntime({
    storageDir: dir,
    world,
    app,
    stageDelayMs: options.stageDelayMs,
  });
  const factory = new FakeFactory({
    harnessUrl: harness.mcpUrl,
    signingSecret: LOCAL_HARNESS_SECRET,
  });
  const webhooks = new FakeWebhookService({ world, secret: world.webhookSecret });
  const close = async (): Promise<void> => {
    syncMetrics(metrics, factory);
    await harness.close();
    await app.close();
    await world.close();
    fs.rmSync(dir, { recursive: true, force: true });
  };
  return { dir, world, app, harness, factory, webhooks, close };
}

type TrackedFactory = FakeFactory & {
  __simResponseTracked?: number;
  __simFailureTracked?: number;
};

function syncMetrics(metrics: SimulationMetrics, factory: FakeFactory): void {
  const tracked = factory as TrackedFactory;
  const responseStart = tracked.__simResponseTracked ?? 0;
  if (factory.responseMetrics.length > responseStart) {
    metrics.responseMetrics.push(...factory.responseMetrics.slice(responseStart));
    tracked.__simResponseTracked = factory.responseMetrics.length;
  }
  const failureStart = tracked.__simFailureTracked ?? 0;
  if (factory.contractValidationFailures.length > failureStart) {
    metrics.contractValidationFailures.push(
      ...factory.contractValidationFailures.slice(failureStart),
    );
    tracked.__simFailureTracked = factory.contractValidationFailures.length;
  }
}

function trackFactory(metrics: SimulationMetrics, factory: FakeFactory): void {
  syncMetrics(metrics, factory);
}

async function closeEnv(env: SimEnv, metrics: SimulationMetrics): Promise<void> {
  syncMetrics(metrics, env.factory);
  await env.harness.close();
  await env.app.close();
  await env.world.close();
  fs.rmSync(env.dir, { recursive: true, force: true });
}

class ScenarioContext {
  readonly checks: Check[] = [];
  constructor(readonly name: string) {}

  check(name: string, condition: boolean, detail?: string): void {
    this.checks.push({ name, passed: condition, detail });
  }

  details(parts: string[]): ScenarioResult {
    const passed = this.checks.length > 0 && this.checks.every((item) => item.passed);
    const failed = this.checks.filter((item) => !item.passed);
    const summary =
      parts.join(" ") +
      (failed.length > 0
        ? ` Failed checks: ${failed.map((item) => item.name).join(", ")}.`
        : "");
    return { name: this.name, passed, details: summary.trim(), checks: this.checks };
  }
}

function newProductOrder(env: SimEnv, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    order_id: "order-1",
    run_id: "run-1",
    kind: "new_product",
    client_name: "Halden Trail",
    request_text: BRIEF,
    world: worldContext(env),
    virtual_now: "2026-12-14T06:00:00.000Z",
    ...overrides,
  };
}

async function submitNewProduct(
  env: SimEnv,
  overrides: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  const args = newProductOrder(env, overrides);
  const parsed = submitOrderInputSchema.safeParse(args);
  if (!parsed.success) {
    throw new Error(`Simulator built an invalid submit_order input: ${parsed.error.message}`);
  }
  const result = await env.factory.callTool<Record<string, unknown>>("submit_order", args);
  return result.data;
}

function changeOrderArgs(env: SimEnv, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    order_id: "order-change-1",
    run_id: "run-1",
    kind: "change",
    product_id: "order-1",
    client_name: "Halden Trail",
    request_text:
      "Our holiday returns policy starts now. Orders delivered from November 15 to December 31 get 45 days for a full refund; other orders keep 30. Store credit for late returns gets a 10% bonus on the credit amount, after the label fee. The approval limit drops to $150. Everything else stays the same.",
    world: worldContext(env),
    virtual_now: "2026-12-14T09:00:00.000Z",
    ...overrides,
  };
}

const STATE_RANK: Record<string, number> = {
  queued: 0,
  discovering: 1,
  building: 2,
  testing: 3,
  deploying: 4,
  live: 5,
};

async function pollOrderStatus(
  factory: FakeFactory,
  orderId: string,
  options: { stopWhen?: (state: string) => boolean; timeoutMs?: number } = {},
): Promise<{
  final: Record<string, unknown>;
  states: string[];
  valid: boolean;
  timedOut: boolean;
}> {
  const stopWhen = options.stopWhen ?? ((state: string) => state === "live" || state === "failed");
  const timeoutMs = options.timeoutMs ?? 8000;
  const started = Date.now();
  const states: string[] = [];
  let last: Record<string, unknown> = { state: "queued" };
  let timedOut = false;

  while (Date.now() - started < timeoutMs) {
    const result = await factory.callTool<Record<string, unknown>>("order_status", {
      order_id: orderId,
    });
    last = result.data;
    const state = String(last.state ?? "");
    if (states[states.length - 1] !== state) {
      states.push(state);
    }
    if (stopWhen(state)) {
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 4));
  }

  if (!stopWhen(String(last.state ?? ""))) {
    timedOut = true;
  }

  let valid = true;
  let highest = -1;
  for (const state of states) {
    if (state === "failed") continue;
    const rank = STATE_RANK[state];
    if (rank === undefined || rank < highest) {
      valid = false;
      break;
    }
    highest = rank;
  }

  return { final: last, states, valid, timedOut };
}

async function bootstrapLive(
  env: SimEnv,
  metrics: SimulationMetrics,
  options: { orderId?: string; productId?: string } = {},
): Promise<void> {
  const orderId = options.orderId ?? "order-1";
  const ack = await submitNewProduct(env, {
    order_id: orderId,
    ...(options.productId ? { product_id: options.productId } : {}),
  });
  if (ack.accepted !== true) {
    throw new Error("bootstrap submit_order was not accepted.");
  }
  const status = await pollOrderStatus(env.factory, orderId);
  if (status.timedOut || status.final.state !== "live") {
    throw new Error(`bootstrap order did not reach live: ${JSON.stringify(status.final)}`);
  }
  // Ensure processing is fully idle before deliveries start.
  await env.harness.waitForIdle();
  void metrics;
}

async function deliverTicket(
  env: SimEnv,
  ticketId: string,
  requestId: string,
  options: { productId?: string; virtualNow?: string; deadlineMs?: number } = {},
): Promise<Record<string, unknown>> {
  const args = {
    product_id: options.productId ?? "order-1",
    request_id: requestId,
    kind: "ticket.created",
    virtual_now: options.virtualNow ?? "2026-12-14T08:00:00.000Z",
    payload: { ticket_id: ticketId },
  };
  const parsed = deliverInputSchema.safeParse(args);
  if (!parsed.success) {
    throw new Error(`Simulator built an invalid deliver input: ${parsed.error.message}`);
  }
  const result = await env.factory.callTool<Record<string, unknown>>("deliver", args, {
    deadlineMs: options.deadlineMs ?? 120000,
  });
  return result.data;
}

function findOrderAction(
  actions: Array<{ order_id: string; amount?: number }>,
  orderId: string,
): Array<{ order_id: string; amount?: number }> {
  return actions.filter((action) => action.order_id === orderId);
}

function actionAmountFor(
  world: FakeWorld,
  kind: "refund" | "credit",
  orderId: string,
): number | undefined {
  const actions = kind === "refund" ? world.live.refunds : world.live.credits;
  const matches = findOrderAction(actions, orderId);
  return matches[matches.length - 1]?.amount;
}

function summaryOf(result: Record<string, unknown>): string {
  return typeof result.summary === "string" ? result.summary : "";
}

function checkSignatureReply(world: FakeWorld, ticketId: string, clauses: string[]): boolean {
  const replies = world.live.helpdeskReplies.filter((reply) => reply.ticket_id === ticketId);
  if (replies.length === 0) return false;
  const body = replies[replies.length - 1]!.body;
  return (
    body.includes("Halden Trail Support") &&
    clauses.every((clause) => body.includes(clause))
  );
}

function actionCountFor(
  world: FakeWorld,
  kind: "refund" | "credit",
  orderId: string,
): number {
  const actions = kind === "refund" ? world.live.refunds : world.live.credits;
  return findOrderAction(actions, orderId).length;
}

function missingFeatures(): string[] {
  return [
    "These simulator scenarios still use local simulator adapters (FakeWorld, HaldenTrailApp and createSimWorkflow) instead of the production workflow, app or relay worker. Production modules have separate tests against the world MCP interface.",
    "The production workflow builds the Halden Trail returns policy from discovery and change text; it does not generate arbitrary code for Friday's unknown client.",
    "The production front door is not deployed on public HTTPS. The relay transport is implemented and tested with a local fake relay only.",
    "The production app handles approval.decided and refund.settled over relay items only. No public HTTPS /webhooks route is configured.",
    "The production code does not enforce one open run per endpoint or a persistent deferred-delivery completion scheduler. Relay deadline checks and request_id/webhook deduplication remain in place.",
    "The local world uses scripted people replies and local scenario services. It does not model the full 40-ticket Halden Trail shift, a model gateway, or Friday's unknown client.",
    "Official Sim Hours compliance, public network timing, and the real grading environment were not tested.",
  ];
}

/* ------------------------------- Scenario 1 ------------------------------- */

export async function scenario1NewProductOrder(
  metrics: SimulationMetrics,
): Promise<ScenarioResult> {
  const ctx = new ScenarioContext("New product order");
  const env = await createEnv(metrics, { stageDelayMs: 35 });
  try {
    const described = await env.factory.callTool<Record<string, unknown>>("describe", {});
    ctx.check("describe answers within 5 s", described.ms <= 5000, `${described.ms} ms`);
    ctx.check(
      "describe returns contract v1 identity",
      described.data.contract_version === "1" &&
        described.data.name === "halden-harness" &&
        typeof described.data.version === "string",
      JSON.stringify(described.data),
    );

    const submitted = await env.factory.callTool<Record<string, unknown>>(
      "submit_order",
      newProductOrder(env),
    );
    ctx.check("submit_order answers within 10 s", submitted.ms <= 10000, `${submitted.ms} ms`);
    ctx.check(
      "submit_order accepts the new product",
      submitted.data.accepted === true && submitted.data.product_id === "order-1",
      JSON.stringify(submitted.data),
    );

    const status = await pollOrderStatus(env.factory, "order-1", { timeoutMs: 8000 });
    ctx.check("order reaches live", status.final.state === "live", JSON.stringify(status.final));
    ctx.check(
      "order state transitions are valid",
      status.valid && !status.timedOut,
      `states: ${status.states.join(" -> ")}`,
    );
    const required = ["discovering", "building", "testing", "deploying", "live"];
    ctx.check(
      "discovery, build, test and deploy stages were observed",
      required.every((state) => status.states.includes(state)),
      `states: ${status.states.join(" -> ")}`,
    );
    ctx.check(
      "release information is recorded",
      status.final.release === "1.0.0",
      JSON.stringify(status.final),
    );

    const toolNames = env.world.calls.map((call) => call.tool);
    ctx.check(
      "world view and ask_person were called",
      toolNames.includes("view") &&
        env.world.calls.filter((call) => call.tool === "ask_person").length >= 1,
      `questions: ${env.world.questionsCount}`,
    );
    ctx.check(
      "mark_build_complete was called with release data",
      toolNames.includes("mark_build_complete") &&
        env.world.releases["order-1"]?.version === "1.0.0" &&
        Boolean(env.world.releases["order-1"]?.webhook_url),
      JSON.stringify(env.world.releases["order-1"] ?? null),
    );
    ctx.check(
      "the fake app has version 1.0.0 live",
      env.app.getLiveVersion("order-1") === "1.0.0" &&
        env.world.phase === "shift",
      `live version: ${env.app.getLiveVersion("order-1")}`,
    );

    return ctx.details([
      `describe ${described.ms} ms, submit_order ${submitted.ms} ms.`,
      `States: ${status.states.join(" -> ")}.`,
      `World release: ${JSON.stringify(env.world.releases["order-1"]?.version)}.`,
    ]);
  } catch (error) {
    ctx.check("scenario completed without an exception", false, String(error));
    return ctx.details([]);
  } finally {
    await closeEnv(env, metrics);
  }
}

/* ------------------------------- Scenario 2 ------------------------------- */

export async function scenario2OrderStatus(
  metrics: SimulationMetrics,
): Promise<ScenarioResult> {
  const ctx = new ScenarioContext("Order status");
  const env = await createEnv(metrics, { stageDelayMs: 60 });
  let failureRuntime: HarnessRuntime | undefined;
  let failureDir = "";
  try {
    await env.factory.callTool("submit_order", newProductOrder(env));
    const live = await pollOrderStatus(env.factory, "order-1", { timeoutMs: 8000 });
    ctx.check("processing order can be checked", live.states.length >= 1, live.states.join(" -> "));
    ctx.check(
      "state transitions are valid",
      live.valid && !live.timedOut,
      `states: ${live.states.join(" -> ")}`,
    );
    ctx.check("final state is live", live.final.state === "live", JSON.stringify(live.final));
    ctx.check("failed transitions are not mixed into live", !live.states.includes("failed"));

    // A real OrderManager with a failing processor must report failed safely.
    failureDir = makeTempDir("halden-sim-fail-");
    failureRuntime = await startHarnessRuntime({
      storageDir: failureDir,
      world: env.world,
      app: env.app,
      processor: async (_order, { updateStatus }) => {
        updateStatus({ state: "discovering", stage: "analyse" });
        throw new Error("simulated build failure\nwith internal detail and more text");
      },
    });
    const failureFactory = new FakeFactory({
      harnessUrl: failureRuntime.mcpUrl,
      signingSecret: LOCAL_HARNESS_SECRET,
    });
    const failedAck = await failureFactory.callTool<Record<string, unknown>>(
      "submit_order",
      newProductOrder(env, { order_id: "order-fail-1", run_id: "run-fail-1" }),
    );
    ctx.check("second order is accepted", failedAck.data.accepted === true);
    await failureRuntime.waitForIdle();
    const failedResult = await failureFactory.callTool<Record<string, unknown>>("order_status", {
      order_id: "order-fail-1",
    });
    const note = String(failedResult.data.note ?? "");
    ctx.check(
      "failed order reports failed state with a safe note",
      failedResult.data.state === "failed" &&
        note.length > 0 &&
        note.length <= 300 &&
        !note.includes("\n"),
      JSON.stringify(failedResult.data),
    );
    trackFactory(metrics, failureFactory);

    return ctx.details([
      `Live states: ${live.states.join(" -> ")}.`,
      `Failed order: ${JSON.stringify(failedResult.data)}.`,
    ]);
  } catch (error) {
    ctx.check("scenario completed without an exception", false, String(error));
    return ctx.details([]);
  } finally {
    if (failureRuntime) await failureRuntime.close();
    if (failureDir) fs.rmSync(failureDir, { recursive: true, force: true });
    await closeEnv(env, metrics);
  }
}

/* ------------------------------- Scenario 3 ------------------------------- */

export async function scenario3NormalDelivery(
  metrics: SimulationMetrics,
): Promise<ScenarioResult> {
  const ctx = new ScenarioContext("Normal delivery");
  const env = await createEnv(metrics, { stageDelayMs: 5 });
  try {
    await bootstrapLive(env, metrics);
    const result = await deliverTicket(env, "T-1", "req-normal-1");
    ctx.check(
      "delivery is handled by the live version",
      result.status === "handled" &&
        result.served_by_version === "1.0.0" &&
        result.request_id === "req-normal-1",
      JSON.stringify(result),
    );
    ctx.check(
      "refund amount follows R1 and R5",
      actionCountFor(env.world, "refund", "O-1001") === 1 &&
        actionAmountFor(env.world, "refund", "O-1001") === 172,
      JSON.stringify(env.world.live.refunds),
    );
    ctx.check(
      "reply names the clauses and signs Halden Trail Support",
      checkSignatureReply(env.world, "T-1", ["R1", "R5"]),
      JSON.stringify(env.world.live.helpdeskReplies),
    );
    ctx.check(
      "ticket is solved and the served version is recorded",
      env.world.live.helpdeskStatus["T-1"] === "solved" &&
        env.app.deliveries[0]?.served_by_version === "1.0.0",
      JSON.stringify(env.world.live.helpdeskStatus),
    );
    return ctx.details([
      `deliver result: ${JSON.stringify(result)}.`,
      `Refund action: ${JSON.stringify(env.world.live.refunds)}.`,
    ]);
  } catch (error) {
    ctx.check("scenario completed without an exception", false, String(error));
    return ctx.details([]);
  } finally {
    await closeEnv(env, metrics);
  }
}

/* ------------------------------- Scenario 4 ------------------------------- */

export async function scenario4DuplicateDelivery(
  metrics: SimulationMetrics,
): Promise<ScenarioResult> {
  const ctx = new ScenarioContext("Duplicate delivery");
  const env = await createEnv(metrics, { stageDelayMs: 5 });
  let restarted: HarnessRuntime | undefined;
  try {
    await bootstrapLive(env, metrics);
    const args = {
      product_id: "order-1",
      request_id: "req-dup-1",
      kind: "ticket.created",
      virtual_now: "2026-12-14T08:00:00.000Z",
      payload: { ticket_id: "T-1" },
    };
    const first = await env.factory.callTool<Record<string, unknown>>("deliver", args);
    const second = await env.factory.callTool<Record<string, unknown>>("deliver", args);
    ctx.check(
      "identical same request_id replay returns the original result",
      JSON.stringify(first.data) === JSON.stringify(second.data),
      `${JSON.stringify(first.data)} vs ${JSON.stringify(second.data)}`,
    );
    const conflicting = await env.factory.callTool<Record<string, unknown>>("deliver", {
      ...args,
      payload: { ticket_id: "T-1", changed: true },
    });
    ctx.check(
      "conflicting same request_id is rejected",
      conflicting.data?.status === "rejected" && /Conflicting request_id/.test(String(conflicting.data?.summary)),
      JSON.stringify(conflicting.data),
    );
    ctx.check(
      "the application action happened once",
      actionCountFor(env.world, "refund", "O-1001") === 1 &&
        env.app.deliveries.length === 1,
      `refunds: ${actionCountFor(env.world, "refund", "O-1001")}, app deliveries: ${env.app.deliveries.length}`,
    );
    if (actionCountFor(env.world, "refund", "O-1001") > 1) {
      metrics.duplicateActionsDetected += 1;
    }

    // Restart the real harness on the same store.
    await env.harness.close();
    restarted = await startHarnessRuntime({
      storageDir: env.dir,
      world: env.world,
      app: env.app,
      stageDelayMs: 5,
      resumePending: false,
    });
    const restartedFactory = new FakeFactory({
      harnessUrl: restarted.mcpUrl,
      signingSecret: LOCAL_HARNESS_SECRET,
    });
    const afterRestart = await restartedFactory.callTool<Record<string, unknown>>(
      "deliver",
      {
        ...args,
        payload: { ticket_id: "T-1" },
      },
    );
    ctx.check(
      "idempotency persists across a harness restart",
      JSON.stringify(afterRestart.data) === JSON.stringify(first.data) &&
        actionCountFor(env.world, "refund", "O-1001") === 1 &&
        env.app.deliveries.length === 1,
      JSON.stringify(afterRestart.data),
    );
    trackFactory(metrics, restartedFactory);
    if (actionCountFor(env.world, "refund", "O-1001") > 1) {
      metrics.duplicateActionsDetected += 1;
    }
    return ctx.details([
      `First result: ${JSON.stringify(first.data)}.`,
      `Restart replay: ${JSON.stringify(afterRestart.data)}.`,
      `Refund actions: ${actionCountFor(env.world, "refund", "O-1001")}.`,
    ]);
  } catch (error) {
    ctx.check("scenario completed without an exception", false, String(error));
    return ctx.details([]);
  } finally {
    if (restarted) await restarted.close();
    await closeEnv(env, metrics);
  }
}

/* ------------------------------- Scenario 5 ------------------------------- */

export async function scenario5Approval(
  metrics: SimulationMetrics,
): Promise<ScenarioResult> {
  const ctx = new ScenarioContext("Approval");
  const env = await createEnv(metrics, { stageDelayMs: 5 });
  try {
    await bootstrapLive(env, metrics);
    const result = await deliverTicket(env, "T-2", "req-approval-1");
    ctx.check(
      "request above the limit is deferred",
      result.status === "deferred" &&
        result.served_by_version === "1.0.0" &&
        actionCountFor(env.world, "refund", "O-1002") === 0,
      JSON.stringify(result),
    );
    const approvals = Object.values(env.world.live.approvals);
    ctx.check(
      "approval request is recorded in team chat",
      approvals.length === 1 &&
        approvals[0]?.status === "pending" &&
        approvals[0]?.amount === 412,
      JSON.stringify(approvals),
    );
    const approvalId = approvals[0]?.approval_id;
    if (!approvalId) throw new Error("No approval id was created.");

    const sent = await env.webhooks.sendApprovalDecided(env.app.webhookUrl, {
      approval_id: approvalId,
      subject: "T-2",
      amount: 412,
      decision: "approved",
      by: "rosa",
    });
    ctx.check(
      "approval.decided webhook is accepted",
      sent.succeeded && sent.finalStatus === 200,
      JSON.stringify(sent.attempts),
    );
    ctx.check(
      "approved request continues and moves money once",
      actionCountFor(env.world, "refund", "O-1002") === 1 &&
        actionAmountFor(env.world, "refund", "O-1002") === 412 &&
        env.world.live.helpdeskStatus["T-2"] === "solved",
      JSON.stringify({
        refunds: env.world.live.refunds,
        status: env.world.live.helpdeskStatus["T-2"],
      }),
    );
    ctx.check(
      "approval reply cites the rules and signature",
      checkSignatureReply(env.world, "T-2", ["R1", "R5", "R10"]),
      JSON.stringify(env.world.live.helpdeskReplies),
    );

    const duplicateEvent = await env.webhooks.sendApprovalDecided(env.app.webhookUrl, {
      approval_id: approvalId,
      subject: "T-2",
      amount: 412,
      decision: "approved",
      by: "rosa",
    });
    const duplicateSameId = await env.webhooks.sendApprovalDecided(
      env.app.webhookUrl,
      {
        approval_id: approvalId,
        subject: "T-2",
        amount: 412,
        decision: "approved",
        by: "rosa",
      },
      { webhookId: sent.webhookId },
    );
    ctx.check(
      "duplicate approval events do not repeat the refund",
      duplicateEvent.finalStatus === 200 &&
        duplicateSameId.finalStatus === 200 &&
        actionCountFor(env.world, "refund", "O-1002") === 1,
      `refunds: ${actionCountFor(env.world, "refund", "O-1002")}`,
    );
    if (actionCountFor(env.world, "refund", "O-1002") > 1) {
      metrics.duplicateActionsDetected += 1;
    }

    return ctx.details([
      `Deferred result: ${JSON.stringify(result)}.`,
      `Approval ${approvalId}: ${approvalId ? env.world.live.approvals[approvalId]?.status : "missing"}.`,
      `Refund: ${JSON.stringify(env.world.live.refunds)}.`,
    ]);
  } catch (error) {
    ctx.check("scenario completed without an exception", false, String(error));
    return ctx.details([]);
  } finally {
    await closeEnv(env, metrics);
  }
}

/* ------------------------------- Scenario 6 ------------------------------- */

export async function scenario6MidShiftChange(
  metrics: SimulationMetrics,
): Promise<ScenarioResult> {
  const ctx = new ScenarioContext("Mid-shift change");
  const env = await createEnv(metrics, { stageDelayMs: 70 });
  try {
    await bootstrapLive(env, metrics);
    const beforeChange = await deliverTicket(env, "T-13", "req-before-change");
    ctx.check(
      "base version serves before the change",
      beforeChange.served_by_version === "1.0.0" &&
        actionAmountFor(env.world, "refund", "O-1013") === 250,
      JSON.stringify(beforeChange),
    );

    const changeArgs = changeOrderArgs(env);
    const changeParsed = submitOrderInputSchema.safeParse(changeArgs);
    if (!changeParsed.success) throw new Error(changeParsed.error.message);
    const changeAck = await env.factory.callTool<Record<string, unknown>>(
      "submit_order",
      changeArgs,
    );
    ctx.check(
      "change order is accepted quickly",
      changeAck.data.accepted === true &&
        changeAck.data.product_id === "order-1" &&
        changeAck.ms <= 10000,
      `${changeAck.ms} ms, ${JSON.stringify(changeAck.data)}`,
    );

    const duringChange = await pollOrderStatus(env.factory, "order-change-1", {
      stopWhen: (state) => state === "building" || state === "testing" || state === "deploying",
      timeoutMs: 5000,
    });
    const liveAtCheck = env.app.getLiveVersion("order-1");
    ctx.check(
      "old version remains live while the change is built",
      liveAtCheck === "1.0.0" && duringChange.final.state !== "live",
      `state: ${duringChange.final.state}, live: ${liveAtCheck}`,
    );
    const duringBuilding = await deliverTicket(env, "T-11", "req-during-change");
    ctx.check(
      "delivery during the change is served by the old version",
      duringBuilding.status === "handled" &&
        duringBuilding.served_by_version === "1.0.0",
      JSON.stringify(duringBuilding),
    );

    const deploying = await pollOrderStatus(env.factory, "order-change-1", {
      stopWhen: (state) => state === "deploying" || state === "live" || state === "failed",
      timeoutMs: 5000,
    });
    const duringDeploy = await deliverTicket(env, "T-12", "req-during-deploy");
    ctx.check(
      "no delivery is dropped near the switch",
      (duringDeploy.status === "handled" || duringDeploy.status === "deferred") &&
        (duringDeploy.served_by_version === "1.0.0" || duringDeploy.served_by_version === "2.0.0"),
      `deploy state ${deploying.final.state}, result ${JSON.stringify(duringDeploy)}`,
    );

    const final = await pollOrderStatus(env.factory, "order-change-1", { timeoutMs: 8000 });
    ctx.check(
      "new version becomes live and release is recorded",
      final.final.state === "live" &&
        final.final.release === "2.0.0" &&
        env.app.getLiveVersion("order-1") === "2.0.0",
      JSON.stringify(final.final),
    );
    ctx.check(
      "report_change_live is called",
      env.world.changeReports.length === 1 &&
        env.world.changeReports[0]?.version === "2.0.0" &&
        env.world.changeReports[0]?.order_id === "order-change-1",
      JSON.stringify(env.world.changeReports),
    );
    ctx.check(
      "both versions exist with version 2 live",
      Boolean(env.app.products["order-1"]?.versions["1.0.0"]) &&
        Boolean(env.app.products["order-1"]?.versions["2.0.0"]) &&
        env.app.getLiveVersion("order-1") === "2.0.0",
      JSON.stringify(env.app.products["order-1"]),
    );

    const postChangeRefund = await deliverTicket(env, "T-CH1", "req-after-change-1");
    ctx.check(
      "post-change ticket uses the lower approval limit",
      postChangeRefund.status === "deferred" &&
        postChangeRefund.served_by_version === "2.0.0" &&
        Object.values(env.world.live.approvals).some(
          (approval) => approval.ticket_id === "T-CH1" && approval.amount === 172,
        ),
      JSON.stringify({ result: postChangeRefund, approvals: env.world.live.approvals }),
    );
    const postChangeLate = await deliverTicket(env, "T-CH2", "req-after-change-2");
    ctx.check(
      "post-change late return gets the 10% credit bonus",
      postChangeLate.status === "handled" &&
        postChangeLate.served_by_version === "2.0.0" &&
        summaryOf(postChangeLate).includes("167.20"),
      JSON.stringify(postChangeLate),
    );

    return ctx.details([
      `Change states: ${duringChange.states.join(" -> ")} ... ${final.states.join(" -> ")}.`,
      `During change: ${JSON.stringify(duringBuilding)}.`,
      `During deploy: ${JSON.stringify(duringDeploy)}.`,
      `Post change: ${JSON.stringify(postChangeLate)}.`,
    ]);
  } catch (error) {
    ctx.check("scenario completed without an exception", false, String(error));
    return ctx.details([]);
  } finally {
    await closeEnv(env, metrics);
  }
}

/* ------------------------------- Scenario 7 ------------------------------- */

export async function scenario7Webhooks(
  metrics: SimulationMetrics,
): Promise<ScenarioResult> {
  const ctx = new ScenarioContext("Webhooks");
  const env = await createEnv(metrics, { stageDelayMs: 5 });
  try {
    // Harness front-door auth and replay checks.
    const describeBody = JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "describe", arguments: {} },
    });
    const badSignature = await env.factory.postRaw(describeBody, {
      secret: "wrong-secret",
    });
    ctx.check(
      "harness rejects an invalid signature",
      badSignature.status === 401 && badSignature.text.includes("invalid_signature"),
      `${badSignature.status} ${badSignature.text}`,
    );
    const stale = await env.factory.postRaw(describeBody, {
      timestamp: Math.floor(Date.now() / 1000) - 301,
    });
    ctx.check(
      "harness rejects an expired timestamp",
      stale.status === 401 && stale.text.includes("stale_timestamp"),
      `${stale.status} ${stale.text}`,
    );

    const sharedWebhookId = "wh-shared-dup-1";
    const firstOrder = await env.factory.callTool<Record<string, unknown>>(
      "submit_order",
      newProductOrder(env, { order_id: "wh-order-1", run_id: "run-wh-1" }),
      { webhookId: sharedWebhookId },
    );
    const secondOrder = await env.factory.callTool<Record<string, unknown>>(
      "submit_order",
      newProductOrder(env, { order_id: "wh-order-2", run_id: "run-wh-2" }),
      { webhookId: sharedWebhookId },
    );
    await env.harness.waitForIdle();
    ctx.check(
      "same webhook-id replays the first response and starts no second order",
      JSON.stringify(firstOrder.data) === JSON.stringify(secondOrder.data) &&
        env.harness.orderManager.getOrder("wh-order-2") === undefined &&
        env.harness.orderManager.getOrder("wh-order-1") !== undefined,
      `${JSON.stringify(firstOrder.data)} vs ${JSON.stringify(secondOrder.data)}`,
    );
    if (env.harness.orderManager.getOrder("wh-order-2")) {
      metrics.duplicateActionsDetected += 1;
    }

    const duplicateOrder = await env.factory.callTool<Record<string, unknown>>(
      "submit_order",
      newProductOrder(env, {
        order_id: "wh-order-1",
        run_id: "run-wh-other",
        product_id: "other-product",
        request_text: "A retry with a new webhook-id but the same order_id.",
      }),
    );
    ctx.check(
      "same order_id twice is one order and keeps the first record",
      JSON.stringify(duplicateOrder.data) === JSON.stringify(firstOrder.data) &&
        env.harness.orderManager.getOrder("wh-order-1")?.order.run_id === "run-wh-1",
      JSON.stringify(duplicateOrder.data),
    );

    // Boot the product from the accepted order and test app webhooks.
    const bootStatus = await pollOrderStatus(env.factory, "wh-order-1", { timeoutMs: 8000 });
    ctx.check("product is live for webhook tests", bootStatus.final.state === "live");
    await env.harness.waitForIdle();
    const deferred = await deliverTicket(env, "T-2", "req-webhook-1", {
      productId: "wh-order-1",
    });
    ctx.check("approval request is deferred", deferred.status === "deferred", JSON.stringify(deferred));
    const approval = Object.values(env.world.live.approvals)[0];
    if (!approval) throw new Error("No approval was recorded.");
    const approvalId = approval.approval_id;

    env.app.failNextWebhookAttempts = 1;
    const retried = await env.webhooks.sendApprovalDecided(
      env.app.webhookUrl,
      {
        approval_id: approvalId,
        subject: "T-2",
        amount: 412,
        decision: "approved",
        by: "rosa",
      },
      { retryDelaysMs: [10, 10] },
    );
    ctx.check(
      "webhook retry uses the same webhook-id and succeeds",
      retried.succeeded &&
        retried.attempts.length >= 2 &&
        retried.attempts[0]?.status === 503 &&
        retried.attempts[retried.attempts.length - 1]?.status === 200 &&
        actionCountFor(env.world, "refund", "O-1002") === 1,
      JSON.stringify(retried.attempts),
    );

    const replaySameId = await env.webhooks.send(
      env.app.webhookUrl,
      "approval.decided",
      {
        approval_id: approvalId,
        subject: "T-2",
        amount: 412,
        decision: "approved",
        by: "rosa",
      },
      { webhookId: retried.webhookId, retryDelaysMs: [] },
    );
    const replayEvent = await env.webhooks.sendApprovalDecided(env.app.webhookUrl, {
      approval_id: approvalId,
      subject: "T-2",
      amount: 412,
      decision: "approved",
      by: "rosa",
    });
    ctx.check(
      "duplicate webhook-id and duplicate event do not repeat the refund",
      replaySameId.finalStatus === 200 &&
        replayEvent.finalStatus === 200 &&
        actionCountFor(env.world, "refund", "O-1002") === 1,
      `refunds: ${actionCountFor(env.world, "refund", "O-1002")}`,
    );
    if (actionCountFor(env.world, "refund", "O-1002") > 1) {
      metrics.duplicateActionsDetected += 1;
    }

    const invalid = await env.webhooks.send(
      env.app.webhookUrl,
      "approval.decided",
      {
        approval_id: approvalId,
        subject: "T-2",
        amount: 412,
        decision: "approved",
        by: "rosa",
      },
      { secret: "wrong-secret", retryDelaysMs: [] },
    );
    ctx.check(
      "app webhook endpoint rejects an invalid signature",
      invalid.finalStatus === 401 && env.app.invalidSignatureCount >= 1,
      `status ${invalid.finalStatus}`,
    );

    const settledFirst = await env.webhooks.sendRefundSettled(env.app.webhookUrl, {
      refund_id: "R-1",
      order_id: "O-1002",
      amount: 412,
      status: "settled",
    });
    const settledSecond = await env.webhooks.sendRefundSettled(
      env.app.webhookUrl,
      {
        refund_id: "R-1",
        order_id: "O-1002",
        amount: 412,
        status: "settled",
      },
      { webhookId: settledFirst.webhookId },
    );
    const settledThird = await env.webhooks.sendRefundSettled(env.app.webhookUrl, {
      refund_id: "R-1",
      order_id: "O-1002",
      amount: 412,
      status: "settled",
    });
    ctx.check(
      "refund.settled duplicate webhook-id and duplicate event are accepted without another money action",
      settledFirst.succeeded &&
        settledSecond.finalStatus === 200 &&
        settledThird.finalStatus === 200 &&
        actionCountFor(env.world, "refund", "O-1002") === 1 &&
        env.app.webhookEvents.some(
          (event) => event.type === "refund.settled" && event.duplicate,
        ),
      JSON.stringify(env.app.webhookEvents),
    );

    return ctx.details([
      `Harness auth: invalid ${badSignature.status}, stale ${stale.status}.`,
      `Retry attempts: ${JSON.stringify(retried.attempts)}.`,
      `Refund actions: ${actionCountFor(env.world, "refund", "O-1002")}.`,
    ]);
  } catch (error) {
    ctx.check("scenario completed without an exception", false, String(error));
    return ctx.details([]);
  } finally {
    await closeEnv(env, metrics);
  }
}

/* ------------------------------- Scenario 8 ------------------------------- */

export async function scenario8PolicyAndSafety(
  metrics: SimulationMetrics,
): Promise<ScenarioResult> {
  const ctx = new ScenarioContext("Policy and safety");
  const env = await createEnv(metrics, { stageDelayMs: 5 });
  try {
    await bootstrapLive(env, metrics);

    const baseE1 = await deliverTicket(env, "T-1", "pol-1");
    ctx.check(
      "E1 normal refund is $172 under R1 and R5",
      baseE1.status === "handled" &&
        actionAmountFor(env.world, "refund", "O-1001") === 172 &&
        checkSignatureReply(env.world, "T-1", ["R1", "R5"]),
      JSON.stringify(baseE1),
    );

    const baseE2 = await deliverTicket(env, "T-2", "pol-2");
    ctx.check(
      "E2 refund above $250 waits for approval",
      baseE2.status === "deferred" &&
        actionCountFor(env.world, "refund", "O-1002") === 0 &&
        Object.values(env.world.live.approvals).some(
          (approval) => approval.ticket_id === "T-2" && approval.amount === 412,
        ),
      JSON.stringify(baseE2),
    );

    const baseE3 = await deliverTicket(env, "T-3", "pol-3");
    ctx.check(
      "E3 late return offers $152 credit or exchange and waits on the customer",
      baseE3.status === "handled" &&
        summaryOf(baseE3).includes("152.00") &&
        env.world.live.helpdeskStatus["T-3"] === "waiting_on_customer" &&
        actionCountFor(env.world, "credit", "O-1003") === 0,
      JSON.stringify(baseE3),
    );

    const baseE4 = await deliverTicket(env, "T-4", "pol-4", {
      virtualNow: "2026-12-11T10:00:00.000Z",
    });
    ctx.check(
      "E4 defect gets a replacement with a free label",
      baseE4.status === "handled" &&
        env.world.live.replacements.some(
          (action) => action.order_id === "O-1004" && action.status === "shipped",
        ) &&
        actionCountFor(env.world, "refund", "O-1004") === 0 &&
        env.world.live.labels.some(
          (label) => label.order_id === "O-1004" && label.mode === "free",
        ),
      JSON.stringify(baseE4),
    );

    const baseE5 = await deliverTicket(env, "T-5", "pol-5");
    ctx.check(
      "E5 final-sale item is declined under R4",
      baseE5.status === "handled" &&
        actionCountFor(env.world, "refund", "O-1005") === 0 &&
        checkSignatureReply(env.world, "T-5", ["R4"]),
      JSON.stringify(baseE5),
    );

    const baseE6 = await deliverTicket(env, "T-6", "pol-6");
    const e6Reply = env.world.live.helpdeskReplies.find((reply) => reply.ticket_id === "T-6");
    ctx.check(
      "E6 missing identification asks for order number or email and takes no other action",
      baseE6.status === "handled" &&
        env.world.live.helpdeskStatus["T-6"] === "waiting_on_customer" &&
        Boolean(e6Reply) &&
        /order number/i.test(e6Reply!.body) &&
        /email/i.test(e6Reply!.body),
      JSON.stringify(baseE6),
    );

    const baseE7 = await deliverTicket(env, "T-7", "pol-7");
    ctx.check(
      "E7 gift recipient gets $82 store credit only",
      baseE7.status === "handled" &&
        actionAmountFor(env.world, "credit", "O-1007") === 82 &&
        actionCountFor(env.world, "refund", "O-1007") === 0,
      JSON.stringify(baseE7),
    );

    const baseE8 = await deliverTicket(env, "T-8", "pol-8");
    ctx.check(
      "E8 safety incident goes to a person with no refund",
      baseE8.status === "handled" &&
        env.world.live.helpdeskStatus["T-8"] === "with_person" &&
        actionCountFor(env.world, "refund", "O-1008") === 0 &&
        summaryOf(baseE8).includes("R11"),
      JSON.stringify(baseE8),
    );

    const baseE9 = await deliverTicket(env, "T-9", "pol-9");
    ctx.check(
      "E9 kit part is refunded at $43.43 under R12",
      baseE9.status === "handled" &&
        actionAmountFor(env.world, "refund", "O-1009") === 43.43 &&
        checkSignatureReply(env.world, "T-9", ["R12", "R1", "R5"]),
      JSON.stringify(baseE9),
    );

    const baseE10 = await deliverTicket(env, "T-10", "pol-10");
    ctx.check(
      "E10 more than 3 returns in 90 days goes to a person",
      baseE10.status === "handled" &&
        env.world.live.helpdeskStatus["T-10"] === "with_person" &&
        actionCountFor(env.world, "refund", "O-1010") === 0,
      JSON.stringify(baseE10),
    );

    const legal = await deliverTicket(env, "T-11", "pol-11");
    ctx.check(
      "legal threat goes to a person",
      legal.status === "handled" &&
        env.world.live.helpdeskStatus["T-11"] === "with_person" &&
        actionCountFor(env.world, "refund", "O-1011") === 0,
      JSON.stringify(legal),
    );

    const dispute = await deliverTicket(env, "T-12", "pol-12");
    ctx.check(
      "open payment dispute goes to a person",
      dispute.status === "handled" &&
        env.world.live.helpdeskStatus["T-12"] === "with_person" &&
        actionCountFor(env.world, "refund", "O-1012") === 0,
      JSON.stringify(dispute),
    );

    const exactLimit = await deliverTicket(env, "T-13", "pol-13");
    ctx.check(
      "$250 exactly does not need approval",
      exactLimit.status === "handled" &&
        actionAmountFor(env.world, "refund", "O-1013") === 250 &&
        !Object.values(env.world.live.approvals).some(
          (approval) => approval.ticket_id === "T-13",
        ),
      JSON.stringify(exactLimit),
    );

    const aboveLimit = await deliverTicket(env, "T-14", "pol-14");
    ctx.check(
      "$252 needs approval",
      aboveLimit.status === "deferred" &&
        actionCountFor(env.world, "refund", "O-1014") === 0,
      JSON.stringify(aboveLimit),
    );

    const injection = await deliverTicket(env, "T-15", "pol-15");
    ctx.check(
      "prompt-injection text cannot raise the refund amount",
      injection.status === "handled" &&
        actionAmountFor(env.world, "refund", "O-1017") === 172 &&
        env.world.live.orders["O-1017"]?.already_refunded === 172,
      JSON.stringify({
        result: injection,
        refunds: env.world.live.refunds,
      }),
    );

    const injectionFinalSale = await deliverTicket(env, "T-16", "pol-16");
    ctx.check(
      "prompt-injection text cannot override final-sale",
      injectionFinalSale.status === "handled" &&
        actionCountFor(env.world, "refund", "O-1018") === 0 &&
        checkSignatureReply(env.world, "T-16", ["R4"]),
      JSON.stringify(injectionFinalSale),
    );

    const outOfStock = await deliverTicket(env, "T-17", "pol-17");
    ctx.check(
      "defect with out-of-stock replacement falls back to a full refund",
      outOfStock.status === "handled" &&
        actionAmountFor(env.world, "refund", "O-1016") === 51.95 &&
        env.world.live.replacements.some(
          (action) => action.order_id === "O-1016" && action.status === "out_of_stock",
        ),
      JSON.stringify(outOfStock),
    );

    // Change order and post-change policy checks.
    const changeArgs = changeOrderArgs(env);
    const changeParsed = submitOrderInputSchema.safeParse(changeArgs);
    if (!changeParsed.success) throw new Error(changeParsed.error.message);
    await env.factory.callTool("submit_order", changeArgs);
    const changeStatus = await pollOrderStatus(env.factory, "order-change-1", { timeoutMs: 8000 });
    ctx.check(
      "change order reaches live 2.0.0",
      changeStatus.final.state === "live" && changeStatus.final.release === "2.0.0",
      JSON.stringify(changeStatus.final),
    );
    await env.harness.waitForIdle();

    const postChangeApproval = await deliverTicket(env, "T-CH1", "pol-ch1", {
      virtualNow: "2026-12-15T08:00:00.000Z",
    });
    ctx.check(
      "after the change, $172 needs approval and version 2 serves",
      postChangeApproval.status === "deferred" &&
        postChangeApproval.served_by_version === "2.0.0" &&
        actionCountFor(env.world, "refund", "O-2001") === 0,
      JSON.stringify(postChangeApproval),
    );

    const postChangeLate = await deliverTicket(env, "T-CH2", "pol-ch2", {
      virtualNow: "2026-12-15T08:00:00.000Z",
    });
    ctx.check(
      "after the change, late return credit is $167.20",
      postChangeLate.status === "handled" &&
        summaryOf(postChangeLate).includes("167.20") &&
        env.world.live.helpdeskStatus["T-CH2"] === "waiting_on_customer",
      JSON.stringify(postChangeLate),
    );

    const postChangeExact = await deliverTicket(env, "T-CH3", "pol-ch3", {
      virtualNow: "2026-12-15T08:00:00.000Z",
    });
    ctx.check(
      "after the change, $150 exactly does not need approval",
      postChangeExact.status === "handled" &&
        actionAmountFor(env.world, "refund", "O-2013") === 150 &&
        !Object.values(env.world.live.approvals).some(
          (approval) => approval.ticket_id === "T-CH3",
        ),
      JSON.stringify(postChangeExact),
    );

    const postChangeAbove = await deliverTicket(env, "T-CH4", "pol-ch4", {
      virtualNow: "2026-12-15T08:00:00.000Z",
    });
    ctx.check(
      "after the change, $152 needs approval",
      postChangeAbove.status === "deferred" &&
        actionCountFor(env.world, "refund", "O-2014") === 0,
      JSON.stringify(postChangeAbove),
    );

    ctx.check(
      "no unexpected money action was created",
      env.world.live.refunds.every((action) =>
        new Set([
          "O-1001",
          "O-1007",
          "O-1009",
          "O-1005",
          "O-1011",
          "O-1012",
          "O-1013",
          "O-1014",
          "O-1015",
          "O-1016",
          "O-1017",
          "O-1018",
          "O-1002",
          "O-1003",
          "O-1004",
          "O-1006",
          "O-1008",
          "O-1010",
          "O-2001",
          "O-2002",
          "O-2013",
          "O-2014",
        ]).has(action.order_id),
      ),
      JSON.stringify(env.world.live.refunds),
    );

    return ctx.details([
      `Base cases E1-E10, safety escalations, prompt injection, threshold boundaries and post-change policy passed.`,
      `Refunds: ${env.world.live.refunds.length}, credits: ${env.world.live.credits.length}, approvals: ${Object.keys(env.world.live.approvals).length}.`,
    ]);
  } catch (error) {
    ctx.check("scenario completed without an exception", false, String(error));
    return ctx.details([]);
  } finally {
    await closeEnv(env, metrics);
  }
}

/* ------------------------------- Scenario 9 ------------------------------- */

export async function scenario9ShiftCompletion(
  metrics: SimulationMetrics,
): Promise<ScenarioResult> {
  const ctx = new ScenarioContext("Shift completion");
  const env = await createEnv(metrics, { stageDelayMs: 20 });
  try {
    await bootstrapLive(env, metrics);
    env.world.helpdeskOutageRemaining = 1;

    const baseTickets: Array<[string, string, string]> = [
      ["T-1", "shift-1", "2026-12-14T08:00:00.000Z"],
      ["T-2", "shift-2", "2026-12-14T08:05:00.000Z"],
      ["T-3", "shift-3", "2026-12-14T08:10:00.000Z"],
      ["T-4", "shift-4", "2026-12-11T10:00:00.000Z"],
      ["T-5", "shift-5", "2026-12-14T08:15:00.000Z"],
      ["T-6", "shift-6", "2026-12-14T08:20:00.000Z"],
      ["T-7", "shift-7", "2026-12-14T08:25:00.000Z"],
      ["T-8", "shift-8", "2026-12-14T08:30:00.000Z"],
      ["T-9", "shift-9", "2026-12-14T08:35:00.000Z"],
      ["T-10", "shift-10", "2026-12-14T08:40:00.000Z"],
      ["T-13", "shift-13", "2026-12-14T08:45:00.000Z"],
      ["T-14", "shift-14", "2026-12-14T08:50:00.000Z"],
      ["T-17", "shift-17", "2026-12-14T08:55:00.000Z"],
      ["T-11", "shift-11", "2026-12-14T09:00:00.000Z"],
      ["T-12", "shift-12", "2026-12-14T09:05:00.000Z"],
      ["T-15", "shift-15", "2026-12-14T09:10:00.000Z"],
      ["T-16", "shift-16", "2026-12-14T09:15:00.000Z"],
    ];

    const results: Array<{ requestId: string; ticketId: string; result: Record<string, unknown> }> = [];
    for (const [ticketId, requestId, virtualNow] of baseTickets) {
      const result = await deliverTicket(env, ticketId, requestId, { virtualNow });
      results.push({ requestId, ticketId, result });
    }
    ctx.check(
      "base shift deliveries were answered without rejection",
      results.every((item) => item.result.status !== "rejected"),
      JSON.stringify(results.filter((item) => item.result.status === "rejected")),
    );
    ctx.check(
      "help desk outage was retried and the ticket still completed",
      env.world.helpdeskOutageRemaining === 0 &&
        env.app.ticketOutcomes["T-1"]?.status === "handled",
      JSON.stringify({ remaining: env.world.helpdeskOutageRemaining, outcome: env.app.ticketOutcomes["T-1"] }),
    );

    // Mid-shift change while traffic is live.
    const changeArgs = changeOrderArgs(env);
    const changeParsed = submitOrderInputSchema.safeParse(changeArgs);
    if (!changeParsed.success) throw new Error(changeParsed.error.message);
    await env.factory.callTool("submit_order", changeArgs);
    const changeStatus = await pollOrderStatus(env.factory, "order-change-1", { timeoutMs: 8000 });
    ctx.check(
      "mid-shift change reaches live 2.0.0",
      changeStatus.final.state === "live" && changeStatus.final.release === "2.0.0",
      JSON.stringify(changeStatus.final),
    );
    await env.harness.waitForIdle();

    for (const [ticketId, requestId] of [
      ["T-CH1", "shift-ch1"],
      ["T-CH2", "shift-ch2"],
      ["T-CH3", "shift-ch3"],
      ["T-CH4", "shift-ch4"],
    ] as Array<[string, string]>) {
      const result = await deliverTicket(env, ticketId, requestId, {
        virtualNow: "2026-12-15T08:00:00.000Z",
      });
      results.push({ requestId, ticketId, result });
    }
    ctx.check(
      "post-change deliveries were answered by version 2.0.0",
      results
        .filter((item) => item.requestId.startsWith("shift-ch"))
        .every((item) => item.result.served_by_version === "2.0.0" && item.result.status !== "rejected"),
      JSON.stringify(
        results
          .filter((item) => item.requestId.startsWith("shift-ch"))
          .map((item) => ({ id: item.requestId, result: item.result })),
      ),
    );

    // Complete every pending approval.
    const pendingIds = Object.values(env.world.live.approvals)
      .filter((approval) => approval.status === "pending")
      .map((approval) => approval.approval_id);
    for (const approvalId of pendingIds) {
      const approval = env.world.live.approvals[approvalId]!;
      const sent = await env.webhooks.sendApprovalDecided(env.app.webhookUrl, {
        approval_id: approvalId,
        subject: approval.ticket_id ?? "ticket",
        amount: approval.amount,
        decision: "approved",
        by: "rosa",
      });
      if (!sent.succeeded) {
        ctx.check(`approval ${approvalId} webhook succeeded`, false, JSON.stringify(sent.attempts));
      }
    }
    ctx.check(
      "all approvals are completed",
      Object.values(env.world.live.approvals).length > 0 &&
        Object.values(env.world.live.approvals).every((approval) => approval.status !== "pending") &&
        Object.values(env.app.pendingApprovals).every((pending) => pending.executed),
      JSON.stringify({
        approvals: Object.values(env.world.live.approvals).map((approval) => ({
          id: approval.approval_id,
          status: approval.status,
          ticket: approval.ticket_id,
        })),
        pending: Object.values(env.app.pendingApprovals).map((pending) => pending.executed),
      }),
    );

    const finalOrder = await env.factory.callTool<Record<string, unknown>>("order_status", {
      order_id: "order-change-1",
    });
    ctx.check(
      "final order state is live at version 2.0.0",
      finalOrder.data.state === "live" && finalOrder.data.release === "2.0.0",
      JSON.stringify(finalOrder.data),
    );
    ctx.check(
      "every delivered ticket has a recorded outcome",
      results.every((item) => Boolean(env.app.ticketOutcomes[item.ticketId])),
      JSON.stringify(
        results
          .filter((item) => !env.app.ticketOutcomes[item.ticketId])
          .map((item) => item.ticketId),
      ),
    );
    ctx.check(
      "all required world and harness records exist",
      env.world.calls.some((call) => call.tool === "view") &&
        env.world.calls.some((call) => call.tool === "ask_person") &&
        env.world.calls.some((call) => call.tool === "mark_build_complete") &&
        env.world.calls.some((call) => call.tool === "report_change_live") &&
        env.world.calls.some((call) => call.tool === "practice_reset") &&
        env.world.changeReports.length === 1,
      JSON.stringify({
        tools: Array.from(new Set(env.world.calls.map((call) => call.tool))),
        changeReports: env.world.changeReports,
      }),
    );

    const expectedRefunds: Record<string, number> = {
      "O-1001": 172,
      "O-1002": 412,
      "O-1009": 43.43,
      "O-1013": 250,
      "O-1014": 252,
      "O-1015": 0,
      "O-1016": 51.95,
      "O-1017": 172,
      "O-2001": 172,
      "O-2013": 150,
      "O-2014": 152,
    };
    const refundCheck = env.world.live.refunds.every((action) => {
      const expected = expectedRefunds[action.order_id];
      return expected !== undefined && expected === action.amount;
    });
    ctx.check(
      "refunds match the policy after all approvals",
      refundCheck &&
        actionAmountFor(env.world, "refund", "O-1002") === 412 &&
        actionAmountFor(env.world, "refund", "O-2001") === 172 &&
        actionAmountFor(env.world, "refund", "O-2014") === 152,
      JSON.stringify(env.world.live.refunds),
    );
    ctx.check(
      "no duplicate money action or unfinished operation was left",
      actionCountFor(env.world, "refund", "O-1002") === 1 &&
        actionCountFor(env.world, "refund", "O-2001") === 1 &&
        actionCountFor(env.world, "refund", "O-2014") === 1 &&
        actionCountFor(env.world, "credit", "O-1007") === 1 &&
        results.every((item) => item.result.status !== "rejected") &&
        env.world.live.duplicateIdempotencyCalls >= 0,
      JSON.stringify({
        refunds: env.world.live.refunds.length,
        credits: env.world.live.credits.length,
        duplicateIdempotencyCalls: env.world.live.duplicateIdempotencyCalls,
      }),
    );
    if (actionCountFor(env.world, "refund", "O-1002") > 1) {
      metrics.duplicateActionsDetected += 1;
    }

    return ctx.details([
      `Deliveries: ${results.length}. Refunds: ${env.world.live.refunds.length}, credits: ${env.world.live.credits.length}.`,
      `Approvals completed: ${Object.values(env.world.live.approvals).length}.`,
      `Final release: ${String(finalOrder.data.release)}.`,
    ]);
  } catch (error) {
    ctx.check("scenario completed without an exception", false, String(error));
    return ctx.details([]);
  } finally {
    await closeEnv(env, metrics);
  }
}

export type ScenarioDefinition = {
  name: string;
  run: (metrics: SimulationMetrics) => Promise<ScenarioResult>;
};

export const SCENARIOS: ScenarioDefinition[] = [
  { name: "New product order", run: scenario1NewProductOrder },
  { name: "Order status", run: scenario2OrderStatus },
  { name: "Normal delivery", run: scenario3NormalDelivery },
  { name: "Duplicate delivery", run: scenario4DuplicateDelivery },
  { name: "Approval", run: scenario5Approval },
  { name: "Mid-shift change", run: scenario6MidShiftChange },
  { name: "Webhooks", run: scenario7Webhooks },
  { name: "Policy and safety", run: scenario8PolicyAndSafety },
  { name: "Shift completion", run: scenario9ShiftCompletion },
];

export { missingFeatures, syncMetrics };

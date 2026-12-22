import fs from "node:fs";
import path from "node:path";
import { hash } from "../discovery/conversation-store.js";

/**
 * Evidence export for the code submission.
 *
 * Run state lives in a working directory that is not committed. This module
 * copies the parts the rubric reads into the repository: the question-and-answer
 * log behind each mold, each mold, each delivery, and the cost and token table
 * per stage and per order.
 */

export type StageCost = {
  stage: string;
  calls: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  costReportedCalls: number;
  firstCall?: string;
  lastCall?: string;
};

export type OrderCost = {
  runId: string;
  productId: string;
  orderId: string;
  kind: "first" | "change";
  version?: string;
  calls: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  stages: StageCost[];
};

export type ExportedRun = {
  runId: string;
  source: string;
  conversations: number;
  molds: number;
  deliveries: number;
  orders: OrderCost[];
  totalCostUsd: number;
  costPerDeliveryUsd: number | null;
};

type Json = Record<string, unknown>;

function readJson(file: string): Json {
  return JSON.parse(fs.readFileSync(file, "utf8")) as Json;
}

function writeJson(file: string, value: unknown) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + "\n", "utf8");
}

function listJson(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listJson(full));
    else if (entry.isFile() && entry.name.endsWith(".json")) out.push(full);
  }
  return out.sort();
}

function safeName(value: string, fallback: string) {
  const clean = value.trim().replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^[-._]+|[-._]+$/g, "");
  return clean || fallback;
}

function number(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function groupStages(calls: Json[]): StageCost[] {
  const stages = new Map<string, StageCost>();
  for (const call of calls) {
    const stage = typeof call.stage === "string" ? call.stage : "unknown";
    const current = stages.get(stage) ?? {
      stage,
      calls: 0,
      inputTokens: 0,
      outputTokens: 0,
      costUsd: 0,
      costReportedCalls: 0,
    };
    current.calls += 1;
    current.inputTokens += number(call.inputTokens);
    current.outputTokens += number(call.outputTokens);
    if (typeof call.costUsd === "number") {
      current.costUsd += call.costUsd;
      current.costReportedCalls += 1;
    }
    const time = typeof call.time === "string" ? call.time : undefined;
    if (time && (!current.firstCall || time < current.firstCall)) current.firstCall = time;
    if (time && (!current.lastCall || time > current.lastCall)) current.lastCall = time;
    stages.set(stage, current);
  }
  return [...stages.values()].sort((a, b) => a.stage.localeCompare(b.stage));
}

/** Cost and tokens per stage for one order, from its saved model call log. */
export function orderCost(log: Json): OrderCost {
  const calls = Array.isArray(log.calls) ? (log.calls as Json[]) : [];
  const stages = groupStages(calls);
  return {
    runId: String(log.runId ?? ""),
    productId: String(log.productId ?? ""),
    orderId: String(log.orderId ?? ""),
    kind: "first",
    calls: calls.length,
    inputTokens: stages.reduce((n, s) => n + s.inputTokens, 0),
    outputTokens: stages.reduce((n, s) => n + s.outputTokens, 0),
    costUsd: stages.reduce((n, s) => n + s.costUsd, 0),
    stages,
  };
}

export function exportRun(runDir: string, outRoot: string): ExportedRun {
  const run = path.basename(path.resolve(runDir));
  const conversationsDir = path.join(outRoot, "conversations", safeName(run, hash(run)));
  const moldsDir = path.join(outRoot, "molds", safeName(run, hash(run)));
  const deliveriesFile = path.join(outRoot, "deliveries", safeName(run, hash(run)) + ".json");

  let conversationCount = 0;
  const orders: OrderCost[] = [];
  for (const file of listJson(path.join(runDir, "conversations"))) {
    const log = readJson(file);
    const runId = safeName(String(log.runId ?? run), hash(run));
    const productId = safeName(String(log.productId ?? "product"), "product");
    const orderId = safeName(String(log.orderId ?? path.basename(file, ".json")), "order");
    const records = Array.isArray(log.records) ? (log.records as Json[]) : [];
    writeJson(path.join(conversationsDir, productId, orderId + ".json"), {
      runId: log.runId,
      productId: log.productId,
      orderId: log.orderId,
      questions: records.map((r) => ({
        sequence: r.sequence,
        id: r.id,
        personaId: r.personaId,
        role: r.role,
        question: r.question,
        answer: r.answer,
        requirement: r.requirement,
        reason: r.reason,
        priority: r.priority,
        outcome: r.outcome,
        time: r.time,
        model: r.model,
      })),
      conflicts: log.conflicts ?? [],
    });
    conversationCount += 1;
    const cost = orderCost(log);
    cost.kind = "first";
    if (runId) cost.runId = runId;
    orders.push(cost);
  }

  let moldCount = 0;
  const versionByOrder = new Map<string, { version: string; parent: string | null }>();
  for (const file of listJson(path.join(runDir, "products"))) {
    if (!/[\\/]molds[\\/]/.test(file)) continue;
    const entry = readJson(file);
    const mold = (entry.mold ?? {}) as Json;
    const productId = safeName(String(mold.productId ?? "product"), "product");
    const version = safeName(String(mold.version ?? path.basename(file, ".json")), "version");
    writeJson(path.join(moldsDir, productId, version + ".json"), entry);
    moldCount += 1;
    if (typeof mold.orderId === "string")
      versionByOrder.set(mold.orderId, {
        version,
        parent: typeof mold.parent === "string" ? mold.parent : null,
      });
  }
  for (const order of orders) {
    const found = versionByOrder.get(order.orderId);
    if (!found) continue;
    order.version = found.version;
    order.kind = found.parent ? "change" : "first";
  }

  let deliveryCount = 0;
  const deliveriesPath = path.join(runDir, "deliveries.json");
  if (fs.existsSync(deliveriesPath)) {
    const store = readJson(deliveriesPath);
    const rows = (Array.isArray(store.deliveries) ? store.deliveries : []) as Json[];
    const deliveries = rows.map((row) => {
      const result = (row.result ?? {}) as Json;
      return {
        request_id: result.request_id,
        served_by_version: result.served_by_version ?? null,
        status: result.status,
        kind: row.kind,
        product_id: row.product_id,
        virtual_now: row.virtual_now,
        time: row.created_at,
      };
    });
    writeJson(deliveriesFile, { runId: run, deliveries });
    deliveryCount = deliveries.length;
  }

  orders.sort((a, b) => (a.version ?? "").localeCompare(b.version ?? "") || a.orderId.localeCompare(b.orderId));
  const totalCostUsd = orders.reduce((n, o) => n + o.costUsd, 0);
  const totalCalls = orders.reduce((n, o) => n + o.calls, 0);
  const reported = orders.reduce(
    (n, o) => n + o.stages.reduce((m, s) => m + s.costReportedCalls, 0),
    0,
  );

  const exported: ExportedRun = {
    runId: run,
    source: path.resolve(runDir),
    conversations: conversationCount,
    molds: moldCount,
    deliveries: deliveryCount,
    orders,
    totalCostUsd,
    costPerDeliveryUsd:
      deliveryCount > 0 && reported === totalCalls ? totalCostUsd / deliveryCount : null,
  };

  const ledgerFile = path.join(outRoot, "ledger", "costs.json");
  const prior = fs.existsSync(ledgerFile) ? readJson(ledgerFile) : {};
  const runs = {
    ...((prior.runs as Record<string, unknown>) ?? {}),
    [run]: {
      exportedAt: new Date().toISOString(),
      runId: run,
      source: exported.source,
      orders: exported.orders,
      deliveries: deliveryCount,
      totalCalls,
      totalCostUsd,
      costPerDeliveryUsd: exported.costPerDeliveryUsd,
    },
  };
  writeJson(ledgerFile, { version: 1, runs });
  return exported;
}

const table = (header: string[], rows: string[][]) =>
  [
    "| " + header.join(" | ") + " |",
    "| " + header.map(() => "---").join(" | ") + " |",
    ...rows.map((row) => "| " + row.join(" | ") + " |"),
  ].join("\n");

/** Markdown tables for RESULTS.md. Empty data gives an explicit "no run yet" note. */
export function costMarkdown(run: ExportedRun): string {
  if (!run.orders.length && !run.deliveries)
    return "No completed run has been exported yet. Run the harness, then run `npm run evidence:export`.";
  const stageRows = new Map<string, StageCost>();
  for (const order of run.orders)
    for (const stage of order.stages) {
      const current = stageRows.get(stage.stage) ?? {
        stage: stage.stage,
        calls: 0,
        inputTokens: 0,
        outputTokens: 0,
        costUsd: 0,
        costReportedCalls: 0,
      };
      current.calls += stage.calls;
      current.inputTokens += stage.inputTokens;
      current.outputTokens += stage.outputTokens;
      current.costUsd += stage.costUsd;
      current.costReportedCalls += stage.costReportedCalls;
      stageRows.set(stage.stage, current);
    }
  const parts = [
    `Run \`${run.runId}\`: ${run.orders.length} order(s), ${run.deliveries} delivery(ies), ${run.conversations} conversation log(s), ${run.molds} mold(s).`,
    "",
    "Cost and tokens per stage:",
    "",
    table(
      ["Stage", "Calls", "Input tokens", "Output tokens", "Cost USD", "Calls with provider cost"],
      [...stageRows.values()].map((s) => [
        s.stage,
        String(s.calls),
        String(s.inputTokens),
        String(s.outputTokens),
        s.costUsd.toFixed(6),
        `${s.costReportedCalls}/${s.calls}`,
      ]),
    ),
    "",
    "Cost and tokens per accepted order (the change is the order with a parent mold):",
    "",
    table(
      ["Version", "Kind", "Order", "Calls", "Input tokens", "Output tokens", "Cost USD"],
      run.orders.map((o) => [
        o.version ?? "-",
        o.kind,
        o.orderId,
        String(o.calls),
        String(o.inputTokens),
        String(o.outputTokens),
        o.costUsd.toFixed(6),
      ]),
    ),
    "",
    `Total model cost: $${run.totalCostUsd.toFixed(6)}. ` +
      (run.costPerDeliveryUsd === null
        ? "Cost per delivery is not stated because not every call reported a cost."
        : `Average cost per delivery: $${run.costPerDeliveryUsd.toFixed(6)} (total cost divided by ${run.deliveries} deliveries).`),
  ];
  if (run.costPerDeliveryUsd !== null)
    parts.push("", "The average is a run total divided by delivery count. It is not a per-delivery bill.");
  return parts.join("\n");
}

const START = "<!-- evidence:costs:start -->";
const END = "<!-- evidence:costs:end -->";

/** Replace the generated block in a results document. Other text is not touched. */
export function updateResultsSection(file: string, markdown: string) {
  const current = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
  const block = `${START}\n${markdown}\n${END}`;
  const next =
    current.includes(START) && current.includes(END)
      ? current.slice(0, current.indexOf(START)) + block + current.slice(current.indexOf(END) + END.length)
      : current.trimEnd() + "\n\n" + block + "\n";
  fs.writeFileSync(file, next, "utf8");
}

/** The most recently changed run directory under the runtime store. */
export function latestRunDir(ordersDir: string): string | undefined {
  const root = path.join(ordersDir, "runtime-v1");
  if (!fs.existsSync(root)) return undefined;
  const runs = fs
    .readdirSync(root, { withFileTypes: true })
    .filter((e) => e.isDirectory() && fs.existsSync(path.join(root, e.name, "workflow-progress.json")))
    .map((e) => ({
      dir: path.join(root, e.name),
      time: fs.statSync(path.join(root, e.name, "workflow-progress.json")).mtimeMs,
    }))
    .sort((a, b) => b.time - a.time);
  return runs[0]?.dir;
}

import "dotenv/config";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import net from "node:net";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import type { AddressInfo } from "node:net";
import { fixture } from "./products.js";
import { holdouts } from "./holdouts.js";
import { createModelPerson, LIBRARY_FACTS, LIBRARY_PEOPLE } from "./demo-persona.js";
import { configuredProvider } from "../src/models/configured.js";
import { OpenAICompatible } from "../src/models/openai-compatible.js";
import type { Provider } from "../src/models/provider.js";
import { createProductionRuntime } from "../src/core/production-runtime.js";
import { productSlug } from "../src/publishing/sandbox-remote.js";

/**
 * A live demo of the production workflow with no Sim Hours account.
 *
 * It runs the real harness runtime, the real production workflow, a real model
 * and a real local Git remote. The client world is a local fixture, so the
 * people and services are fictional. A viewer page shows each step, each
 * question with its answer, and the final release.
 *
 * Usage: npm run demo:live
 * Stop with Ctrl+C.
 */

const STEP_LABELS: Record<string, string> = {
  view: "Read the client world",
  discovery: "Discovery finished",
  mold_accepted: "Mold accepted",
  holdout_examined: "Holdout examination passed",
  release_eligible: "Release eligible",
  git_published: "Pushed to the Git remote",
  practice_reset: "Practice services reset",
  build_complete_pending: "Release sent to the Factory",
  build_complete: "Build complete accepted",
  change_live_reported: "Change reported live",
  live_activated: "Version activated",
  release_rejected: "Release rejected",
  report_pending: "Change report pending",
  report_uncertain: "Change report uncertain",
  report_rejected: "Change report rejected",
};

type Record = {
  sequence?: number;
  personaId?: string;
  question?: string;
  answer?: string;
  outcome?: string;
  time?: string;
};

const readJson = (file: string): any => {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return undefined;
  }
};

function conversationRecords(runDir: string): Record[] {
  const base = path.join(runDir, "conversations");
  const rows: Record[] = [];
  const walk = (dir: string) => {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(file);
      else if (entry.name.endsWith(".json")) {
        const log = readJson(file);
        if (Array.isArray(log?.records)) rows.push(...log.records);
      }
    }
  };
  walk(base);
  return rows.sort((a, b) => (a.sequence ?? 0) - (b.sequence ?? 0));
}

function createViewer(options: {
  storageDir: string;
  runId: string;
  orderId: string;
  client: string;
  model: string;
  status: () => { state?: string; stage?: string; note?: string; release?: string } | undefined;
  persona: () => { calls: number; spentUsd: number };
  port?: number;
}) {
  const runDir = path.join(options.storageDir, "runtime-v1", createHash("sha256").update(options.runId).digest("hex"));

  function state() {
    const status = options.status() ?? {};
    const progress = readJson(path.join(runDir, "workflow-progress.json"))?.orders?.[options.orderId];
    const steps = progress?.steps ?? {};
    const records = conversationRecords(runDir);
    const gitStep = readJson(path.join(runDir, "workflow-progress.json"))?.orders?.[options.orderId];
    return {
      client: options.client,
      orderId: options.orderId,
      model: options.model,
      state: status.state ?? "waiting",
      stage: status.stage ?? "-",
      note: status.note ?? "",
      release: status.release,
      steps: Object.entries(steps as Record<string, string>)
        .sort(([, a], [, b]) => Date.parse(a) - Date.parse(b))
        .map(([name, at]) => ({ name, label: STEP_LABELS[name] ?? name, at })),
      questions: records.map((row) => ({
        sequence: row.sequence,
        person: row.personaId,
        question: row.question,
        answer: row.answer ?? "",
        outcome: row.outcome ?? "",
        time: row.time,
      })),
      repo: gitStep?.release?.repo_url ?? "",
      commit: gitStep?.release?.commit_sha ?? "",
      persona: options.persona(),
      updated: new Date().toISOString(),
    };
  }

  const page = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Harness live demo</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>
:root{color-scheme:dark}
body{margin:0;font:15px/1.5 system-ui,sans-serif;background:#101318;color:#e6e9ef}
main{max-width:960px;margin:0 auto;padding:24px}
h1{font-size:20px;margin:0 0 4px}
h2{font-size:14px;text-transform:uppercase;letter-spacing:.08em;color:#8b96a8;margin:28px 0 10px}
.muted{color:#8b96a8}
.badge{display:inline-block;padding:2px 8px;border-radius:999px;background:#1f3b2c;color:#79e0a3;font-size:12px;margin-left:8px}
.badge.fail{background:#3b1f24;color:#ff8e9e}
.row{display:flex;gap:10px;align-items:flex-start;padding:8px 0;border-bottom:1px solid #1b2029}
.dot{width:18px;flex:0 0 18px;text-align:center;color:#79e0a3}
.card{background:#171c24;border:1px solid #222a35;border-radius:10px;padding:12px 14px;margin:10px 0}
.q{font-weight:600}
.a{color:#c9d4e3;margin-top:6px;white-space:pre-wrap}
.pending{color:#e0c879}
code{background:#171c24;padding:1px 6px;border-radius:6px;word-break:break-all}
</style></head><body><main>
<h1 id="title">Harness live demo</h1>
<div class="muted" id="sub">Waiting for the first update.</div>
<div id="status"></div>
<h2>Steps</h2><div id="steps" class="muted">No step yet.</div>
<h2>Questions and answers</h2><div id="questions" class="muted">No question yet.</div>
<h2>Release</h2><div id="release" class="muted">Not released yet.</div>
</main>
<script>
const el = (id) => document.getElementById(id);
const text = (tag, value, cls) => { const n = document.createElement(tag); n.textContent = value; if (cls) n.className = cls; return n; };
async function tick(){
  let s;
  try { s = await (await fetch('/state', {cache:'no-store'})).json(); } catch { return; }
  el('title').textContent = 'Harness live demo — ' + s.client;
  el('sub').innerHTML = '';
  el('sub').append(text('span', 'order ' + s.orderId + ' · model ' + s.model + ' · tool calls ' + s.persona.calls + ' · person cost $' + s.persona.spentUsd.toFixed(4)));
  el('status').innerHTML = '';
  const line = text('div', s.state + ' · ' + s.stage + ' · ' + (s.note || 'working'));
  line.className = 'card' + (s.state === 'failed' ? ' fail' : '');
  if (s.release) line.append(text('span', 'release ' + s.release, 'badge'));
  el('status').append(line);
  el('steps').innerHTML = '';
  if (!s.steps.length) el('steps').textContent = 'No step yet.';
  for (const step of s.steps) {
    const row = text('div', '', 'row');
    row.append(text('span', '✓', 'dot'));
    const body = text('div', '');
    body.append(text('div', step.label));
    body.append(text('div', new Date(step.at).toLocaleTimeString() + ' · ' + step.name, 'muted'));
    row.append(body);
    el('steps').append(row);
  }
  el('questions').innerHTML = '';
  if (!s.questions.length) el('questions').textContent = 'No question yet.';
  for (const q of s.questions) {
    const card = text('div', '', 'card');
    card.append(text('div', 'Q' + (q.sequence ?? '') + ' to ' + (q.person ?? 'person'), 'muted'));
    card.append(text('div', q.question ?? '', 'q'));
    card.append(text('div', q.answer || '(waiting for the answer)', 'a' + (q.answer ? '' : ' pending')));
    el('questions').append(card);
  }
  el('release').innerHTML = '';
  const released = s.repo || s.commit || s.release;
  if (!released) { el('release').textContent = 'Not released yet.'; }
  else {
    const card = text('div', '', 'card');
    card.append(text('div', 'Version ' + (s.release ?? '-')));
    if (s.repo) card.append(text('div', 'Repository: ' + s.repo, 'muted'));
    if (s.commit) card.append(text('div', 'Commit: ' + s.commit, 'muted'));
    el('release').append(card);
  }
}
tick(); setInterval(tick, 1000);
</script></body></html>`;

  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (url.pathname === "/state") {
      res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(JSON.stringify(state()));
      return;
    }
    if (url.pathname === "/" || url.pathname === "/index.html") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(page);
      return;
    }
    res.writeHead(404);
    res.end();
  });

  return new Promise<{ url: string; close: () => Promise<void> }>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port ?? 0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      resolve({
        url: `http://127.0.0.1:${port}/`,
        close: () => new Promise<void>((done, fail) => server.close((e) => (e ? fail(e) : done()))),
      });
    });
  });
}

/** A cheaper real model for repeat demos: DEMO_MODEL=openrouter. */
function demoProvider(selector = process.env.DEMO_MODEL): Provider {
  if (selector !== "openrouter") return configuredProvider(process.env);
  const key = process.env.OPENROUTER_API_KEY?.trim();
  const model = process.env.OPENROUTER_MODEL?.trim();
  if (!key || !model)
    throw Error("Set OPENROUTER_API_KEY and OPENROUTER_MODEL when DEMO_MODEL=openrouter.");
  return new OpenAICompatible("https://openrouter.ai/api/v1", key, model);
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => resolve(port));
    });
  });
}

async function main(): Promise<void> {
  const provider = demoProvider();
  const localBudget = Number(process.env.LOCAL_MODEL_BUDGET_USD ?? "0");
  if (!(localBudget > 0))
    throw Error(
      "Set LOCAL_MODEL_ENABLED=true, MODEL_PROVIDER, MODEL_ID and LOCAL_MODEL_BUDGET_USD before a live demo run.",
    );
  if (localBudget > 3 && process.env.DEMO_ALLOW_HIGH_BUDGET !== "true")
    throw Error(
      "LOCAL_MODEL_BUDGET_USD is above USD 3.00. Lower it for the demo, or set DEMO_ALLOW_HIGH_BUDGET=true on purpose.",
    );
  const personaBudget = Number(process.env.DEMO_PERSONA_BUDGET_USD ?? "0.30");
  const runTimeoutMs = Number(process.env.DEMO_RUN_TIMEOUT_MS ?? "900000");
  if (!(personaBudget > 0) || Number.isNaN(personaBudget))
    throw Error("DEMO_PERSONA_BUDGET_USD must be a positive amount.");

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const demoRoot = path.resolve(process.env.DEMO_DIR || "data/demo");
  const storageDir = path.join(demoRoot, "runs", stamp);
  const remoteRoot = path.join(demoRoot, "remotes", stamp);
  fs.mkdirSync(storageDir, { recursive: true, mode: 0o700 });
  fs.mkdirSync(remoteRoot, { recursive: true, mode: 0o700 });

  // Answers must arrive inside the world tool timeout (8 s by default), so the
  // person may use a faster model than the planner: DEMO_PERSON_MODEL=openrouter.
  const personProvider = process.env.DEMO_PERSON_MODEL
    ? demoProvider(process.env.DEMO_PERSON_MODEL)
    : provider;
  const persona = createModelPerson({
    provider: personProvider,
    people: LIBRARY_PEOPLE,
    facts: LIBRARY_FACTS,
    budgetUsd: personaBudget,
    log: (line) => console.log("[person] " + line),
  });

  const port = process.env.DEMO_WORLD_PORT
    ? Number(process.env.DEMO_WORLD_PORT)
    : await freePort();
  const p = await fixture("library", 14, port, { reply: persona.reply });
  const runId = "demo-" + stamp;
  const orderId = "demo-library-bookings";
  const order = { ...p.order, run_id: runId, order_id: orderId, product_id: orderId };

  const bare = path.join(remoteRoot, productSlug(orderId) + ".git");
  execFileSync("git", ["init", "--bare", bare], { stdio: "ignore" });

  // Default: no trusted profile. The host derives the contracts from the
  // discovered mold, as it does for an unknown client in the sandbox.
  // DEMO_SCRIPTED_PLANNER=true keeps the real person answers but uses the
  // deterministic library fixture for discovery planning, which is the path
  // the integration tests already prove.
  const scripted = process.env.DEMO_SCRIPTED_PLANNER === "true";
  const runtime = createProductionRuntime({
    storageDir,
    ...(scripted
      ? { local: p.local, discovery: { provider: p.provider }, examination: holdouts("library") }
      : { discovery: { provider }, autonomousBuild: true }),
    factoryRelease: true,
    allowInsecureLocalWorld: true,
    gitRemote: "file://" + remoteRoot,
    gitLocalRoot: remoteRoot,
  });

  const viewer = await createViewer({
    storageDir,
    runId,
    orderId,
    client: order.client_name,
    model: provider.model,
    status: () => runtime.orderManager.getOrderStatus(orderId),
    persona: () => ({ calls: persona.calls(), spentUsd: persona.spentUsd() }),
    port: Number(process.env.DEMO_VIEW_PORT ?? "0"),
  });

  console.log("Harness live demo");
  console.log("Model:        " + provider.model + " (real calls, run budget USD " + localBudget.toFixed(2) + ", per-request cap USD " + (process.env.MODEL_MAX_REQUEST_USD ?? "none") + ")");
  console.log("Client:       " + order.client_name + " (fictional local world and people)");
  console.log(
    "Profile:      " +
      (scripted
        ? "trusted library fixture; discovery and planning are scripted and only the answers are live."
        : "none. The host derives the contracts from the discovered mold."),
  );
  console.log(
    "People:       a real model answers each question (" +
      personProvider.model +
      ", budget USD " +
      personaBudget.toFixed(2) +
      ")",
  );
  console.log("Watch:        " + viewer.url);
  console.log("Storage:      " + storageDir);
  console.log("Git remote:   " + bare);
  console.log("");

  const ack = runtime.orderManager.submitOrder(order);
  console.log("Order accepted: " + JSON.stringify(ack));

  let last = "";
  const started = Date.now();
  for (;;) {
    const status = runtime.orderManager.getOrderStatus(orderId);
    const line = (status?.state ?? "waiting") + " | " + (status?.stage ?? "-") + " | " + (status?.note ?? "");
    if (line !== last) {
      console.log(new Date().toLocaleTimeString() + "  " + line);
      last = line;
    }
    if (status?.state === "live" || status?.state === "failed") break;
    if (Date.now() - started > runTimeoutMs) {
      console.error("Demo run timed out after " + Math.round(runTimeoutMs / 1000) + " seconds.");
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }

  const final = runtime.orderManager.getOrderStatus(orderId);
  console.log("");
  console.log("Final state:  " + (final?.state ?? "unknown"));
  console.log("Note:         " + (final?.note ?? ""));
  console.log("Questions:    " + persona.calls() + " answered by the model, USD " + persona.spentUsd().toFixed(4));
  console.log("Watch page:   " + viewer.url + " (keep this terminal open; Ctrl+C stops the demo)");

  const stop = async () => {
    await runtime.shutdown();
    await viewer.close();
    await p.close();
    process.exit(0);
  };
  process.on("SIGINT", () => void stop());
  process.on("SIGTERM", () => void stop());
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});

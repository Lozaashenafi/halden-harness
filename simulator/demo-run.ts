import "dotenv/config";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import net from "node:net";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import type { AddressInfo } from "node:net";
import { fixture, LIBRARY_QUESTIONS } from "./products.js";
import { holdouts } from "./holdouts.js";
import { createModelPerson, LIBRARY_FACTS, LIBRARY_PEOPLE } from "./demo-persona.js";
import { configuredProvider } from "../src/models/configured.js";
import { OpenAICompatible } from "../src/models/openai-compatible.js";
import type { Provider } from "../src/models/provider.js";
import { createProductionRuntime } from "../src/core/production-runtime.js";
import { productSlug } from "../src/publishing/sandbox-remote.js";
import { GitHubClient } from "../src/publishing/github-client.js";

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

/** The newest mold the run wrote, if discovery has reached one. */
function findMold(runDir: string): any {
  let best: { file: string; at: number } | undefined;
  const walk = (dir: string) => {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(file);
      else if (entry.name.endsWith(".json") && path.basename(dir) === "molds") {
        const at = fs.statSync(file).mtimeMs;
        if (!best || at >= best.at) best = { file, at };
      }
    }
  };
  walk(path.join(runDir, "products"));
  return best ? readJson(best.file)?.mold : undefined;
}

/** Only the parts of the mold that a viewer can read at a glance. */
function moldSummary(mold: any) {
  if (!mold) return undefined;
  return {
    version: mold.version,
    client: mold.client,
    request: mold.request,
    brief: mold.context?.brief ?? "",
    people: (mold.context?.people ?? []).map((p: any) => ({ id: p.id, role: p.role })),
    tools: (mold.services ?? []).map((s: any) => ({ name: s.name, behavior: s.behavior })),
    rules: (mold.rules ?? []).map((r: any) => ({
      id: r.id,
      requirement: r.requirement,
      condition: r.condition,
      action: r.action,
      source: r.source,
    })),
    evidence: (mold.evidence ?? []).length,
    ready: mold.completeness?.ready === true,
    unresolved: (mold.completeness?.unresolved ?? []).length,
  };
}

/** The moment the run stopped: the last step, or the first poll that saw the end. */
function finished(status: { state?: string }, steps: Record<string, unknown>): number | undefined {
  if (status.state !== "live" && status.state !== "failed") return undefined;
  const times = Object.values(steps)
    .map((at) => (typeof at === "string" ? Date.parse(at) : NaN))
    .filter((at) => Number.isFinite(at));
  return times.length ? Math.max(...times) : undefined;
}

function createViewer(options: {
  storageDir: string;
  runId: string;
  orderId: string;
  client: string;
  model: string;
  plannedQuestions: number;
  status: () => { state?: string; stage?: string; note?: string; release?: string } | undefined;
  persona: () => { calls: number; spentUsd: number };
  /** The page starts the run, so the workflow does not start on its own. */
  started: () => boolean;
  startedAt: () => number | undefined;
  onStart: () => Promise<void>;
  port?: number;
}) {
  const runDir = path.join(options.storageDir, "runtime-v1", createHash("sha256").update(options.runId).digest("hex"));
  function state() {
    const status = options.status() ?? {};
    const at = options.startedAt();
    const progress = readJson(path.join(runDir, "workflow-progress.json"))?.orders?.[options.orderId];
    const steps = progress?.steps ?? {};
    const records = conversationRecords(runDir);
    const gitStep = readJson(path.join(runDir, "workflow-progress.json"))?.orders?.[options.orderId];
    return {
      client: options.client,
      orderId: options.orderId,
      model: options.model,
      state: status.state ?? (options.started() ? "waiting" : "ready"),
      started: options.started(),
      plannedQuestions: options.plannedQuestions,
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
      version: gitStep?.release?.version ?? gitStep?.version ?? "",
      notes: gitStep?.release?.notes ?? "",
      mold: moldSummary(findMold(runDir)),
      persona: options.persona(),
      elapsed: at
        ? Math.max(0, ((finished(status, steps) ?? Date.now()) - at) / 1000)
        : 0,
      updated: new Date().toISOString(),
    };
  }

  const page = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Harness live demo</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>
:root{color-scheme:dark}
*{box-sizing:border-box}
body{margin:0;font:15px/1.55 ui-sans-serif,system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:#0b0e13;color:#e7ebf3}
header{position:sticky;top:0;z-index:5;background:linear-gradient(180deg,#131a26,#0d121a);border-bottom:1px solid #1d2531}
.wrap,.cols,main{max-width:1180px;margin:0 auto}
header .wrap{padding:16px 26px 14px}
.titlerow{display:flex;align-items:center;gap:12px;flex-wrap:wrap}
h1{font-size:21px;margin:0;letter-spacing:-.01em}
.pill{display:inline-flex;align-items:center;gap:6px;padding:3px 10px;border-radius:999px;font-size:12px;font-weight:600;letter-spacing:.04em;text-transform:uppercase;background:#1c2331;color:#8f9cb0;border:1px solid #26303f}
.pill.live{background:#12301f;color:#62e39f;border-color:#2a6b46}
.pill.failed{background:#331520;color:#ff8e9e;border-color:#5c2431}
.pill.run{background:#132639;color:#69c0ff;border-color:#255a83}
.go{margin-left:auto;background:linear-gradient(180deg,#2f9cf0,#1a70bd);color:#fff;border:1px solid #4aa8f0;border-radius:9px;padding:8px 16px;font-size:14px;font-weight:600;cursor:pointer;box-shadow:0 2px 12px #2f9cf044}
.go:hover{filter:brightness(1.08)}
.go:disabled{opacity:.65;cursor:default;filter:none}
.meta{color:#8a96aa;font-size:13px;margin-top:4px}
.meta b{color:#c3cddc;font-weight:600}
.bar{height:5px;background:#1a2230;border-radius:999px;margin-top:12px;overflow:hidden}
.bar>i{display:block;height:100%;width:0;background:linear-gradient(90deg,#3ea6ff,#5ee0a0);transition:width .5s ease}
.phases{display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:8px;padding:14px 0 0}
@media(max-width:860px){.phases{grid-template-columns:repeat(3,minmax(0,1fr))}.cols{grid-template-columns:1fr!important}}
.phase{background:#111722;border:1px solid #1e2634;border-radius:10px;padding:9px 11px;opacity:.45;transition:all .3s}
.phase .num{font-size:11px;color:#7b8798;letter-spacing:.08em}
.phase .name{font-size:12.5px;margin-top:2px}
.phase.done{opacity:1;background:#0f1d17;border-color:#255b3f}
.phase.done .num{color:#62e39f}
.phase.now{opacity:1;border-color:#2f6c9c;box-shadow:0 0 0 3px #2f6c9c22}
.phase.now .num{color:#69c0ff}
.phase.bad{opacity:1;background:#1d1116;border-color:#5c2431}
main{padding:22px 26px 70px}
.cols{display:grid;grid-template-columns:minmax(0,1.08fr) minmax(0,1fr);gap:22px;align-items:start}
h2{font-size:11.5px;text-transform:uppercase;letter-spacing:.1em;color:#7d8a9d;margin:22px 0 10px;font-weight:600}
h2:first-child{margin-top:0}
.muted{color:#8a96aa}
.card{background:#121823;border:1px solid #1e2634;border-radius:12px;padding:14px 16px;margin:0 0 12px}
.msg{margin:0 0 14px}
.ask{background:#141b26;border:1px solid #202b3a;border-radius:12px 12px 12px 4px;padding:11px 14px}
.who{font-size:11.5px;color:#7d8a9d;letter-spacing:.03em;margin-bottom:5px}
.q{font-weight:600;color:#eef2f8}
.ans{background:#0f1f19;border:1px solid #255b3f;border-radius:12px 12px 4px 12px;padding:11px 14px;margin-top:8px;white-space:pre-wrap;color:#d6e8de}
.ans.pending{background:#1c1a12;border-color:#5c4a24;color:#e6d08f}
.ans .who{color:#6fae8d}
.chips{display:flex;flex-wrap:wrap;gap:6px;margin:8px 0 0}
.chip{background:#182231;border:1px solid #243248;border-radius:999px;padding:3px 9px;font:12px ui-monospace,SFMono-Regular,Menlo,monospace;color:#b9c8dd}
.rule{border-left:3px solid #3b74a8;padding:2px 0 2px 10px;margin:10px 0}
.rule .rid{font:12px ui-monospace,Menlo,monospace;color:#69c0ff}
.rule p{margin:3px 0 0;font-size:13.5px;color:#c8d3e2}
.step{display:flex;gap:10px;padding:7px 0;border-bottom:1px solid #161d28}
.step:last-child{border-bottom:0}
.dot{width:16px;flex:0 0 16px;color:#62e39f;text-align:center}
.step .when{margin-left:auto;font:12px ui-monospace,Menlo,monospace;color:#6f7c8f;white-space:nowrap}
code{background:#182231;padding:1px 6px;border-radius:6px;word-break:break-all;font:12.5px ui-monospace,Menlo,monospace}
.ok{color:#62e39f}
.bad{color:#ff8e9e}
.note{font-size:13px;color:#9fadc0;margin-top:8px}
</style></head><body>
<header><div class="wrap">
<div class="titlerow"><h1 id="title">Harness live demo</h1><span class="pill" id="state">ready</span><button class="go" id="start">Start the simulation</button></div>
<div class="meta" id="meta">Connecting.</div>
<div class="bar"><i id="fill"></i></div>
<div class="phases" id="phases"></div>
</div></header>
<main><div class="cols">
<section>
<h2>Conversation with the client</h2><div id="questions" class="muted">No question yet.</div>
</section>
<section>
<h2>What the host learned</h2><div id="mold" class="muted">No mold yet.</div>
<h2>Steps the workflow recorded</h2><div id="steps" class="muted">No step yet.</div>
<h2>Release</h2><div id="release" class="muted">Not released yet.</div>
</section>
</div></main>
<script>
const el = (id) => document.getElementById(id);
const text = (tag, value, cls) => { const n = document.createElement(tag); if (value !== undefined && value !== null) n.textContent = value; if (cls) n.className = cls; return n; };
const short = (v, n) => !v ? '' : v.length > n ? v.slice(0, n) + '…' : v;
const clock = (at) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const PHASES = [
  ['Read the client world', 'view'],
  ['Ask the client', 'discovery'],
  ['Accept the mold', 'mold_accepted'],
  ['Examine holdouts', 'holdout_examined'],
  ['Package and push', 'git_published'],
  ['Factory accepted', 'live_activated'],
];
function pill(s) {
  const p = el('state');
  p.className = 'pill ' + (s.state === 'live' ? 'live' : s.state === 'failed' ? 'failed' : s.state === 'ready' ? '' : 'run');
  p.textContent = s.state;
}
function startButton(s) {
  el('start').style.display = s.started ? 'none' : '';
}
function phases(s) {
  const box = el('phases');
  box.innerHTML = '';
  const done = s.steps.map((x) => x.name);
  // The scripted path records no read step, so a run that reaches the Factory has
  // passed every phase.
  if (s.state === 'live') for (const p of PHASES) if (!done.includes(p[1])) done.push(p[1]);
  const count = PHASES.filter((p) => done.includes(p[1])).length;
  let current = PHASES.findIndex((p) => !done.includes(p[1]));
  if (current < 0) current = PHASES.length;
  if (s.state === 'ready') current = -1;
  PHASES.forEach((p, i) => {
    const card = text('div', '', 'phase');
    const isDone = done.includes(p[1]);
    if (isDone) card.classList.add('done');
    else if (i === current) card.classList.add(s.state === 'failed' ? 'bad' : 'now');
    card.append(text('div', (i + 1) + ' of ' + PHASES.length, 'num'));
    card.append(text('div', p[0], 'name'));
    card.append(text('div', isDone ? 'done' : i === current ? (s.state === 'failed' ? 'stopped' : 'running') : 'waiting', 'num'));
    box.append(card);
  });
  el('fill').style.width = (s.state === 'live' ? 100 : Math.round((count / PHASES.length) * 100)) + '%';
}
function meta(s) {
  const m = el('meta');
  m.innerHTML = '';
  m.append(text('span', 'client ' + s.client));
  m.append(text('span', ' · order ' + s.orderId));
  m.append(text('span', ' · model ' + s.model));
  m.append(text('span', ' · ' + s.elapsed.toFixed(1) + ' s'));
  m.append(text('span', ' · ' + Math.min(s.persona.calls, s.plannedQuestions) + ' of ' + s.plannedQuestions + ' questions answered'));
  m.append(text('span', ' · ' + s.persona.calls + (s.persona.calls === 1 ? ' model answer' : ' model answers') + ', $' + s.persona.spentUsd.toFixed(4)));
}
function questions(s) {
  const box = el('questions');
  box.innerHTML = '';
  if (!s.questions.length) { box.textContent = s.started ? 'No question yet.' : 'Press Start the simulation to begin.'; box.className = 'muted'; return; }
  box.className = '';
  for (const q of s.questions) {
    const wrap = text('div', '', 'msg');
    const ask = text('div', '', 'ask');
    ask.append(text('div', 'Q' + (q.sequence ?? '') + ' · host asks ' + (q.person ?? 'the client'), 'who'));
    ask.append(text('div', q.question ?? '', 'q'));
    wrap.append(ask);
    const ansBox = text('div', '', 'ans' + (q.answer ? '' : ' pending'));
    ansBox.append(text('div', q.answer ? 'answer from ' + (q.person ?? 'the client') + ' (' + (q.outcome || 'answered') + ')' : 'waiting for the answer', 'who'));
    ansBox.append(text('div', q.answer || 'The host is waiting for the person to reply.'));
    wrap.append(ansBox);
    box.append(wrap);
  }
}
function mold(s) {
  const box = el('mold');
  box.innerHTML = '';
  box.className = '';
  const m = s.mold;
  if (!m) { box.textContent = 'No mold yet.'; box.className = 'muted'; return; }
  const card = text('div', '', 'card');
  card.append(text('div', m.request + ' · version ' + m.version, 'q'));
  if (m.brief) card.append(text('div', m.brief, 'muted'));
  card.append(text('div', 'People who answered', 'who'));
  card.append(text('div', m.people.map((p) => p.role + ' (' + p.id + ')').join(', ') || 'none'));
  card.append(text('div', 'Service contracts the host may call', 'who'));
  const chips = text('div', '', 'chips');
  for (const t of m.tools) chips.append(text('span', t.name + ' · ' + t.behavior, 'chip'));
  if (!m.tools.length) chips.append(text('span', 'none', 'muted'));
  card.append(chips);
  card.append(text('div', 'Rules the mold holds', 'who'));
  for (const r of m.rules) {
    const rule = text('div', '', 'rule');
    rule.append(text('div', (r.id || '') + ' · ' + (r.condition || r.requirement || '') + ' · ' + (r.source || ''), 'rid'));
    rule.append(text('p', short(r.action || '', 320)));
    card.append(rule);
  }
  const ready = text('div', 'Evidence rows: ' + m.evidence + ' · complete: ' + (m.ready ? 'yes' : 'no') + (m.unresolved ? ' · open questions: ' + m.unresolved : ''), 'note');
  if (m.ready) ready.className = 'note ok';
  card.append(ready);
  box.append(card);
}
function steps(s) {
  const box = el('steps');
  box.innerHTML = '';
  if (!s.steps.length) { box.textContent = 'No step yet.'; box.className = 'muted'; return; }
  box.className = '';
  const first = Date.parse(s.steps[0].at) || 0;
  for (const step of s.steps) {
    const row = text('div', '', 'step');
    row.append(text('span', '✓', 'dot'));
    const body = text('div', '');
    body.append(text('div', step.label));
    body.append(text('div', step.name, 'muted'));
    const at = Date.parse(step.at) || 0;
    row.append(body);
    row.append(text('span', clock(step.at) + ' · +' + (at - first) / 1000 + 's', 'when'));
    box.append(row);
  }
}
function release(s) {
  const box = el('release');
  box.innerHTML = '';
  box.className = '';
  if (!s.release && !s.repo) { box.textContent = 'Not released yet.'; box.className = 'muted'; return; }
  const card = text('div', '', 'card');
  card.append(text('div', 'Version ' + (s.version || s.release || '-'), 'q'));
  if (s.repo) {
    const name = 'Repository: ' + s.repo.split('/').slice(-2).join('/');
    const repoLine = /^https?:\/\//.test(s.repo)
      ? text('a', name)
      : text('div', name);
    if (repoLine.tagName === 'A') {
      repoLine.href = s.repo.replace(/\.git$/, '');
      repoLine.target = '_blank';
      repoLine.rel = 'noreferrer';
    }
    repoLine.title = s.repo;
    card.append(repoLine);
  }
  if (s.commit) {
    const commitLine = text('div', 'Commit: ' + s.commit.slice(0, 7));
    commitLine.title = s.commit;
    card.append(commitLine);
  }
  if (s.notes) card.append(text('div', s.notes, 'note'));
  box.append(card);
}
async function tick() {
  let s;
  try { s = await (await fetch('/state', { cache: 'no-store' })).json(); } catch { return; }
  el('title').textContent = 'Harness live demo — ' + s.client;
  pill(s);
  startButton(s);
  meta(s);
  phases(s);
  questions(s);
  mold(s);
  steps(s);
  release(s);
}
el('start').onclick = async () => {
  const b = el('start');
  b.disabled = true;
  b.textContent = 'Starting…';
  try {
    const r = await fetch('/start', { method: 'POST' });
    if (!r.ok) throw Error();
    b.textContent = 'Running';
  } catch {
    b.disabled = false;
    b.textContent = 'Start the simulation';
  }
};
tick(); setInterval(tick, 1000);
</script></body></html>`;

  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (url.pathname === "/state") {
      res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(JSON.stringify(state()));
      return;
    }
    if (url.pathname === "/start" && req.method === "POST") {
      options
        .onStart()
        .then(() => {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ started: true }));
        })
        .catch((error: unknown) => {
          res.writeHead(500, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: error instanceof Error ? error.message : "start failed" }));
        });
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

/** A real private GitHub repository for the release, when a token is set. */
async function githubTarget(product: string) {
  if (process.env.DEMO_GITHUB_PUSH === "false") return undefined;
  const token = process.env.GITHUB_TOKEN?.trim() || process.env.GH_TOKEN?.trim();
  const owner = process.env.GITHUB_OWNER?.trim();
  if (!token || !owner) return undefined;
  const destination = {
    owner,
    repository: productSlug(product),
    visibility: "private" as const,
    branch: process.env.GITHUB_BRANCH?.trim() || "main",
  };
  const client = new GitHubClient(token);
  // GitHub can be slow. Try again, then keep the run local instead of stopping it.
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      const existing = await client.find(destination);
      const repo = existing ?? (await client.create(destination, "personal", "live demo run"));
      return {
        owner: repo.owner.login,
        repository: repo.name,
        token,
        url: repo.html_url,
        branch: destination.branch,
      };
    } catch (error) {
      if (attempt === 3) {
        console.warn(
          "GitHub push is off for this run: " +
            (error instanceof Error ? error.message : "request failed") +
            ". Releases go to the local remote.",
        );
        return undefined;
      }
      await new Promise((resolve) => setTimeout(resolve, 1000 * attempt));
    }
  }
  return undefined;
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
  const p = await fixture("library", 14, port, {
    reply: persona.reply,
    questions: LIBRARY_QUESTIONS,
  });
  const runId = "demo-" + stamp;
  // A fresh product id per run, so a repeat demo never meets an old commit.
  const orderId = "demo-library-bookings-" + Date.now().toString(36);
  const order = { ...p.order, run_id: runId, order_id: orderId, product_id: orderId };

  // Each release goes to a real private GitHub repository when GITHUB_TOKEN and
  // GITHUB_OWNER are set. DEMO_GITHUB_PUSH=false keeps the run local.
  const github = await githubTarget(orderId);
  if (github) process.env.SIMHOURS_GIT_TOKEN = github.token;

  const bare = path.join(remoteRoot, productSlug(orderId) + ".git");
  if (!github) execFileSync("git", ["init", "--bare", bare], { stdio: "ignore" });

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
    ...(github
      ? { gitRemote: "https://github.com/" + github.owner }
      : { gitRemote: "file://" + remoteRoot, gitLocalRoot: remoteRoot }),
  });

  // The page starts the run. Nothing is submitted until the Start button is pressed.
  let started = false;
  let startedAt: number | undefined;
  let beginStart: () => void = () => {};
  const startRequested = new Promise<void>((resolve) => (beginStart = resolve));
  const startRun = async () => {
    if (started) return;
    started = true;
    startedAt = Date.now();
    try {
      const ack = runtime.orderManager.submitOrder(order);
      console.log("Order accepted: " + JSON.stringify(ack));
      beginStart();
    } catch (error) {
      started = false;
      startedAt = undefined;
      throw error;
    }
  };

  const viewer = await createViewer({
    storageDir,
    runId,
    orderId,
    client: order.client_name,
    model: provider.model,
    plannedQuestions: LIBRARY_QUESTIONS.length,
    status: () => runtime.orderManager.getOrderStatus(orderId),
    persona: () => ({ calls: persona.calls(), spentUsd: persona.spentUsd() }),
    started: () => started,
    startedAt: () => startedAt,
    onStart: startRun,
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
  console.log(
    "Git remote:   " +
      (github
        ? github.url + " (private GitHub repository, created if it was missing)"
        : bare + " (local bare repository)"),
  );
  console.log("");
  console.log("Open " + viewer.url + " and press Start the simulation.");
  console.log("");

  await startRequested;

  let last = "";
  const pollFrom = Date.now();
  for (;;) {
    const status = runtime.orderManager.getOrderStatus(orderId);
    const line = (status?.state ?? "waiting") + " | " + (status?.stage ?? "-") + " | " + (status?.note ?? "");
    if (line !== last) {
      console.log(new Date().toLocaleTimeString() + "  " + line);
      last = line;
    }
    if (status?.state === "live" || status?.state === "failed") break;
    if (Date.now() - pollFrom > runTimeoutMs) {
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

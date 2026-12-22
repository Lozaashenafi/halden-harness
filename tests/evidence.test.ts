import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  costMarkdown,
  exportRun,
  latestRunDir,
  updateResultsSection,
} from "../src/evidence/export.js";

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "evidence-"));
  const run = path.join(root, "data", "orders", "runtime-v1", "run-1");
  const conversations = path.join(run, "conversations", "a".repeat(64), "b".repeat(64));
  fs.mkdirSync(conversations, { recursive: true });
  fs.writeFileSync(
    path.join(conversations, "c".repeat(64) + ".json"),
    JSON.stringify({
      runId: "run-1",
      productId: "pantry-desk",
      orderId: "order-1",
      conflicts: [],
      records: [
        {
          sequence: 1,
          id: "e1",
          personaId: "operator",
          question: "Who approves refunds?",
          answer: "The shift lead.",
          requirement: "Refunds need shift lead approval.",
          reason: "rule",
          priority: "high",
          outcome: "answered",
          time: "2026-12-18T06:01:00.000Z",
          model: "model-a",
        },
      ],
      proposals: [],
      calls: [
        {
          stage: "discovery",
          model: "model-a",
          time: "2026-12-18T06:00:00.000Z",
          inputTokens: 100,
          outputTokens: 20,
          costUsd: 0.01,
        },
        {
          stage: "planning",
          model: "model-a",
          time: "2026-12-18T06:02:00.000Z",
          inputTokens: 50,
          outputTokens: 10,
          costUsd: 0.005,
        },
      ],
    }),
  );
  const molds = path.join(run, "products", "d".repeat(64), "e".repeat(64), "molds");
  fs.mkdirSync(molds, { recursive: true });
  fs.writeFileSync(
    path.join(molds, "1.0.0.json"),
    JSON.stringify({
      mold: { productId: "pantry-desk", version: "1.0.0", orderId: "order-1", parent: null },
      fingerprint: "f".repeat(64),
    }),
  );
  fs.writeFileSync(
    path.join(run, "deliveries.json"),
    JSON.stringify({
      version: 3,
      deliveries: [
        {
          result: { request_id: "r1", status: "handled", served_by_version: "1.0.0" },
          product_id: "pantry-desk",
          kind: "refund",
          virtual_now: "2026-12-18T08:00:00Z",
          created_at: "2026-12-18T08:00:01.000Z",
          updated_at: "2026-12-18T08:00:01.000Z",
        },
        {
          result: { request_id: "r2", status: "handled", served_by_version: "1.0.0" },
          product_id: "pantry-desk",
          kind: "refund",
          virtual_now: "2026-12-18T08:05:00Z",
          created_at: "2026-12-18T08:05:01.000Z",
          updated_at: "2026-12-18T08:05:01.000Z",
        },
      ],
    }),
  );
  fs.writeFileSync(path.join(run, "workflow-progress.json"), JSON.stringify({ orders: {} }));
  return { root, run };
}

test("evidence export writes conversations, molds, deliveries and costs", () => {
  const { root, run } = fixture();
  const out = path.join(root, "repo");
  fs.mkdirSync(out);
  fs.writeFileSync(
    path.join(out, "RESULTS.md"),
    "# Results\n\nHand written text.\n\n<!-- evidence:costs:start -->\nold\n<!-- evidence:costs:end -->\n\nTail text.\n",
  );

  const exported = exportRun(run, out);
  assert.equal(exported.runId, "run-1");
  assert.equal(exported.conversations, 1);
  assert.equal(exported.molds, 1);
  assert.equal(exported.deliveries, 2);
  assert.equal(exported.orders.length, 1);
  assert.equal(exported.orders[0]!.kind, "first");
  assert.equal(exported.orders[0]!.costUsd.toFixed(3), "0.015");
  assert.equal(exported.orders[0]!.inputTokens, 150);
  assert.equal(exported.costPerDeliveryUsd!.toFixed(4), "0.0075");

  const log = JSON.parse(
    fs.readFileSync(path.join(out, "conversations", "run-1", "pantry-desk", "order-1.json"), "utf8"),
  );
  assert.equal(log.questions[0].answer, "The shift lead.");
  assert.ok(fs.existsSync(path.join(out, "molds", "run-1", "pantry-desk", "1.0.0.json")));
  const deliveries = JSON.parse(fs.readFileSync(path.join(out, "deliveries", "run-1.json"), "utf8"));
  assert.deepEqual(
    deliveries.deliveries.map((d: { request_id: string }) => d.request_id),
    ["r1", "r2"],
  );

  const ledger = JSON.parse(fs.readFileSync(path.join(out, "ledger", "costs.json"), "utf8"));
  assert.equal(ledger.runs["run-1"].totalCostUsd.toFixed(3), "0.015");
  assert.equal(ledger.runs["run-1"].orders[0].stages.length, 2);

  updateResultsSection(path.join(out, "RESULTS.md"), costMarkdown(exported));
  const doc = fs.readFileSync(path.join(out, "RESULTS.md"), "utf8");
  assert.match(doc, /Hand written text\./);
  assert.match(doc, /Tail text\./);
  assert.match(doc, /Cost and tokens per stage:/);
  assert.match(doc, /Average cost per delivery: \$0\.007500/);
  assert.doesNotMatch(doc, /\nold\n/);
});

test("evidence export names a run with no data instead of inventing figures", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "evidence-empty-"));
  const run = path.join(root, "run");
  fs.mkdirSync(run);
  const exported = exportRun(run, path.join(root, "repo"));
  assert.equal(exported.orders.length, 0);
  assert.equal(exported.costPerDeliveryUsd, null);
  assert.match(costMarkdown(exported), /No completed run has been exported yet/);
});

test("latest run directory is the most recently written run", () => {
  const { root } = fixture();
  const found = latestRunDir(path.join(root, "data", "orders"));
  assert.equal(path.basename(found!), "run-1");
  assert.equal(latestRunDir(path.join(root, "missing")), undefined);
});

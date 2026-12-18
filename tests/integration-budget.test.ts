import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { BudgetedProvider, IntegrationBudget } from "../src/models/integration-budget.js";

test("combined integration budget persists reservations across instances and never refunds uncertain calls", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "combined-model-budget-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "budget.json");
  const first = new IntegrationBudget(file, { totalUsd: "0.05", internalUsd: "0.03", externalUsd: "0.02" }, { internal: "0.01", external: "0" });
  first.reserve("internal", "0.02", "claude-test", "discovery");
  first.reserve("external", "0.02", "client-test", "mcp");
  const resumed = new IntegrationBudget(file, { totalUsd: "0.05", internalUsd: "0.03", externalUsd: "0.02" });
  assert.throws(() => resumed.reserve("external", "0.01", "client-test", "retry"), /exhausted/);
  assert.deepEqual(resumed.snapshot().reservedUsd, { total: "0.050000", internal: "0.030000", external: "0.020000" });
  assert.equal(resumed.snapshot().requests, 2);
});

test("provider-reported overage blocks every later lane before another request dispatch", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "combined-model-overage-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const budget = new IntegrationBudget(path.join(dir, "budget.json"), { totalUsd: "0.10", internalUsd: "0.08", externalUsd: "0.02" });
  const id = budget.reserve("external", "0.02", "client-test", "mcp");
  assert.throws(() => budget.record(id, { costUsd: 0.021 }), /blocked/);
  assert.throws(() => budget.reserve("internal", "0.01", "claude-test", "planning"), /blocked/);
  assert.notEqual(budget.snapshot().blocked, null);
});

test("Claude request reserves a computed provider-priced ceiling before dispatch and records supplied usage", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "combined-claude-budget-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "budget.json");
  const ledger = new IntegrationBudget(file, { totalUsd: "2.00", internalUsd: "2.00", externalUsd: "0" });
  let dispatched = false;
  const provider = new BudgetedProvider({
    model: "claude-sonnet-5-5",
    metered: true,
    generate: async () => {
      dispatched = true;
      assert.equal(ledger.snapshot().requests, 1);
      return { output: { valid: true }, meta: { inputTokens: 23, outputTokens: 19 } };
    },
  }, ledger, "1.00", 32768);
  const output = await provider.generate({ system: "System", input: { objective: "fictional test" }, signal: new AbortController().signal, timeoutMs: 1000 });
  assert.deepEqual(output.output, { valid: true });
  assert.equal(dispatched, true);
  assert.equal(ledger.snapshot().requests, 1);
  assert.match(fs.readFileSync(file, "utf8"), /"inputTokens": 23/);
});

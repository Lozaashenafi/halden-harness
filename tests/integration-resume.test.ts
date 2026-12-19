import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { priorAcceptedMoldFailure } from "../integration/end-to-end.js";
import { ConversationStore } from "../src/discovery/conversation-store.js";
import { fixture } from "../simulator/products.js";

test("accepted-mold continuation selects the exact failed run and permits only one retry", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "e2e-resume-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const reports = path.join(root, "reports");
  const runDir = path.join(root, "runs", "claude-openrouter-fixture");
  fs.mkdirSync(reports, { recursive: true });
  fs.mkdirSync(path.join(runDir, "runtime-v1"), { recursive: true });
  fs.writeFileSync(
    path.join(runDir, "runtime-v1", "runs.json"),
    JSON.stringify({ active: { run: "same-run", expires: 4_070_908_800_000 } }),
  );
  const report = {
    kind: "claude-openrouter-shared-run-e2e",
    startedAt: "2026-12-19T07:18:00.000Z",
    status: "failed_closed",
    identities: { runId: "same-run", productId: "same-product", executableVersion: null },
    orderStatus: { state: "failed", stage: "implement", note: "Unsupported executable operation" },
    discoveryDiagnostics: {
      molds: [{ orderId: "same-product", disposition: "accepted", completeness: { ready: true } }],
    },
    externalOperations: { openRouterDispatches: 3 },
  };
  const reportFile = path.join(reports, "e2e-failed.json");
  fs.writeFileSync(reportFile, JSON.stringify(report));
  const env = { INTEGRATION_DATA_DIR: root } as NodeJS.ProcessEnv;
  const selected = priorAcceptedMoldFailure(env);
  assert.equal(selected.runId, "same-run");
  assert.equal(selected.productId, "same-product");
  assert.equal(selected.storageDir, runDir);
  assert.equal(selected.priorOpenRouterRequests, 3);
  assert.equal(selected.reportFile, reportFile);

  fs.writeFileSync(
    path.join(reports, "e2e-resume-failed.json"),
    JSON.stringify({ ...report, startedAt: "2026-12-19T08:00:00.000Z", continuation: { acceptedMoldReused: true } }),
  );
  assert.throws(() => priorAcceptedMoldFailure(env), /one bounded planning continuation/);
  const recovery = priorAcceptedMoldFailure(env, true);
  assert.equal(recovery.reportFile, path.join(reports, "e2e-resume-failed.json"));
});

test("operator planning recovery is immutable, scoped and permits exactly two persistent extra calls", async (t) => {
  const previousSandboxBudget = process.env.SIMHOURS_BUDGET_USD;
  delete process.env.SIMHOURS_BUDGET_USD;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "planning-recovery-test-"));
  const p = await fixture("library");
  t.after(() => {
    if (previousSandboxBudget !== undefined) process.env.SIMHOURS_BUDGET_USD = previousSandboxBudget;
    fs.rmSync(root, { recursive: true, force: true });
    p.close();
  });
  const log = new ConversationStore(root, p.order);
  log.charge("claude-test", 124, "planning");
  log.charge("claude-test", 124, "planning");
  assert.throws(() => log.charge("claude-test", 124, "planning"), /budget/i);

  const grant = log.grantPlanningRecovery({
    operator: "operator-test",
    reason: "explicitly authorized bounded planning recovery",
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  });
  assert.equal(grant.additionalPlanningRequests, 2);
  assert.throws(() => log.grantPlanningRecovery({
    operator: "operator-test",
    reason: "second grant must not reset usage",
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  }), /already exists/i);

  let resumed = new ConversationStore(root, p.order);
  resumed.charge("claude-test", 124, "planning");
  assert.equal(resumed.planningRecoveryStatus()?.usage.used, 1);
  resumed = new ConversationStore(root, p.order);
  resumed.charge("claude-test", 124, "planning");
  assert.equal(resumed.planningRecoveryStatus()?.usage.used, 2);
  resumed = new ConversationStore(root, p.order);
  assert.equal(resumed.data.calls.filter((c) => c.stage === "planning").length, 4);
  assert.throws(() => resumed.charge("claude-test", 124, "planning"), /budget/i);

  const otherOrder = { ...p.order, order_id: "unrelated-order" };
  const other = new ConversationStore(root, otherOrder);
  other.charge("claude-test", 124, "planning");
  other.charge("claude-test", 124, "planning");
  assert.throws(() => other.charge("claude-test", 124, "planning"), /budget/i);
});

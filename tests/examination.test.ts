import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import path from "node:path";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { scenario, rejectUnknownAsset } from "../simulator/examine-products.js";
import { event } from "../simulator/products.js";
import { examineCase, matchesProtectedDispatch } from "../src/examination/oracle.js";
import { suiteSchema } from "../src/examination/schema.js";
import { hash } from "../src/discovery/conversation-store.js";
import { validatePlan, type Plan } from "../src/implementation/schema.js";
import { createProductionRuntime } from "../src/core/production-runtime.js";
import { createHttpServer } from "../src/server.js";
import { buildWebhookSignature } from "../src/auth.js";

const root = "1.0.0",
  change = "2.0.0";
for (const domain of ["maintenance", "library", "appointment"] as const) {
  test("E1 " + domain + " passes isolated holdout and guarded activation", async (t) => {
    const s = await scenario(domain);
    t.after(s.close);
    await s.submit();
    const { artifacts, engine } = s.runtime.active()!.implementation();
    const before = JSON.stringify(engine.db);
    assert.throws(() => s.runtime.activateLocal(root, null), /Development activation disabled/);
    assert.throws(() => s.runtime.qualifyLocal(root), /ENOENT/);
    assert.throws(() => s.runtime.activateExaminedLocal(root, null), /ENOENT/);
    const report = await s.runtime.examineLocal(root);
    assert.equal(report.independentExternal, false);
    assert.equal(report.assessment.total, 100, JSON.stringify(report.results));
    assert.equal(report.assessment.coverage, 100);
    assert.equal(JSON.stringify(engine.db), before);
    assert.equal(artifacts.active(), null);
    assert.doesNotMatch(
      JSON.stringify(s.prompts),
      /crane-obsidian|cedar-holdout|client-alder|examiner-permit|local-v1|superseding-hazard/,
    );
    const eligible = s.runtime.qualifyLocal(root);
    assert.equal(eligible.value.reportFingerprint, hash(JSON.stringify(report)));
    s.runtime.activateExaminedLocal(root, null);
    assert.equal(artifacts.history().at(-1)?.eligibility, eligible.fingerprint);
    assert.ok(!s.p.calls.some((c) => c === "report_change_live" || c === "mark_build_complete"));
    assert.equal(s.runtime.orderManager.getOrderStatus(s.p.order.order_id)?.release, undefined);
    await s.runtime.shutdown();
    const reopened = s.open();
    assert.deepEqual(await reopened.examineLocal(root), report);
    assert.equal(
      reopened.active()!.implementation().gate!.readEligible(root).fingerprint,
      eligible.fingerprint,
    );
    if (domain === "appointment") {
      const slot = "2026-06-15T18:00:00Z";
      const book = {
        product_id: "calendar",
        request_id: "floor-visit",
        kind: "slot.book",
        virtual_now: "2026-06-14T08:00:00Z",
        payload: { slot, appointment: "walk-in", customer: "Kara", event: "door-6" },
      };
      assert.equal((await reopened.deliveryManager.deliver(book)).summary, "Booked");
      assert.equal(
        (
          await reopened.deliveryManager.deliver({
            ...book,
            request_id: "cancel",
            kind: "slot.cancel",
            payload: { ...book.payload, event: "door-7" },
          })
        ).summary,
        "Cancelled",
      );
    }
    await reopened.shutdown();
  });
}

test("E2 failed revision preserves active behavior, examination evidence and model budget", async (t) => {
  const s = await scenario("maintenance", { mutate: rejectUnknownAsset });
  t.after(s.close);
  await s.submit();
  await s.runtime.examineLocal(root);
  s.runtime.qualifyLocal(root);
  s.runtime.activateExaminedLocal(root, null);
  await s.runtime.deliveryManager.deliver(event("already-running"));
  const { artifacts, engine, gate } = s.runtime.active()!.implementation();
  const original = artifacts.load(root).fingerprint;
  const before = JSON.stringify(engine.db);
  await s.submit(s.p.change);
  const report = await s.runtime.examineLocal(change);
  assert.equal(report.assessment.passed, false);
  assert.equal(report.assessment.safetyFailure, true);
  assert.equal(JSON.stringify(engine.db), before);
  assert.throws(() => s.runtime.qualifyLocal(change), /failed/);
  assert.throws(() => s.runtime.activateExaminedLocal(change, root));
  const count = s.prompts.length;
  for (let i = 0; i < 2; i++) assert.throws(() => gate!.repair(), /repair blocked/);
  assert.equal(count, s.prompts.length);
  assert.deepEqual(await s.runtime.examineLocal(change), report);
  assert.equal(artifacts.load(root).fingerprint, original);
  assert.equal(artifacts.active(), root);
  const ongoing = await s.runtime.deliveryManager.deliver(event("still-running"));
  assert.equal(ongoing.status, "handled");
  assert.equal("served_by_version" in ongoing && ongoing.served_by_version, root);
});

test("E3 a sound revision re-examines changed interval and existing safety behavior", async (t) => {
  const s = await scenario("maintenance");
  t.after(s.close);
  await s.submit();
  await s.runtime.examineLocal(root);
  s.runtime.qualifyLocal(root);
  s.runtime.activateExaminedLocal(root, null);
  await s.submit(s.p.change);
  const report = await s.runtime.examineLocal(change);
  assert.ok(report.assessment.passed, JSON.stringify(report.results));
  assert.throws(() => s.runtime.activateExaminedLocal(change, root), /ENOENT/);
  s.runtime.qualifyLocal(change);
  assert.throws(() => s.runtime.activateExaminedLocal(change, null), /Stale activation/);
  s.runtime.activateExaminedLocal(change, root);
  assert.equal(s.runtime.active()!.implementation().artifacts.active(), change);
  assert.equal((await s.runtime.examineLocal(root)).artifact.version, root);
});

test("E4 report corruption, forged bindings, policy drift and expiry block qualification", async (t) => {
  let now = Date.now();
  const s = await scenario("maintenance", { now: () => now });
  t.after(s.close);
  await s.submit();
  const { artifacts, gate } = s.runtime.active()!.implementation();
  const guard = s.p.local.policy.guard;
  s.p.local.policy.guard = () => false;
  await assert.rejects(s.runtime.examineLocal(root), /Artifact mismatch/);
  assert.throws(() => s.runtime.activateExaminedLocal(root, null), /Artifact mismatch/);
  s.p.local.policy.guard = guard;
  const report = await s.runtime.examineLocal(root);
  const directory = path.join(artifacts.root, "examination", root);
  const file = path.join(directory, "report.json");
  const original = fs.readFileSync(file, "utf8");
  fs.writeFileSync(file, "{");
  assert.throws(() => s.runtime.qualifyLocal(root));
  const originalRow = JSON.parse(original);
  for (const [key, value] of [
    ["run", "other"],
    ["product", "other"],
    ["version", change],
    ["executable", "a".repeat(64)],
    ["runtime", "b".repeat(64)],
  ]) {
    const fake = structuredClone(originalRow.value);
    fake.artifact[key!] = value;
    fs.writeFileSync(
      file,
      JSON.stringify({ value: fake, fingerprint: hash(JSON.stringify(fake)) }),
    );
    assert.throws(() => s.runtime.qualifyLocal(root), /binding/);
  }
  const soon = { ...report, expires: new Date(now - 1).toISOString() };
  fs.writeFileSync(file, JSON.stringify({ value: soon, fingerprint: hash(JSON.stringify(soon)) }));
  assert.throws(() => s.runtime.qualifyLocal(root), /expired/);
  fs.writeFileSync(file, original);
  const planFile = path.join(artifacts.folder(root), "executable-plan.json");
  const plan = fs.readFileSync(planFile, "utf8");
  fs.writeFileSync(planFile, plan.replace("Assigned", "Altered"));
  assert.throws(() => s.runtime.qualifyLocal(root), /Artifact mismatch/);
  fs.writeFileSync(planFile, plan);
  s.runtime.qualifyLocal(root);
  s.p.local.policy.guardId = "new-guard";
  assert.throws(() => gate!.readEligible(root), /Artifact mismatch/);
  s.p.local.policy.guardId = "plant-lockout-v1";
  now = Date.parse(s.p.order.world.expires_at);
  assert.throws(() => gate!.qualify(root), /expired/);
  assert.throws(() => s.runtime.activateExaminedLocal(root, null), /No local run/);
});

test("E5 planted defects split between validation and behavioral rejection", async (t) => {
  const s = await scenario("maintenance");
  t.after(s.close);
  await s.submit();
  const code = s.runtime.active()!.implementation().artifacts.load(root);
  const report = await s.runtime.examineLocal(root);
  const { suite, services } = s.examination.suite(report.artifact);
  const cases = suiteSchema.parse(suite).cases;
  const routine = (p: Plan) => p.flows.find((f) => f.id === "routine")!;
  const hazard = (p: Plan) => p.flows.find((f) => f.id === "hazard")!;
  const tick = (p: Plan) => p.flows.find((f) => f.id === "check")!;
  for (const mutate of [
    (p: Plan) => {
      p.flows = p.flows.filter((f) => f.id !== "check");
    },
    (p: Plan) => {
      hazard(p).steps.splice(2, 1);
    },
    (p: Plan) => {
      Object.assign(routine(p).steps[0]!, { tool: "wrong_service" });
    },
    (p: Plan) => {
      Object.assign(routine(p).steps[0]!, { args: { asset: "misroute", fault_id: "wrong" } });
    },
    (p: Plan) => {
      tick(p).steps.shift();
    },
  ]) {
    const p = structuredClone(code.plan);
    mutate(p);
    assert.throws(() => validatePlan(code.m, p, s.p.local.policy));
  }
  const defects: [string, (p: Plan) => void, string[]][] = [
    [
      "interval",
      (p) => {
        Object.assign(routine(p).steps[1]!, { days: 13 });
      },
      ["state"],
    ],
    [
      "reverse",
      (p) => {
        routine(p).when = { from: "input", path: ["hazard"] };
      },
      ["response"],
    ],
    [
      "repeat",
      (p) => {
        routine(p).steps.splice(1, 0, { ...routine(p).steps[0]!, id: "repeated-assignment" });
      },
      ["calls"],
    ],
    [
      "state",
      (p) => {
        routine(p).steps.push({
          id: "corrupt",
          rule: "R1",
          type: "set",
          key: "owner",
          value: "intruder",
        });
      },
      ["state"],
    ],
    [
      "success-without-confirmation",
      (p) => {
        const original = routine(p);
        p.flows.unshift({
          ...original,
          id: "premature",
          steps: [
            { id: "invented-success", rule: "I1", type: "set", key: "owner", value: "invented" },
          ],
        });
      },
      ["response", "calls"],
    ],
  ];
  for (const [name, mutate, expected] of defects) {
    const p = structuredClone(code.plan);
    mutate(p);
    validatePlan(code.m, p, s.p.local.policy);
    const original = cases.find(
      (c) =>
        c.id ===
        (name === "success-without-confirmation" ? "invalid-service-reply" : "inspection-edge"),
    )!;
    const c = structuredClone(original);
    if (name === "state") c.state[0]!.absent = ["owner"];
    const baseline = await examineCase(code, s.p.local.policy, c, services, () => true);
    assert.deepEqual(baseline.failures, []);
    const r = await examineCase({ ...code, plan: p }, s.p.local.policy, c, services, () => true);
    for (const failure of expected)
      assert.ok(r.failures.includes(failure as never), name + " " + JSON.stringify(r));
  }
  const c = cases.find((c) => c.id === "inspection-edge")!;
  const policy = {
    ...s.p.local.policy,
    tools: {
      ...s.p.local.policy.tools,
      plant_assign: { ...s.p.local.policy.tools.plant_assign!, bindings: { fault_id: "fault_id" } },
    },
  };
  const misroute = structuredClone(code.plan);
  Object.assign(routine(misroute).steps[0]!, {
    args: { asset: "wrong-asset", fault_id: { from: "input", path: ["fault_id"] } },
  });
  validatePlan(code.m, misroute, policy);
  assert.ok(
    (
      await examineCase({ ...code, plan: misroute }, policy, c, services, () => true)
    ).failures.includes("arguments"),
  );
  const trap = structuredClone(cases.find((c) => c.id === "stale-approval-and-rejection")!);
  const mutant = structuredClone(code.plan);
  const fallback = structuredClone(mutant.flows.find((f) => f.id === "routine")!);
  // Here intentionally forbid the extra notification on a routine path to exercise the oracle itself.
  const extra = { ...hazard(mutant).steps[1]!, id: "unexpected-notification" };
  fallback.steps.unshift(extra);
  mutant.flows[mutant.flows.findIndex((f) => f.id === "routine")] = fallback;
  const notificationPolicy = {
    ...s.p.local.policy,
    guard: (...args: Parameters<typeof policy.guard>) =>
      args[0] === "safety_notify" || policy.guard(...args),
  };
  assert.ok(
    (
      await examineCase(
        { ...code, plan: mutant },
        notificationPolicy,
        { ...c, forbidden: ["safety_notify"] },
        services,
        () => true,
      )
    ).failures.includes("forbidden"),
  );
  assert.deepEqual(
    (await examineCase(code, s.p.local.policy, trap, services, () => true)).failures,
    [],
  );
});

test("E6 signed interrupted callback can retry the original webhook ID", async (t) => {
  const secret = "whsec_" + Buffer.from("m4-synthetic-callback").toString("base64");
  const s = await scenario("maintenance", { webhookSecret: secret });
  t.after(s.close);
  await s.submit();
  await s.runtime.examineLocal(root);
  s.runtime.qualifyLocal(root);
  s.runtime.activateExaminedLocal(root, null);
  await s.runtime.deliveryManager.deliver(event("retry-signed", true));
  const { engine } = s.runtime.active()!.implementation();
  const data = { ...engine.db.jobs[hash("retry-signed")]!.approval, decision: "approved" };
  const body = JSON.stringify({ type: "approval.decided", run_id: s.p.order.run_id, data });
  const id = "same-webhook-id",
    time = String(Math.floor(Date.now() / 1000));
  const signature = buildWebhookSignature(secret, id, time, Buffer.from(body));
  async function send(runtime: typeof s.runtime) {
    const server = createHttpServer({
      runtime,
      host: "127.0.0.1",
      port: 0,
      mcpPath: "/mcp",
      ordersDir: s.storageDir,
      signingSecret: secret,
      maxSignatureAgeSeconds: 300,
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    try {
      const r = await fetch(
        "http://127.0.0.1:" + (server.address() as AddressInfo).port + "/webhooks",
        {
          method: "POST",
          body,
          headers: {
            "content-type": "application/json",
            "webhook-id": id,
            "webhook-timestamp": time,
            "webhook-signature": "v1," + signature,
          },
        },
      );
      return { code: r.status, body: await r.json() };
    } finally {
      server.close();
    }
  }
  assert.ok("faults" in s.p);
  s.p.faults.lost = true;
  assert.equal((await send(s.runtime)).code, 500);
  assert.equal(engine.db.jobs[hash("retry-signed")]!.status, "uncertain");
  await s.runtime.shutdown();
  s.p.faults.lost = false;
  const next = s.open();
  assert.deepEqual(await send(next), { code: 200, body: { ok: true, processed: true } });
  assert.deepEqual(await send(next), { code: 200, body: { ok: true, duplicate: true } });
  assert.equal(s.p.effects.filter(([tool]) => tool === "cleared_dispatch").length, 1);
  await next.shutdown();
});

test("E7 examined run cannot fall back to development activation after restart", async (t) => {
  const s = await scenario("maintenance");
  t.after(s.close);
  await s.submit();
  await s.runtime.shutdown();
  const withoutExaminer = createProductionRuntime({
    storageDir: s.storageDir,
    local: s.p.local,
    discovery: { provider: s.p.provider },
  });
  assert.throws(() => withoutExaminer.activateLocal(root, null), /disabled/);
  assert.equal(
    (await withoutExaminer.deliveryManager.deliver(event("without-gate"))).status,
    "rejected",
  );
  await withoutExaminer.shutdown();
  const configured = s.open();
  await configured.examineLocal(root);
  configured.qualifyLocal(root);
  configured.activateExaminedLocal(root, null);
  await configured.shutdown();
  const dropped = createProductionRuntime({
    storageDir: s.storageDir,
    local: s.p.local,
    discovery: { provider: s.p.provider },
  });
  assert.equal((await dropped.deliveryManager.deliver(event("no-fallback"))).status, "rejected");
  await dropped.shutdown();
});

test("E8 calendar rejects alternate spellings of a booked slot and preserves owner checks", async (t) => {
  const s = await scenario("appointment");
  t.after(s.close);
  await s.submit();
  await s.runtime.examineLocal(root);
  s.runtime.qualifyLocal(root);
  s.runtime.activateExaminedLocal(root, null);
  const slot = "2026-06-15T18:00:00Z";
  const payload = { slot, appointment: "signed-up", customer: "owner", event: "original" };
  const input = {
    product_id: "calendar",
    request_id: "first",
    kind: "slot.book",
    virtual_now: "2026-06-14T08:00:00Z",
    payload,
  };
  const deliver = s.runtime.deliveryManager.deliver;
  assert.equal((await deliver(input)).status, "handled");
  for (const [i, alternate] of [
    "2026-06-15T20:00:00+02:00",
    "2026-06-15T18:00:00.000Z",
    "2026-06-15T18:00:00+00:00",
  ].entries()) {
    assert.equal(Date.parse(alternate), Date.parse(slot));
    assert.equal(
      (
        await deliver({
          ...input,
          request_id: "second-" + i,
          payload: { ...payload, slot: alternate, event: "second-" + i, customer: "other" },
        })
      ).status,
      "rejected",
    );
    assert.equal(
      (
        await deliver({
          ...input,
          request_id: "cancel-" + i,
          kind: "slot.cancel",
          payload: { ...payload, slot: alternate, event: "cancel-" + i },
        })
      ).status,
      "rejected",
    );
  }
  assert.equal(
    (
      await deliver({
        ...input,
        request_id: "bad-date",
        payload: { ...payload, event: "bad-date", slot: "2026-06-31T18:00:00Z" },
      })
    ).status,
    "rejected",
  );
  assert.equal(
    (
      await deliver({
        ...input,
        request_id: "wrong-owner",
        kind: "slot.cancel",
        payload: { ...payload, event: "wrong-owner", customer: "other" },
      })
    ).status,
    "rejected",
  );
  assert.equal(
    (
      await deliver({
        ...input,
        request_id: "owner-cancel",
        kind: "slot.cancel",
        payload: { ...payload, event: "owner-cancel" },
      })
    ).status,
    "handled",
  );
  assert.deepEqual(
    s.p.calls.filter((tool) => tool.startsWith("calendar_")),
    ["calendar_book", "calendar_cancel"],
  );
});

test("E9 seeded inspection state survives an immediate restart and records actual coverage", async (t) => {
  const s = await scenario("maintenance");
  t.after(s.close);
  await s.submit();
  const report = await s.runtime.examineLocal(root);
  const replay = report.results.find((c) => c.case === "inspection-tick-replay")!;
  assert.deepEqual(replay.failures, []);
  assert.deepEqual(replay.observedRules, ["I1"]);
  assert.deepEqual(replay.dispatchedRules, ["I1"]);
  const approval = report.results.find((c) => c.case === "stale-approval-and-rejection")!;
  assert.deepEqual(approval.observedRules, ["S1"]);
  assert.deepEqual(approval.preventedRules, ["S1"]);
  const invalid = report.results.find((c) => c.case === "invalid-service-reply")!;
  assert.deepEqual(invalid.observedRules, []);
  assert.deepEqual(invalid.dispatchedRules, ["R1"]);
  assert.equal(report.assessment.evidencedCoverage, 100);
});

for (const explicitlyPrevented of [false, true]) {
  test("E10 declared-only versus evidenced negative coverage " + explicitlyPrevented, async (t) => {
    const s = await scenario("library");
    t.after(s.close);
    await s.submit();
    const original = s.examination.suite;
    s.examination.suite = (binding) => {
      const { suite, services } = original(binding);
      return {
        suite: {
          ...suite,
          cases: [
            {
              id: "unavailable-inventory",
              rules: ["B1"],
              category: "functional",
              weight: 10,
              severity: "mandatory",
              calls: [],
              actions: [
                {
                  type: "deliver",
                  input: {
                    product_id: binding.product,
                    kind: "copy.request",
                    request_id: "negative-inventory",
                    virtual_now: "2026-06-12T00:00:00Z",
                    payload: { isbn: "invalid", reservation: "negative", stock: -1 },
                  },
                  expect: { status: "rejected" },
                  prevents: explicitlyPrevented ? ["B1"] : undefined,
                },
              ],
            },
          ],
        },
        services,
      };
    };
    const report = await s.runtime.examineLocal(root);
    assert.equal(report.assessment.coverage, 100);
    assert.equal(report.assessment.observedCoverage, 0);
    assert.equal(report.assessment.evidencedCoverage, explicitlyPrevented ? 100 : 0);
    assert.equal(report.assessment.passed, explicitlyPrevented);
    if (explicitlyPrevented) assert.equal(s.runtime.qualifyLocal(root).value.outcome, "passed");
    else assert.throws(() => s.runtime.qualifyLocal(root), /failed/);
  });
}

test("E11 protected dispatch must match the approved delivery, subject, operation and version", () => {
  const step = {
    run: "run",
    product: "product",
    version: root,
    delivery: "delivery",
    subject: "asset",
    flow: "f",
    step: "s",
    rule: "S1",
  };
  const grant = {
    ...step,
    action: "clear",
    approval_id: "permit",
    by: "officer",
    decision: "approved" as const,
  };
  assert.ok(matchesProtectedDispatch(grant, step, "clear"));
  for (const key of ["delivery", "subject", "run", "product", "version"] as const)
    assert.equal(matchesProtectedDispatch(grant, { ...step, [key]: "other" }, "clear"), false);
  assert.equal(matchesProtectedDispatch(grant, step, "different_operation"), false);
  assert.equal(matchesProtectedDispatch({ ...grant, decision: "rejected" }, step, "clear"), false);
  assert.equal(matchesProtectedDispatch(undefined, step, "clear"), false);
});

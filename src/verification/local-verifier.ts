import assert from "node:assert/strict";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import { Engine, type Code, type Call } from "../execution/engine.js";
import type { Policy } from "../implementation/schema.js";
import { hash } from "../discovery/conversation-store.js";
import type { DeliverInput } from "../types/delivery.js";
import type { Mold } from "../mold/schema.js";

export type Case = {
  id: string;
  input: DeliverInput;
  /** Omitted by a derived autonomous case: the outcome is not predicted. */
  status?: string;
  summary?: string;
  /** Omitted by a derived autonomous case: the calls are not predicted. */
  calls?: [string, Record<string, unknown>][];
  state: Record<string, unknown>;
  approve?: "approved" | "rejected";
  fail?: boolean;
};
export type LocalProfile = {
  endpoint: string;
  /** Exact HTTPS origins trusted for Factory-issued production worlds. */
  trustedWorldOrigins?: string[];
  policy: Policy;
  cases: (m: Mold) => Case[];
  fake: () => Call;
  /** Host-derived contracts: smoke cases only, no operator-authored coverage. */
  autonomous?: boolean;
};
export async function verify(
  code: Code,
  local: LocalProfile,
  signal: AbortSignal,
  deadline: number,
) {
  const valid = () => !signal.aborted && Date.now() < deadline;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "verify-"));
  try {
    const service = local.fake();
    const calls: Case["calls"] = [];
    let fail = false;
    const engine = new Engine(
      path.join(dir, "state.json"),
      local.policy,
      () => code,
      async (name, args) => {
        const { idempotency_key, ...actual } = args;
        calls.push([name, actual]);
        if (fail) throw Error("Simulated outage");
        return service(name, args);
      },
      valid,
    );
    const cases: { id: string; status: string; steps: string[]; rules: string[] }[] = [];
    const suite = local.cases(structuredClone(code.m));
    assert.ok(suite.length > 0 && suite.length <= 128);
    for (const c of suite) {
      assert.ok(valid());
      assert.ok(!cases.some((x) => x.id === c.id));
      fail = !!c.fail;
      calls.length = 0;
      const result = await engine.deliver(code.m.version, c.input);
      if (c.status !== undefined) assert.equal(result.status, c.status);
      if (c.summary) assert.equal(result.summary, c.summary);
      const job = engine.db.jobs[hash(c.input.request_id)];
      if (c.approve) {
        assert.equal(result.status, "deferred");
        assert.ok(job?.approval);
        assert.ok(!calls.some(([name]) => name === job.approval!.action));
        const data = { ...job.approval, decision: c.approve };
        await engine.decide(data);
        await engine.decide(data);
        assert.equal(job.status, c.approve === "approved" ? "handled" : "rejected");
      }
      assert.deepEqual(await engine.deliver(code.m.version, c.input), result);
      if (c.calls) assert.deepEqual(calls, c.calls);
      const state = job ? engine.db.subjects[hash(job.subject)] : undefined;
      for (const [k, v] of Object.entries(c.state)) assert.deepEqual(state?.[k], v);
      const steps =
        code.plan.flows.find((f) => f.id === job?.flow)?.steps.slice(0, job?.index) ?? [];
      cases.push({
        id: c.id,
        status: result.status,
        steps: steps.map((s) => s.id),
        rules: [...new Set(steps.map((s) => s.rule))],
      });
    }
    const trace = code.plan.flows.flatMap((f) =>
      f.steps.map((s) => ({
        rule: s.rule,
        flow: f.id,
        step: s.id,
        evidence: code.m.rules.find((r) => r.id === s.rule)!.evidence,
        cases: cases.filter((c) => c.steps.includes(s.id)).map((c) => c.id),
      })),
    );
    assert.ok(local.autonomous || trace.every((t) => t.cases.length));
    return {
      trace,
      report: { kind: "local development", independent: false, passed: true, cases },
    };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

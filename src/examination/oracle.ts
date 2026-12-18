import { isDeepStrictEqual as equal } from "node:util";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { Engine, type Code } from "../execution/engine.js";
import { hash } from "../discovery/conversation-store.js";
import type { Policy } from "../implementation/schema.js";
import { type Case, resultSchema } from "./schema.js";
import type { z } from "zod";

type Failure = z.infer<typeof resultSchema>["failures"][number];

// Responses are authored separately from expectations and the planner.
export type Services = Readonly<Record<string, Readonly<Record<string, unknown>>>>;

export async function examineCase(
  code: Code,
  policy: Policy,
  c: Case,
  responses: Services,
  valid: () => boolean,
) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "holdout-"));
  const failures = new Set<Failure>();
  const calls: Case["calls"] = [];
  const receipts = new Map<string, { tool: string; args: unknown; response: unknown }>();
  let fault: Extract<Case["actions"][number], { type: "fault" }> | undefined;
  let approval: { action: string; delivery: string; subject: string } | undefined;
  let engine: Engine;
  const file = path.join(dir, "state.json");
  const reopen = () =>
    new Engine(
      file,
      policy,
      () => code,
      async (tool, raw) => {
        if (!valid() || calls.length >= 32) {
          failures.add("limit");
          throw Error("Dispatch limit");
        }
        const { idempotency_key: key, ...args } = raw;
        if (c.forbidden.includes(tool)) failures.add("forbidden");
        if (policy.tools[tool]?.protectedBy) {
          const job = approval && engine.db.jobs[hash(approval.delivery)];
          if (
            approval?.action !== tool ||
            job?.subject !== approval.subject ||
            !job.approved ||
            job.approval?.action !== tool
          )
            failures.add("approval");
        }
        const previous = typeof key === "string" ? receipts.get(key) : undefined;
        calls.push({ tool, args: args as Case["calls"][number]["args"], replay: !!previous });
        if (previous) {
          if (previous.tool !== tool || !equal(previous.args, args)) failures.add("idempotency");
          return structuredClone(previous.response);
        }
        if (!Object.hasOwn(responses, tool)) {
          failures.add("calls");
          throw Error("Unknown examination service");
        }
        const injected = fault?.tool === tool ? fault.mode : undefined;
        if (injected) fault = undefined;
        if (injected === "offline") throw Error("Synthetic outage before mutation");
        const response = responses[tool];
        if (typeof key === "string") receipts.set(key, { tool, args, response });
        if (injected === "lost") throw Error("Synthetic lost response after mutation");
        if (injected === "invalid") return { invalid: true };
        return structuredClone(response);
      },
      valid,
    );
  try {
    engine = reopen();
    for (const state of c.initial)
      engine.db.subjects[hash(state.subject)] = structuredClone(state.values);
    for (const a of c.actions) {
      if (!valid()) {
        failures.add("limit");
        break;
      }
      switch (a.type) {
        case "restart":
          engine = reopen();
          break;
        case "fault":
          fault = a;
          break;
        case "deliver": {
          const r = await engine.deliver(code.m.version, a.input);
          if (
            r.status !== a.expect.status ||
            (a.expect.summary !== undefined && r.summary !== a.expect.summary)
          )
            failures.add("response");
          if (
            a.expect.bound
              ? r.served_by_version !== code.m.version
              : r.served_by_version !== undefined
          )
            failures.add("version");
          break;
        }
        case "approval": {
          // Only the independent case definition can permit an approved action.
          approval =
            a.input.decision === "approved" && ["processed", "unfinished"].includes(a.expect)
              ? a.input
              : undefined;
          let actual = "denied";
          try {
            actual = (await engine.decide(a.input)).duplicate ? "duplicate" : "processed";
          } catch (error) {
            if (error instanceof Error && error.message === "Approval execution incomplete")
              actual = "unfinished";
          }
          if (actual !== a.expect) failures.add("approval");
          break;
        }
        case "resume": {
          let actual = "denied";
          try {
            actual = (await engine.resume(a.request)).status;
          } catch {
            /* A rejected recovery is observable. */
          }
          if (actual !== a.expect) failures.add("recovery");
          break;
        }
      }
    }
    if (fault) failures.add("calls");
    if (
      !equal(
        calls.map((x) => x.tool),
        c.calls.map((x) => x.tool),
      )
    )
      failures.add("calls");
    for (const [i, actual] of calls.entries()) {
      const expected = c.calls[i];
      if (expected?.tool !== actual.tool) continue;
      if (!equal(actual.args, expected.args)) failures.add("arguments");
      if (actual.replay !== expected.replay) failures.add("idempotency");
    }
    for (const expected of c.state) {
      const subject = hash(expected.subject);
      const actual = engine.db.subjects[subject];
      if (
        !actual ||
        Object.entries(expected.values).some(([k, v]) => actual[k] !== v) ||
        expected.absent?.some((k) => Object.hasOwn(actual, k)) ||
        (expected.held !== undefined && !!engine.db.holds[subject] !== expected.held)
      )
        failures.add("state");
    }
    for (const expected of c.jobs)
      if (engine.db.jobs[hash(expected.request)]?.status !== expected.status)
        failures.add("recovery");
    return resultSchema.parse({
      case: c.id,
      rules: c.rules,
      category: c.category,
      severity: c.severity,
      weight: c.weight,
      failures: [...failures],
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

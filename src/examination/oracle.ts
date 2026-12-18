import { isDeepStrictEqual as equal } from "node:util";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { Engine, type Code, type ExecutionStep } from "../execution/engine.js";
import { hash } from "../discovery/conversation-store.js";
import type { Policy } from "../implementation/schema.js";
import { type Case, resultSchema, type callback } from "./schema.js";
import type { z } from "zod";

type Decision = z.infer<typeof callback>;
export function matchesProtectedDispatch(
  grant: Decision | undefined,
  step: ExecutionStep,
  tool: string,
) {
  return (
    !!grant &&
    grant.decision === "approved" &&
    grant.action === tool &&
    grant.delivery === step.delivery &&
    grant.subject === step.subject &&
    grant.run === step.run &&
    grant.product === step.product &&
    grant.version === step.version
  );
}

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
  const receipts = new Map<string, { tool: string; args: unknown; response: Services[string] }>();
  let fault: Extract<Case["actions"][number], { type: "fault" }> | undefined;
  const fulfilled = new Set<string>();
  const actionCompleted = new Set<string>();
  const observed = new Set<string>();
  const dispatched = new Set<string>();
  const prevented = new Set<string>();
  const actionRules = new Set<string>();
  const approvals = new Map<string, Decision>();
  const requested = new Map<string, { step: ExecutionStep; tool: string; id: string }>();
  let continuation: string | undefined;
  let engine: Engine;
  const file = path.join(dir, "state.json");
  const reopen = () =>
    new Engine(
      file,
      policy,
      () => code,
      async (tool, raw, step) => {
        if (!valid() || calls.length >= 32) {
          failures.add("limit");
          throw Error("Dispatch limit");
        }
        const { idempotency_key: key, ...args } = raw;
        if (c.forbidden.includes(tool)) failures.add("forbidden");
        dispatched.add(step.rule);
        actionRules.add(step.rule);
        const capability = policy.tools[tool];
        if (capability?.protectedBy) {
          const grant = approvals.get(step.delivery);
          const request = requested.get(step.delivery);
          const job = engine.db.jobs[hash(step.delivery)];
          if (
            continuation !== step.delivery ||
            !matchesProtectedDispatch(grant, step, tool) ||
            !request ||
            request.tool !== capability.protectedBy ||
            request.id !== grant?.approval_id ||
            request.step.subject !== step.subject ||
            request.step.version !== step.version ||
            request.step.run !== step.run ||
            request.step.product !== step.product ||
            !job?.approved ||
            !job.approval ||
            Object.entries(job.approval).some(
              ([key, value]) => grant[key as keyof Decision] !== value,
            ) ||
            Object.entries(capability.bindings).some(
              ([arg, field]) => args[arg] !== job.input[field],
            )
          )
            failures.add("approval");
        }
        function observeApproval(response: Services[string]) {
          if (
            capability?.mode === "approval" &&
            response[capability.success] === true &&
            typeof response.approval_id === "string"
          )
            requested.set(step.delivery, { step, tool, id: response.approval_id });
          return structuredClone(response);
        }
        const previous = typeof key === "string" ? receipts.get(key) : undefined;
        calls.push({ tool, args: args as Case["calls"][number]["args"], replay: !!previous });
        if (previous) {
          if (previous.tool !== tool || !equal(previous.args, args)) failures.add("idempotency");
          return observeApproval(previous.response);
        }
        if (!Object.hasOwn(responses, tool)) {
          failures.add("calls");
          throw Error("Unknown examination service");
        }
        const injected = fault?.tool === tool ? fault.mode : undefined;
        if (injected) fault = undefined;
        if (injected === "offline") throw Error("Synthetic outage before mutation");
        const response = responses[tool]!;
        if (typeof key === "string") receipts.set(key, { tool, args, response });
        if (injected === "lost") throw Error("Synthetic lost response after mutation");
        if (injected === "invalid") return { invalid: true };
        return observeApproval(response);
      },
      valid,
      ({ rule }) => {
        observed.add(rule);
        actionCompleted.add(rule);
        actionRules.add(rule);
      },
    );
  try {
    engine = reopen();
    engine.initializeSubjects(c.initial);
    for (const a of c.actions) {
      if (!valid()) {
        failures.add("limit");
        break;
      }
      actionRules.clear();
      actionCompleted.clear();
      let successful = false;
      let negativeMatched = false;
      switch (a.type) {
        case "restart":
          engine = reopen();
          break;
        case "fault":
          fault = a;
          break;
        case "deliver": {
          const r = await engine.deliver(code.m.version, a.input);
          successful =
            r.status === a.expect.status && (r.status === "handled" || r.status === "deferred");
          negativeMatched = r.status === "rejected" && r.status === a.expect.status;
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
          // The suite must authorize the exact callback, and the service must have
          // independently observed the corresponding request for this delivery.
          const requestedApproval = requested.get(a.input.delivery);
          if (
            ["processed", "unfinished"].includes(a.expect) &&
            requestedApproval &&
            matchesProtectedDispatch(a.input, requestedApproval.step, a.input.action) &&
            requestedApproval.id === a.input.approval_id &&
            policy.tools[requestedApproval.tool]?.reviewer === a.input.by &&
            policy.tools[a.input.action]?.protectedBy === requestedApproval.tool
          ) {
            approvals.set(a.input.delivery, a.input);
            continuation = a.input.delivery;
          }
          let actual = "denied";
          try {
            actual = (await engine.decide(a.input)).duplicate ? "duplicate" : "processed";
          } catch (error) {
            if (error instanceof Error && error.message === "Approval execution incomplete")
              actual = "unfinished";
          }
          continuation = undefined;
          successful =
            actual === "processed" && actual === a.expect && a.input.decision === "approved";
          if (actual !== a.expect) failures.add("approval");
          negativeMatched =
            actual === a.expect && (actual === "denied" || a.input.decision === "rejected");
          break;
        }
        case "resume": {
          continuation = a.expect === "denied" ? undefined : a.request;
          let actual = "denied";
          try {
            actual = (await engine.resume(a.request)).status;
          } catch {
            /* A rejected recovery is observable. */
          }
          continuation = undefined;
          successful = actual === "handled" && actual === a.expect;
          if (actual !== a.expect) failures.add("recovery");
          negativeMatched = actual === a.expect && (actual === "rejected" || actual === "denied");
          break;
        }
      }
      if (successful) for (const rule of actionCompleted) fulfilled.add(rule);
      if ("prevents" in a)
        for (const rule of a.prevents ?? []) {
          if (negativeMatched && !actionRules.has(rule)) prevented.add(rule);
          else failures.add("coverage");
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
      fulfilledRules: [...fulfilled].sort(),
      observedRules: [...observed].sort(),
      dispatchedRules: [...dispatched].sort(),
      preventedRules: [...prevented].sort(),
      failures: [...failures],
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

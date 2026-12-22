import { isDeepStrictEqual as equal } from "node:util";
import type { Mold } from "../mold/schema.js";
import {
  normalizeContract,
  type Capability,
  type Contract,
  type Plan,
  type Policy,
} from "../implementation/schema.js";
import type { Case, LocalProfile } from "../verification/local-verifier.js";
import type { Call } from "../execution/engine.js";
import type { ExaminationConfig } from "../examination/gate.js";
import type { Suite } from "../examination/schema.js";

/**
 * Autonomous host contracts for a client the host has never seen.
 *
 * The operator profile is optional. When it is absent, the host derives the
 * executable contracts directly from the discovered mold: the delivered
 * service schemas, the delivery kinds and the confirmed rule labels. The
 * derivation is deterministic, so a restarted run rebuilds the same policy and
 * keeps the persisted manifest valid. Every derived policy is checked against
 * the same invariants the planner is held to. A mold that cannot satisfy them
 * is reported, not silently built.
 */

const RESERVED = /^(view|ask_person|practice_reset|mark_build_complete|report_change_live|run_webhook_send|endpoint_.*|factory_.*)$/;
const ESCALATE = /notify|alert|escalat|page/i;

const slug = (value: string) =>
  value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "case";

const words = (value: string) =>
  new Set(value.toLowerCase().match(/[a-z0-9]+/g) ?? []);

function overlap(a: string, b: string) {
  const right = words(b);
  return [...words(a)].filter((word) => right.has(word)).length;
}

function sample(contract: Contract | undefined, counter = 0): Record<string, unknown> {
  if (!contract) return {};
  return Object.fromEntries(
    Object.entries(contract.properties).map(([name, spec]) => [
      name,
      spec.type === "integer" ? counter + 1 : spec.type === "boolean" ? false : `${slug(name)}-auto`,
    ]),
  );
}

// Steer the sample payload into the flow the case intends to exercise.
function fitCondition(expr: unknown, payload: Record<string, unknown>): void {
  if (!expr || typeof expr !== "object") return;
  const node = expr as { op?: string; a?: unknown; b?: unknown };
  if (!node.op) return;
  if (node.op === "and") {
    fitCondition(node.a, payload);
    fitCondition(node.b, payload);
    return;
  }
  if (node.op === "or") {
    fitCondition(node.a, payload);
    return;
  }
  const ref = (value: unknown) =>
    value && typeof value === "object" && (value as { from?: string }).from === "input"
      ? (value as { path?: unknown[] })
      : undefined;
  const fieldPath = ref(node.a) ?? ref(node.b);
  const value = ref(node.a) ? node.b : node.a;
  const field = fieldPath?.path?.[0];
  if (typeof field !== "string" || fieldPath?.path?.length !== 1) return;
  if (typeof value !== "number" || typeof payload[field] !== "number") return;
  payload[field] =
    node.op === "eq" ? value : node.op === "gt" ? value + 1 : node.op === "lt" ? value - 1 : payload[field];
}

// Predict the step arguments from the sample payload. The examiner compares
// them with the calls the runtime really makes, so a wrong prediction fails.
function resolveArgument(expr: unknown, payload: Record<string, unknown>): unknown {
  if (expr === null || typeof expr !== "object") return expr;
  const node = expr as { from?: string; path?: unknown[]; op?: string; a?: unknown; b?: unknown };
  if (node.from === "input") return payload[String(node.path?.[0])];
  if (node.from) return undefined;
  const left = resolveArgument(node.a, payload);
  const right = resolveArgument(node.b, payload);
  if (node.op === "add" && typeof left === "number" && typeof right === "number")
    return left + right;
  if (node.op === "sub" && typeof left === "number" && typeof right === "number")
    return left - right;
  if (node.op === "mul" && typeof left === "number" && typeof right === "number")
    return left * right;
  return undefined;
}

function predictCalls(
  flow: Plan["flows"][number],
  payload: Record<string, unknown>,
): { tool: string; args: Record<string, unknown>; replay: boolean }[] {
  return flow.steps.flatMap((step) => {
    if (!("tool" in step)) return [];
    const args = Object.fromEntries(
      Object.entries(step.args)
        .filter(([name]) => name !== "idempotency_key")
        .map(([name, expr]) => [name, resolveArgument(expr, payload)]),
    );
    return [{ tool: step.tool, args, replay: false }];
  });
}

function successValue(contract: Contract, live: boolean): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(contract.properties).map(([name, spec]) => [
      name,
      spec.type === "boolean" ? live : spec.type === "integer" ? 1 : `${slug(name)}-auto`,
    ]),
  );
}

function capability(service: Mold["services"][number]): Capability | undefined {
  if (service.scope !== "app" || RESERVED.test(service.name)) return undefined;
  const input = normalizeContract(service.inputSchema);
  const output = normalizeContract(service.outputSchema);
  if (!input || !output) return undefined;
  const success = Object.keys(output.properties).find((k) => output.properties[k]!.type === "boolean");
  if (!success) return undefined;
  const approval = output.properties.approval_id?.type === "string";
  const mode: Capability["mode"] =
    service.behavior === "read"
      ? "read"
      : ESCALATE.test(service.name) && !approval
        ? "escalate"
        : approval
          ? "approval"
          : "write";
  if (mode !== "read" && input.properties.idempotency_key?.type !== "string") return undefined;
  const result: Capability = {
    input,
    output,
    mode,
    idempotent: mode !== "read",
    success,
    bindings: Object.fromEntries(
      Object.keys(input.properties).filter((k) => k !== "idempotency_key").map((k) => [k, k]),
    ),
  };
  if (result.idempotent) result.idempotencyKey = "delivery";
  if (mode === "approval") result.reviewer = "client";
  return result;
}

function pickKind(m: Mold, label: string): string {
  const kinds = m.specification.application.deliveries.map((d) => d.kind);
  const ranked = [...kinds].sort((a, b) => overlap(label, b) - overlap(label, a));
  return ranked[0]!;
}

function pickRule(m: Mold, label: string, fallback?: string): string {
  const named = m.rules.find((rule) => words(label).has(rule.id.toLowerCase()));
  if (named) return named.id;
  const scored = [...m.rules].sort(
    (a, b) => overlap(label, b.requirement) - overlap(label, a.requirement),
  );
  return scored[0]?.id ?? fallback ?? m.rules[0]!.id;
}

/** Build the opaque authorization policy from the discovered mold alone. */
export function deriveAutonomousPolicy(m: Mold): Policy {
  const specs = m.specification.application;
  const tools: Record<string, Capability> = {};
  for (const service of m.services) {
    const found = capability(service);
    if (found) tools[service.name] = found;
  }
  const approvals = [...new Set(m.rules.flatMap((rule) => rule.approvals))].sort();
  const approvalTools = Object.values(tools).filter((c) => c.mode === "approval");
  const approvalMap: Record<string, string> = {};
  for (const label of approvals) {
    const ranked = [...approvalTools].sort(
      (a, b) =>
        overlap(label, Object.keys(tools).find((n) => tools[n] === b) ?? "") -
        overlap(label, Object.keys(tools).find((n) => tools[n] === a) ?? ""),
    );
    const tool = ranked[0] && Object.keys(tools).find((name) => tools[name] === ranked[0]);
    if (!tool)
      throw Error(
        `Autonomous contracts: no approval-capable app service for approval "${label}".`,
      );
    approvalMap[label] = tool;
  }
  const deliveries: Record<string, Contract> = {};
  for (const delivery of specs.deliveries) {
    const contract = normalizeContract(delivery.payload);
    if (!contract)
      throw Error(
        `Autonomous contracts: delivery "${delivery.kind}" has no usable payload schema.`,
      );
    deliveries[delivery.kind] = contract;
  }
  const schedules: Policy["schedules"] = {};
  for (const label of specs.schedules)
    schedules[label] = { kind: pickKind(m, label), rule: pickRule(m, label) };
  const subject: Record<string, string> = {};
  const event: Record<string, string> = {};
  for (const [kind, contract] of Object.entries(deliveries)) {
    const strings = Object.keys(contract.properties).filter(
      (name) => contract.properties[name]!.type === "string",
    );
    subject[kind] = strings[0] ?? Object.keys(contract.properties)[0]!;
    event[kind] = strings.find((name) => name !== subject[kind]) ?? subject[kind]!;
  }
  const exceptions = [...new Set(m.rules.flatMap((rule) => rule.exceptions))];
  const escalations = [...new Set(m.rules.flatMap((rule) => rule.escalation))];
  const policy: Policy = {
    guardId: "autonomous-mold-v1",
    requirements: Object.fromEntries(m.rules.map((rule) => [rule.requirement, rule.id])),
    constraints: [...m.specification.constraints],
    deliveries,
    schedules,
    approvals: approvalMap,
    escalations: {},
    hostEscalations: Object.fromEntries(
      escalations.map((label) => [label, "pending_uncertain" as const]),
    ),
    hostExceptions: Object.fromEntries(
      exceptions.map((label) => [label, { kind: "unconfirmed_stop" as const }]),
    ),
    tools,
    subject,
    event,
    guard: (name: string) => !RESERVED.test(name),
  };
  if (approvalTools.length) policy.approvalEvent = specs.webhooks[0];
  assertAutonomousContracts(m, policy);
  return policy;
}

/** Apply the same contract invariants the planner is validated against. */
export function assertAutonomousContracts(m: Mold, p: Policy) {
  const specs = m.specification.application;
  const fail = (reason: string) => {
    throw Error(`Autonomous contracts: ${reason}.`);
  };
  if (
    !equal(
      specs.deliveries.map((d) => d.kind).sort(),
      Object.keys(p.deliveries).sort(),
    )
  )
    fail("delivery kinds do not match the discovered mold");
  if (
    !equal(m.rules.map((r) => r.id).sort(), [...new Set(Object.values(p.requirements))].sort()) ||
    !equal([...m.specification.functional].sort(), Object.keys(p.requirements).sort())
  )
    fail("confirmed rule labels do not match the discovered functional requirements");
  if (!equal(m.specification.constraints, p.constraints))
    fail("constraints differ from the discovered mold");
  if (
    specs.schedules.some(
      (label) =>
        !p.schedules[label] ||
        !specs.deliveries.some((d) => d.kind === p.schedules[label]!.kind),
    )
  )
    fail("a schedule does not name a known delivery kind");
  if (!equal(m.rules.flatMap((r) => r.approvals).sort(), Object.keys(p.approvals).sort()))
    fail("approval labels do not match the discovered rules");
  for (const [label, tool] of Object.entries(p.approvals))
    if (p.tools[tool]?.mode !== "approval") fail(`approval "${label}" has no approval service`);
  if (Object.values(p.tools).some((c) => c.mode === "approval") && !p.approvalEvent)
    fail("an approval service exists but the mold declares no approval webhook");
  for (const rule of m.rules) {
    for (const label of rule.exceptions)
      if (!Object.hasOwn(p.hostExceptions ?? {}, label))
        fail(`exception "${label}" has no host handling`);
    for (const label of rule.escalation)
      if (!Object.hasOwn(p.escalations, label) && !Object.hasOwn(p.hostEscalations ?? {}, label))
        fail(`escalation "${label}" has no host handling`);
  }
  if (!equal(specs.webhooks, p.approvalEvent ? [p.approvalEvent] : []))
    fail("webhook events do not match the approval event");
  for (const delivery of specs.deliveries) {
    const declared = p.deliveries[delivery.kind];
    if (!declared || !equal(declared, normalizeContract(delivery.payload)))
      fail(`delivery "${delivery.kind}" payload differs from the discovered mold`);
    if (declared.properties[p.subject[delivery.kind]!]?.type !== "string")
      fail(`delivery "${delivery.kind}" has no string subject field`);
    if (declared.properties[p.event[delivery.kind]!]?.type !== "string")
      fail(`delivery "${delivery.kind}" has no string event field`);
  }
  for (const service of m.services) {
    if (service.scope !== "app" || RESERVED.test(service.name)) continue;
    const found = p.tools[service.name];
    if (!found) continue;
    if (!equal(normalizeContract(service.inputSchema), found.input))
      fail(`service "${service.name}" input contract changed`);
    if (!equal(normalizeContract(service.outputSchema), found.output))
      fail(`service "${service.name}" output contract changed`);
  }
}

/** One smoke delivery per discovered kind. Calls are not asserted blindly. */
export function deriveAutonomousCases(m: Mold): Case[] {
  return m.specification.application.deliveries.slice(0, 16).map((delivery, index) => ({
    id: `auto-${slug(delivery.kind)}${index ? `-${index}` : ""}`,
    input: {
      product_id: m.productId,
      request_id: `auto-${slug(delivery.kind)}-${index + 1}`,
      kind: delivery.kind,
      virtual_now: m.context.virtualTime,
      payload: sample(normalizeContract(delivery.payload), index),
    },
    state: {},
  }));
}

export function deriveAutonomousProfile(m: Mold, worldUrl?: string): LocalProfile {
  const policy = deriveAutonomousPolicy(m);
  const world = worldUrl ? new URL(worldUrl) : undefined;
  const origin = world?.origin;
  const fake: Call = async (name) => {
    const found = policy.tools[name];
    if (!found) throw Error("Unknown app service");
    return successValue(found.output, true);
  };
  return {
    endpoint: world?.href ?? "",
    ...(origin?.startsWith("https:") ? { trustedWorldOrigins: [origin] } : {}),
    policy,
    cases: () => deriveAutonomousCases(m),
    fake: () => fake,
    autonomous: true,
  };
}

/** Examine one delivered case per executable flow, with the derived contracts. */
export function deriveAutonomousExamination(
  load: (version: string) => { m: Mold; plan: Plan },
): ExaminationConfig {
  return {
    suite: (binding) => {
      const code = load(binding.version);
      const policy = deriveAutonomousPolicy(code.m);
      const kinds = code.m.specification.application.deliveries;
      const cases = code.plan.flows.map((flow, index) => {
        const delivery = kinds.find((d) => d.kind === flow.kind);
        const payload = sample(normalizeContract(delivery?.payload), index);
        fitCondition(flow.when, payload);
        fitCondition(flow.unless, payload);
        const rules = [...new Set(flow.steps.map((step) => step.rule))];
        return {
          id: `auto${index + 1}`,
          rules: rules.length ? rules : [code.m.rules[0]!.id],
          category: "functional" as const,
          severity: "advisory" as const,
          weight: 50,
          actions: [
            {
              type: "deliver" as const,
              input: {
                product_id: binding.product,
                request_id: `auto-${flow.id}`,
                kind: flow.kind,
                virtual_now: code.m.context.virtualTime,
                payload,
              },
              expect: { status: "handled" as const },
            },
          ],
          calls: predictCalls(flow, payload),
        };
      });
      const services = Object.fromEntries(
        Object.entries(policy.tools).map(([name, found]) => [name, successValue(found.output, true)]),
      );
      const suite = { id: "autonomous", version: "v1", cases } as unknown as Suite;
      return { suite, services };
    },
  };
}

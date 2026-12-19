import { z } from "zod";
import { isDeepStrictEqual as equal } from "node:util";
import { validate, high } from "../mold/compiler.js";
import type { Mold } from "../mold/schema.js";

export const key = z
  .string()
  .regex(/^[A-Za-z][A-Za-z0-9_-]{0,79}$/)
  .refine((k) => !Object.hasOwn(Object.prototype, k) && k !== "prototype");
const scalar = z.union([z.boolean(), z.string().max(500), z.number().int().min(-1e12).max(1e12)]);
const atom = z.union([
  scalar,
  z.strictObject({ from: z.enum(["input", "state", "result"]), path: z.array(key).min(1).max(5) }),
]);
const expression = z.union([
  atom,
  z.strictObject({
    op: z.enum(["eq", "ne", "gt", "lt", "contains", "and", "or", "add", "sub", "mul"]),
    a: atom,
    b: atom,
  }),
]);
export type Expr = z.infer<typeof expression>;
const contract = z
  .strictObject({
    type: z.literal("object"),
    additionalProperties: z.literal(false),
    required: z.array(key),
    properties: z.record(key, z.strictObject({ type: z.enum(["string", "integer", "boolean"]) })),
  })
  .refine((c) => equal(Object.keys(c.properties).sort(), [...c.required].sort()));
export type Contract = z.infer<typeof contract>;
export function normalizeContract(value: unknown): Contract | undefined {
  const full = contract.safeParse(value);
  if (full.success) return full.data;
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const entries = Object.entries(value);
  if (!entries.length || entries.some(([name, type]) =>
    !key.safeParse(name).success || !["string", "integer", "boolean"].includes(String(type))))
    return undefined;
  const normalized = {
    type: "object" as const,
    additionalProperties: false as const,
    required: entries.map(([name]) => name),
    properties: Object.fromEntries(entries.map(([name, type]) => [name, { type }])),
  };
  const parsed = contract.safeParse(normalized);
  return parsed.success ? parsed.data : undefined;
}
export function check(schema: unknown, value: unknown) {
  const c = normalizeContract(schema);
  if (!c) throw Error("Invalid schema");
  if (!value || typeof value !== "object" || Array.isArray(value)) throw Error("Expected object");
  Object.keys(value).forEach((k) => key.parse(k));
  const data = z.record(key, scalar).parse(value);
  if (!equal(Object.keys(data).sort(), [...c.required].sort())) throw Error("Invalid fields");
  for (const [k, v] of Object.entries(data))
    if ((typeof v === "number" ? "integer" : typeof v) !== c.properties[k]?.type || v === "")
      throw Error("Invalid type");
  return data;
}
const fields = { id: key, rule: key };
const step = z.discriminatedUnion("type", [
  z.strictObject({ ...fields, type: z.literal("reject"), summary: z.string().min(1).max(200) }),
  z.strictObject({ ...fields, type: z.literal("set"), key, value: expression }),
  z.strictObject({
    ...fields,
    type: z.literal("interval"),
    days: z.number().int().min(1).max(3650),
    mode: z.enum(["start", "tick"]),
  }),
  z.strictObject({
    ...fields,
    type: z.enum(["call", "escalate", "approval"]),
    tool: key,
    args: z.record(key, expression),
  }),
]);
export const plan = z.strictObject({
  schemaVersion: z.literal(1),
  moldVersion: z.string(),
  unsupported: z.array(z.strictObject({ rule: key, reason: z.string().min(1).max(300) })),
  flows: z
    .array(
      z.strictObject({
        id: key,
        kind: z.string().min(1).max(100),
        // Domain operation identity is distinct from transport request_id.
        // Only a trusted policy can nominate the payload field.
        dedupe: key.optional(),
        when: expression,
        unless: expression,
        steps: z.array(step).min(1).max(12),
        summary: z.string().min(1).max(200),
      }),
    )
    .min(1)
    .max(16),
});
export type Plan = z.infer<typeof plan>;
export type Capability = {
  rule?: string;
  input: Contract;
  output: Contract;
  mode: "read" | "write" | "approval" | "escalate";
  idempotent: boolean;
  idempotencyKey?: "delivery" | "business";
  success: string;
  // Bind arguments to input fields to prevent subject substitution.
  bindings: Record<string, string>;
  lock?: "acquire" | "release";
  reviewer?: string;
  protectedBy?: string;
};
export type Policy = {
  publicationRules?: Record<string, "fulfill" | "prevent">;
  deliveries: Record<string, Contract>;
  requirements: Record<string, string>;
  businessKeys?: Record<string, string>;
  constraints: string[];
  schedules: Record<string, { kind: string; rule: string }>;
  approvals: Record<string, string>;
  escalations: Record<string, string>;
  // Host-enforced uncertainty handling is a trusted capability, not a model-created tool.
  hostEscalations?: Record<string, "pending_uncertain">;
  hostExceptions?: Record<string,
    | { kind: "input_rejection"; field: string; operator: "lt" | "eq"; value: number; flowId: string }
    | { kind: "business_dedupe"; field: string }
    | { kind: "unconfirmed_stop" }
  >;
  tools: Record<string, Capability>;
  subject: Record<string, string>;
  event: Record<string, string>;
  approvalEvent?: string;
  guardId: string;
  safety?: { kind: string; flag: string; lock: string; notify: string };
  guard: (
    name: string,
    input: Record<string, unknown>,
    approved: boolean,
    locked: boolean,
    context: { at: number; state: Readonly<Record<string, unknown>> },
  ) => boolean;
};
export function authorize(
  m: {
    services: Pick<
      Mold["services"][number],
      "name" | "scope" | "behavior" | "inputSchema" | "outputSchema"
    >[];
  },
  policy: Policy,
  name: string,
) {
  const c = Object.hasOwn(policy.tools, name) ? policy.tools[name] : undefined;
  const service = m.services.find((s) => s.name === name);
  if (
    !c ||
    !service ||
    !["read", "write", "approval", "escalate"].includes(c.mode) ||
    c.output.properties[c.success]?.type !== "boolean" ||
    (c.lock === "release" && !c.protectedBy) ||
    /^(view|ask_person|practice_reset|mark_build_complete|report_change_live|run_webhook_send|endpoint_.*|factory_.*)$/.test(
      name,
    ) ||
    service.scope !== "app" ||
    service.behavior !== (c.mode === "read" ? "read" : "write") ||
    !equal(contract.parse(service.inputSchema), c.input) ||
    !equal(contract.parse(service.outputSchema), c.output) ||
    (c.mode !== "read" &&
      (!c.idempotent || c.input.properties.idempotency_key?.type !== "string")) ||
    (c.mode === "approval" &&
      (!c.reviewer || !policy.approvalEvent || c.output.properties.approval_id?.type !== "string"))
  )
    throw Error("Unsupported capability");
  return c;
}
export function eligible(m: Mold) {
  validate(m);
  const report = m.completeness;
  if (
    (m.parent ? m.disposition !== "candidate" : m.disposition !== "accepted") ||
    !report.ready ||
    report.unresolved.length ||
    report.contradictions.length ||
    report.unverifiedTools.length ||
    report.defaults.some(
      (d) => d.risk === "high" || high(d.requirement) || d.confirmationRequired,
    ) ||
    m.decisions.some((d) => d.source === "assumed") ||
    !m.rules.length ||
    m.rules.some(
      (r) =>
        r.source !== "confirmed" ||
        !r.condition.trim() ||
        !m.decisions.some(
          (d) =>
            d.requirement === r.requirement &&
            d.source === "confirmed" &&
            equal(d.evidence, r.evidence),
        ),
    ) ||
    !equal(
      m.services.map(({ inputSchema, outputSchema, ...s }) => s),
      m.specification.services,
    ) ||
    !equal(
      report.confirmed,
      m.rules.map((r) => r.id),
    ) ||
    report.defaults.length
  )
    throw Error("Blocked or unsupported mold");
}
export function validatePlan(m: Mold, value: unknown, p: Policy) {
  eligible(m);
  if (Buffer.byteLength(JSON.stringify(value)) > 65536) throw Error("Oversized plan");
  const a = plan.parse(value);
  if (a.unsupported.length || a.moldVersion !== m.version) throw Error("Unsupported plan");
  const ids = new Set<string>(),
    rules = new Set<string>(),
    tools = new Set<string>();
  function unique(id: string) {
    if (ids.has(id)) throw Error("Duplicate step");
    ids.add(id);
  }
  const kinds = m.specification.application.deliveries;
  const deliveryContract = normalizeContract;
  const ruleEscalations = m.rules.flatMap((r) => r.escalation).sort();
  const ruleExceptions = m.rules.flatMap((r) => r.exceptions).sort();
  if (
    !equal(kinds.map((d) => d.kind).sort(), Object.keys(p.deliveries).sort()) ||
    !equal(m.rules.map((r) => r.id).sort(), [...new Set(Object.values(p.requirements))].sort()) ||
    !equal([...m.specification.functional].sort(), Object.keys(p.requirements).sort()) ||
    !equal(m.specification.constraints, p.constraints) ||
    !equal(m.specification.application.schedules, Object.keys(p.schedules)) ||
    !equal(m.rules.flatMap((r) => r.approvals).sort(), Object.keys(p.approvals).sort()) ||
    !Object.keys(p.escalations).every((label) => ruleEscalations.includes(label)) ||
    ruleExceptions.some((label) => !Object.hasOwn(p.hostExceptions ?? {}, label)) ||
    ruleEscalations.some((label) => !Object.hasOwn(p.escalations, label) &&
      !Object.hasOwn(p.hostEscalations ?? {}, label)) ||
    !equal(m.specification.application.webhooks, p.approvalEvent ? [p.approvalEvent] : []) ||
    kinds.some((d) => !equal(deliveryContract(p.deliveries[d.kind]), deliveryContract(d.payload)))
  )
    throw Error("Unsupported delivery or rule contract");
  for (const d of kinds)
    if (!a.flows.some((f) => f.kind === d.kind)) throw Error("Missing trigger");
  for (const flow of a.flows) {
    unique(flow.id);
    const input = deliveryContract(kinds.find((d) => d.kind === flow.kind)?.payload);
    if (!input) throw Error("Invalid delivery input contract");
    const checkedInput = input;
    const businessField = p.businessKeys?.[flow.kind];
    if (
        (businessField && (checkedInput.properties[businessField]?.type !== "string" || flow.dedupe !== businessField)) ||
      (!businessField && flow.dedupe)
    )
      throw Error("Authorization failure: business deduplication must match trusted delivery policy");
    let resultContract: Contract | undefined;
    function validateRefs(expr: Expr) {
      if (typeof expr !== "object") return;
      if ("op" in expr) {
        validateRefs(expr.a);
        validateRefs(expr.b);
      } else if (
        expr.from === "input" &&
        (expr.path.length !== 1 || !Object.hasOwn(checkedInput.properties, expr.path[0]!))
      )
        throw Error("Unknown input path");
      else if (
        expr.from === "result" &&
        (!resultContract || expr.path.length !== 1 || !Object.hasOwn(resultContract.properties, expr.path[0]!))
      )
        throw Error("Invalid service result reference");
    }
    if (p.safety?.kind === flow.kind) {
      const safety = p.safety;
      if (
        checkedInput.properties[safety.flag]?.type !== "boolean" ||
        p.tools[safety.lock]?.lock !== "acquire" ||
        p.tools[safety.notify]?.mode !== "escalate"
      )
        throw Error("Invalid safety policy");
    }
    validateRefs(flow.when);
    validateRefs(flow.unless);
    if (
      input.properties[p.subject[flow.kind]!]?.type !== "string" ||
      input.properties[p.event[flow.kind]!]?.type !== "string"
    )
      throw Error("Unbound delivery");
    const schedule = Object.values(p.schedules).find((d) => d.kind === flow.kind);
    const first = flow.steps[0]!;
    if (
      schedule &&
      (first.type !== "interval" || first.mode !== "tick" || first.rule !== schedule.rule)
    )
      throw Error("Missing schedule guard");
    let approval: string | undefined;
    for (const s of flow.steps) {
      unique(s.id);
      const rule = m.rules.find((r) => r.id === s.rule);
      if (!rule) throw Error("Unknown rule");
      rules.add(rule.id);
      if (s.type === "set") validateRefs(s.value);
      if (s.type === "reject" && flow.steps.at(-1) !== s)
        throw Error("Invalid plan structure: rejection must terminate its flow");
      if (s.type === "set" && ["due", "last", "locked"].includes(s.key))
        throw Error("Reserved field");
      if (s.type === "interval" && !Object.values(p.schedules).some((d) => d.rule === s.rule))
        throw Error("Unknown schedule");
      if (s.type === "interval" && s.mode === "tick" && (!schedule || flow.steps[0] !== s))
        throw Error("Validate schedule first");
      if ("tool" in s) {
        Object.values(s.args).forEach(validateRefs);
        const c = authorize(m, p, s.tool);
        if (c.idempotencyKey === "business" && !businessField)
          throw Error("Authorization failure: business idempotency requires trusted business identity");
        tools.add(s.tool);
        if (c.rule && c.rule !== s.rule) throw Error("Wrong capability rule");
        if (
          (c.mode === "approval" ? "approval" : c.mode === "escalate" ? "escalate" : "call") !==
            s.type ||
          !equal(
            Object.keys(s.args).sort(),
            c.input.required.filter((k) => k !== "idempotency_key").sort(),
          )
        )
          throw Error("Invalid operation");
        for (const [arg, field] of Object.entries(c.bindings)) {
          if (
            !equal(s.args[arg], { from: "input", path: [field] }) ||
            input.properties[field]?.type !== c.input.properties[arg]?.type
          )
            throw Error("Invalid binding");
        }
        if (c.mode === "approval") {
          const next = flow.steps[flow.steps.indexOf(s) + 1];
          if (
            !next ||
            !("tool" in next) ||
            p.tools[next.tool]?.protectedBy !== s.tool ||
            next.rule !== s.rule
          )
            throw Error("Approval must precede protected action");
          if (approval) throw Error("Multiple approvals");
          approval = s.tool;
        }
        if (c.protectedBy) {
          if (approval !== c.protectedBy) throw Error("Missing approval boundary");
          approval = undefined;
        }
        if (rule.approvals.length && c.mode === "write" && !c.protectedBy && c.lock !== "acquire")
          throw Error("Unprotected action");
        resultContract = c.output;
      }
    }
    if (
      flow.steps.filter((s) => s.type === "approval").length > 1 ||
      flow.steps.filter((s) => "tool" in s).length > 4
    )
      throw Error("Mutation limit");
  }
  if (p.safety) {
    const { kind, lock, notify } = p.safety;
    const safetyFlows = a.flows.filter(
      (f) =>
        f.kind === kind &&
        f.steps[0]?.type === "call" &&
        f.steps[0].tool === lock &&
        f.steps[1]?.type === "escalate" &&
        f.steps[1].tool === notify,
    );
    if (safetyFlows.length !== 1) throw Error("Missing unique safety escalation");
  }
  for (const r of m.rules) {
    const steps = a.flows.flatMap((f) => f.steps).filter((s) => s.rule === r.id);
    const exceptionCovered = (label: string) => {
      const policy = p.hostExceptions?.[label];
      if (!policy) return false;
      if (policy.kind === "input_rejection") {
        const flow = a.flows.find((f) => f.id === policy.flowId && f.kind && f.steps.some((s) => s.rule === r.id));
        const input = flow && deliveryContract(kinds.find((d) => d.kind === flow.kind)?.payload);
        const condition = flow?.when;
        if (!condition || typeof condition !== "object" || !("op" in condition)) return false;
        const isField = (value: unknown) => equal(value, { from: "input", path: [policy.field] });
        return input?.properties[policy.field]?.type === "integer" &&
          condition.op === policy.operator &&
          ((isField(condition.a) && condition.b === policy.value) ||
            (isField(condition.b) && condition.a === policy.value)) &&
          flow.steps.some((s) => s.rule === r.id && s.type === "reject");
      }
      if (policy.kind === "business_dedupe")
        return a.flows.some((f) => f.dedupe === policy.field && p.businessKeys?.[f.kind] === policy.field &&
          f.steps.some((s) => s.rule === r.id));
      return steps.some((s) => {
        if (!("tool" in s) || s.type !== "call") return false;
        const capability = p.tools[s.tool];
        return capability?.mode === "write" && capability.idempotent;
      });
    };
    if (
      !rules.has(r.id) ||
      r.exceptions.some((label) => !exceptionCovered(label)) ||
      r.approvals.some(
        (label) => !steps.some((s) => s.type === "approval" && s.tool === p.approvals[label]),
      ) ||
      r.escalation.some(
        (label) => p.hostEscalations?.[label] === "pending_uncertain"
          ? !steps.some((s) => {
              if (!("tool" in s) || s.type !== "call") return false;
              const capability = p.tools[s.tool];
              return capability?.mode === "write" && capability.idempotent;
            })
          : !steps.some((s) => s.type === "escalate" && s.tool === p.escalations[label]),
      )
    )
      throw Error("Missing rule coverage");
  }
  if (m.services.some((s) => !tools.has(s.name))) throw Error("Unused service");
  return a;
}

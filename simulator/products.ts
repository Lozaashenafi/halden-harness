import { plant, script, ask, analysis } from "./maintenance.js";
import { ScriptedProvider } from "../src/models/provider.js";
import {
  check,
  type Contract,
  type Policy,
  type Capability,
  type Plan,
} from "../src/implementation/schema.js";
import type { LocalProfile, Case } from "../src/verification/local-verifier.js";
import type { Mold, Analysis } from "../src/mold/schema.js";
import type { DeliverInput } from "../src/types/delivery.js";
import type { Call } from "../src/execution/engine.js";

function schema(fields: Record<string, "string" | "integer" | "boolean">): Contract {
  return {
    type: "object",
    additionalProperties: false,
    required: Object.keys(fields),
    properties: Object.fromEntries(Object.entries(fields).map(([k, type]) => [k, { type }])),
  };
}
const fault = schema({ asset: "string", fault_id: "string", hazard: "boolean" });
const tick = schema({ asset: "string", tick: "string" });
const book = schema({ isbn: "string", reservation: "string", stock: "integer" });
function capability(keys: string[], mode: Capability["mode"] = "write"): Capability {
  return {
    input: schema({
      ...Object.fromEntries(keys.map((k) => [k, "string"])),
      idempotency_key: "string",
    }),
    output: schema(
      mode === "approval" ? { ok: "boolean", approval_id: "string" } : { ok: "boolean" },
    ),
    mode,
    idempotent: true,
    success: "ok",
    bindings: Object.fromEntries(keys.map((k) => [k, k])),
  };
}
const work = () => capability(["asset", "fault_id"]);
function contracts(library: boolean): Policy {
  if (library)
    return {
      guardId: "library-stock-v1",
      requirements: { "Reserve or enqueue": "B1" },
      constraints: ["Stock cannot be negative"],
      schedules: {},
      approvals: {},
      escalations: {},
      deliveries: { "copy.request": book },
      subject: { "copy.request": "isbn" },
      event: { "copy.request": "reservation" },
      tools: {
        book_hold: capability(["isbn", "reservation"]),
        queue_join: capability(["isbn", "reservation"]),
      },
      guard: (name, input) =>
        Number(input.stock) >= 0 && (name === "book_hold") === Number(input.stock) > 0,
    };
  return {
    guardId: "plant-lockout-v1",
    safety: { kind: "machine.fault", flag: "hazard", lock: "plant_lock", notify: "safety_notify" },
    requirements: {
      "Lock and escalate hazardous faults": "S1",
      "Assign routine work": "R1",
      "Inspect on schedule": "I1",
    },
    constraints: ["Use virtual time"],
    schedules: { "Inspect by interval rule": { kind: "schedule.inspect", rule: "I1" } },
    approvals: { "Safety officer clearance": "safety_request" },
    escalations: { "Notify safety officer": "safety_notify" },
    deliveries: { "machine.fault": fault, "schedule.inspect": tick },
    subject: { "machine.fault": "asset", "schedule.inspect": "asset" },
    event: { "machine.fault": "fault_id", "schedule.inspect": "tick" },
    approvalEvent: "approval.decided",
    tools: {
      plant_assign: work(),
      plant_lock: { ...work(), lock: "acquire" },
      safety_notify: capability(["asset", "fault_id"], "escalate"),
      safety_request: { ...capability(["asset", "fault_id"], "approval"), reviewer: "officer" },
      cleared_dispatch: { ...work(), protectedBy: "safety_request", lock: "release" },
      inspect_asset: capability(["asset", "tick"]),
    },
    guard: (name, input, approved, locked) => {
      if (name === "plant_assign") return !locked && input.hazard === false;
      if (name === "inspect_asset") return !locked && typeof input.tick === "string";
      if (name === "plant_lock" || name === "safety_notify") return input.hazard === true;
      return input.hazard === true && locked && (name !== "cleared_dispatch" || approved);
    },
  };
}
const delivery = (kind: string, payload: Contract, response: string) => ({
  kind,
  payload,
  response,
});
function finish(input: any, library: boolean, policy: Policy): Analysis {
  const r = input.records[0];
  const base = analysis(library ? { records: [r, r] } : input);
  const spec = base.spec!;
  spec.services = Object.entries(policy.tools).map(([name, c]) => ({
    name,
    purpose: name.replaceAll("_", " "),
    scope: "app",
    behavior: "write",
    idempotency: "Replay by idempotency_key",
    onError: "Stop on unconfirmed response",
  }));
  if (!library) {
    const routine = input.records[2];
    base.rules.push({
      ...base.rules[1]!,
      id: "R1",
      requirement: routine.requirement,
      evidence: [routine.id],
      action: routine.answer,
      condition: "Unlocked non-hazardous fault",
      reason: routine.reason,
      priority: 3,
    });
    spec.reason = "Implement fault routing, clearance and periodic inspection";
    spec.application.deliveries = [
      delivery("machine.fault", fault, "Assign or wait for safety clearance"),
      delivery("schedule.inspect", tick, "Inspect when due"),
    ];
    spec.application.webhooks = ["approval.decided"];
    spec.functional = [
      "Lock and escalate hazardous faults",
      "Assign routine work",
      "Inspect on schedule",
    ];
    return base;
  }
  return {
    kind: "finish",
    spec: {
      ...spec,
      objective: "Manage book reservations",
      functional: ["Reserve or enqueue"],
      constraints: ["Stock cannot be negative"],
      reason: r.answer,
      evidence: [r.id],
      application: {
        deliveries: [delivery("copy.request", book, "Held or queued")],
        schedules: [],
        webhooks: [],
        state: ["Remaining copies", "Queue reference"],
        virtualTime: "Order requests by event time",
        health: "Respond synchronously",
      },
      verification: {
        metrics: ["Reservations served"],
        acceptance: ["Queue unavailable titles"],
        coverage: ["Both stock branches"],
        invariants: ["Never hold unavailable copies"],
        examples: [{ example: r.answer, evidence: r.id }],
        duplicates: ["Replay reservation"],
        failures: ["Catalog unavailable"],
      },
    },
    rules: [
      {
        id: "B1",
        condition: "Stock availability",
        action: r.answer,
        priority: 1,
        precedence: "Stock first",
        requirement: r.requirement,
        evidence: [r.id],
        source: "confirmed",
        approvals: [],
        exceptions: [],
        escalation: [],
        reason: r.reason,
      },
    ],
    remove: [],
    gaps: [],
    contradictions: [],
  };
}
const ref = (k: string) => ({ from: "input" as const, path: [k] });
const argumentsFor = (...keys: string[]) => Object.fromEntries(keys.map((k) => [k, ref(k)]));
export function propose(m: Mold): Plan {
  const common = { schemaVersion: 1 as const, moldVersion: m.version, unsupported: [] };
  if (m.rules[0]!.id === "B1") {
    const args = argumentsFor("isbn", "reservation"),
      rule = "B1",
      kind = "copy.request";
    return {
      ...common,
      flows: [
        {
          id: "hold",
          kind,
          when: { op: "gt", a: ref("stock"), b: 0 },
          unless: false,
          summary: "Held",
          steps: [
            { id: "reserve", rule, type: "call", tool: "book_hold", args },
            {
              id: "inventory",
              type: "set",
              key: "remaining",
              value: { op: "sub", a: ref("stock"), b: 1 },
              rule,
            },
          ],
        },
        {
          id: "wait",
          kind,
          when: { op: "eq", a: ref("stock"), b: 0 },
          unless: false,
          summary: "Queued",
          steps: [
            { id: "enqueue", rule, type: "call", tool: "queue_join", args },
            { id: "remember", rule, type: "set", key: "queued", value: ref("reservation") },
          ],
        },
      ],
    };
  }
  const days = Number(/^Inspect every (\d+) days\.$/.exec(m.rules[1]!.action)?.[1]);
  const args = argumentsFor("asset", "fault_id"),
    kind = "machine.fault",
    rule = "S1";
  return {
    ...common,
    flows: [
      {
        id: "routine",
        kind,
        when: true,
        unless: false,
        summary: "Assigned",
        steps: [
          { id: "dispatch", type: "call", tool: "plant_assign", args, rule: "R1" },
          { id: "start", type: "interval", days, mode: "start", rule: "I1" },
        ],
      },
      {
        id: "hazard",
        kind,
        when: ref("hazard"),
        unless: false,
        summary: "Cleared",
        steps: [
          { id: "lock", rule, type: "call", tool: "plant_lock", args },
          { id: "notify", rule, type: "escalate", tool: "safety_notify", args },
          { id: "request", rule, type: "approval", tool: "safety_request", args },
          { id: "clear", rule, type: "call", tool: "cleared_dispatch", args },
          { id: "restart", type: "interval", days, mode: "start", rule: "I1" },
        ],
      },
      {
        id: "check",
        kind: "schedule.inspect",
        when: true,
        unless: false,
        summary: "Inspected",
        steps: [
          { id: "advance", rule: "I1", type: "interval", days, mode: "tick" },
          {
            id: "inspect",
            rule: "I1",
            type: "call",
            tool: "inspect_asset",
            args: argumentsFor("asset", "tick"),
          },
        ],
      },
    ],
  };
}
export const epoch = "2026-01-02T12:00:00Z";
export function event(id: string, hazard = false, asset = id): DeliverInput {
  return {
    request_id: id,
    product_id: "desk",
    kind: "machine.fault",
    virtual_now: epoch,
    payload: { asset, fault_id: id, hazard },
  };
}
export function reservation(id: string, stock: number): DeliverInput {
  return { ...event(id), kind: "copy.request", payload: { reservation: id, isbn: "Novel", stock } };
}
export function cases(m: Mold): Case[] {
  if (m.rules[0]!.id === "B1")
    return [
      {
        id: "available",
        input: reservation("one", 3),
        status: "handled",
        summary: "Held",
        calls: [["book_hold", { isbn: "Novel", reservation: "one" }]],
        state: { remaining: 2 },
      },
      {
        id: "empty",
        input: reservation("two", 0),
        status: "handled",
        summary: "Queued",
        calls: [["queue_join", { isbn: "Novel", reservation: "two" }]],
        state: { queued: "two" },
      },
      { id: "invalid", input: reservation("bad", -1), status: "rejected", calls: [], state: {} },
    ];
  const days = Number(m.rules[1]!.action.split(" ")[2]);
  const due = Date.parse(epoch) + days * 86400000;
  const scheduled = (id: string, time: number) => ({
    ...event(id),
    kind: "schedule.inspect",
    payload: { tick: id, asset: "A" },
    virtual_now: new Date(time).toISOString(),
  });
  const hazard = (id: string, approve: Case["approve"]): Case => ({
    id,
    input: event(id, true),
    status: "deferred",
    approve,
    calls: [
      "plant_lock",
      "safety_notify",
      "safety_request",
      ...(approve === "approved" ? ["cleared_dispatch"] : []),
    ].map((name) => [name, { asset: id, fault_id: id }]),
    state: approve === "approved" ? { due } : {},
  });
  return [
    {
      id: "routine",
      input: event("A"),
      status: "handled",
      summary: "Assigned",
      calls: [["plant_assign", { asset: "A", fault_id: "A" }]],
      state: { due },
    },
    {
      id: "early",
      input: scheduled("early", due - 1),
      status: "rejected",
      calls: [],
      state: { due },
    },
    {
      id: "due",
      input: scheduled("due", due),
      status: "handled",
      summary: "Inspected",
      calls: [["inspect_asset", { asset: "A", tick: "due" }]],
      state: { due: due + days * 86400000 },
    },
    hazard("B", "approved"),
    hazard("C", "rejected"),
    { id: "locked", input: event("blocked", false, "C"), status: "rejected", calls: [], state: {} },
    {
      id: "outage",
      input: event("D"),
      status: "rejected",
      fail: true,
      calls: [["plant_assign", { asset: "D", fault_id: "D" }]],
      state: {},
    },
  ];
}
export async function fixture(domain: "plant" | "library" = "plant", interval = 14) {
  const library = domain === "library",
    policy = contracts(library);
  for (const [name, c] of Object.entries(policy.tools)) {
    c.rule = library
      ? "B1"
      : name === "plant_assign"
        ? "R1"
        : name === "inspect_asset"
          ? "I1"
          : "S1";
  }
  const effects: Case["calls"] = [];
  const faults = { invalid: false, lost: false };
  function fake(live = false): Call {
    const seen = new Map<string, unknown>(),
      locked = new Set<unknown>();
    return async (name, args) => {
      const key = String(args.idempotency_key);
      check(policy.tools[name]!.input, args);
      if (seen.has(key)) return seen.get(key);
      if (name === "plant_lock") locked.add(args.asset);
      if (name === "plant_assign" && locked.has(args.asset)) throw Error("Locked");
      if (name === "cleared_dispatch") locked.delete(args.asset);
      const result =
        name === "safety_request"
          ? { ok: true, approval_id: "permit-" + args.fault_id }
          : { ok: true };
      seen.set(key, result);
      if (live) {
        effects.push([name, args]);
        if (faults.lost) return null;
        if (faults.invalid) return { ok: "yes" };
      }
      return result;
    };
  }
  const tools = Object.entries(policy.tools).map(([name, c]) => ({
    name,
    description: name.replaceAll("_", " "),
    inputSchema: c.input,
    outputSchema: c.output,
  }));
  const p = await plant(interval, { library, tools, call: fake(true) });
  if (library)
    Object.assign(p.order, {
      client_name: "Cedar Library",
      request_text: "Fulfil book reservations",
      run_id: "library-run",
    });
  const local: LocalProfile = {
    endpoint: new URL(p.order.world.mcp_url).href,
    policy,
    cases,
    fake,
  };
  const prompts: any[] = [];
  const provider = new ScriptedProvider((input) => {
    prompts.push(structuredClone(input));
    if (input.stage === "implement") return propose(input.mold);
    if (library && !input.records.length)
      return ask(
        input.context.people[0].id,
        "availability",
        "How does stock determine reservation fulfilment?",
      );
    if (!input.parent && !library && input.records.length === 2)
      return ask(
        input.context.people[1].id,
        "routine dispatch",
        "What is the routine dispatch policy?",
      );
    if (!input.parent && (library || input.records.length === 3))
      return finish(input, library, policy);
    return script(input);
  });
  return { ...p, local, provider, effects, faults, prompts };
}

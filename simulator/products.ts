import { maintenanceGuard, libraryGuard } from "../src/standalone/guards.js";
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
function capability(
  keys: string[],
  mode: Capability["mode"] = "write",
  idempotencyKey: Capability["idempotencyKey"] = "delivery",
): Capability {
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
    idempotencyKey,
    success: "ok",
    bindings: Object.fromEntries(keys.map((k) => [k, k])),
  };
}
const work = () => capability(["asset", "fault_id"]);
function contracts(library: boolean): Policy {
  if (library)
    return {
      guardId: "library-stock-v1",
      publicationRules: { B1: "fulfill" },
      requirements: { "Reserve or enqueue": "B1" },
      businessKeys: { "copy.request": "reservation" },
      constraints: ["Stock cannot be negative"],
      schedules: {},
      approvals: {},
      escalations: {},
      hostEscalations: {
        "Uncertain outcomes remain pending for librarian reconciliation.": "pending_uncertain",
      },
      hostExceptions: {
        "Negative stock is rejected before any service call, with no inventory, queue or reservation change.": {
          kind: "input_rejection", field: "stock", operator: "lt", value: 0, flowId: "rejectNegativeStock",
        },
        "A repeated reservation ID replays its stored outcome without another mutation.": {
          kind: "business_dedupe", field: "reservation",
        },
        "A definite failure is rejected; an uncertain outcome stays pending, with no success claim and no alternate service call.": {
          kind: "unconfirmed_stop",
        },
      },
      deliveries: { "copy.request": book },
      subject: { "copy.request": "isbn" },
      event: { "copy.request": "reservation" },
      tools: {
        book_hold: capability(["isbn", "reservation"], "write", "business"),
        queue_join: capability(["isbn", "reservation"], "write", "business"),
      },
      guard: libraryGuard,
    };
  return {
    guardId: "plant-lockout-v1",
    publicationRules: { R1: "fulfill", I1: "fulfill", S1: "fulfill" },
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
    guard: maintenanceGuard,
  };
}
const delivery = (kind: string, payload: Contract, response: string) => ({
  kind,
  payload,
  response,
});
function finish(input: any, library: boolean, policy: Policy): Analysis {
  const rows = input.records as any[];
  const r = rows[0];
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
      // Every answered question grounds the specification. The library policy
      // allows one publication rule (B1), so the other answers support the
      // specification and its examples instead of inventing extra rules.
      evidence: rows.map((row) => row.id),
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
        examples: rows.map((row) => ({ example: row.answer, evidence: row.id })),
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
          dedupe: "reservation",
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
          dedupe: "reservation",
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
  const bindProduct = (c: Case): Case => ({
    ...c,
    input: { ...c.input, product_id: m.productId },
  });
  if (m.rules[0]!.id === "B1") {
    const suite: Case[] = [
      {
        id: "available",
        input: reservation("one", 3),
        status: "handled",
        calls: [["book_hold", { isbn: "Novel", reservation: "one" }]],
        state: { remaining: 2 },
      },
      {
        id: "empty",
        input: reservation("two", 0),
        status: "handled",
        calls: [["queue_join", { isbn: "Novel", reservation: "two" }]],
        state: { queued: "two" },
      },
      { id: "invalid", input: reservation("bad", -1), status: "rejected", calls: [], state: {} },
    ];
    return suite.map(bindProduct);
  }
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
  const suite: Case[] = [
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
  return suite.map(bindProduct);
}
/**
 * The six questions the demo host asks the librarian. The first one carries the
 * fulfilment rule; the rest check authorization, input, duplicates, failures
 * and the pending list.
 */
export const LIBRARY_QUESTIONS = [
  "How does stock determine reservation fulfilment?",
  "Who may send a reservation request, and what approval is needed?",
  "How must the app handle a request with a missing field or a negative stock value?",
  "What must happen when the same reservation ID arrives twice?",
  "What must the app do when a service call fails or its outcome is uncertain?",
  "What does the librarian see for a reservation that stays pending?",
];

export async function fixture(
  domain: "plant" | "library" = "plant",
  interval = 14,
  worldPort?: number,
  /** A live demo replaces the scripted person replies with a real model. */
  options: {
    reply?: (persona: string, question: string) => string | Promise<string>;
    /** The interview the scripted planner asks, in order. Defaults to the library list. */
    questions?: string[];
  } = {},
) {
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
  const effects: NonNullable<Case["calls"]> = [];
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
  const p = await plant(interval, {
    library,
    tools,
    call: fake(true),
    port: worldPort,
    ...(library
      ? {
          interview: {
            people: [{ id: "shelf-83", role: "Librarian" }],
            brief: "Cedar Library handles fictional copy reservations through its verified catalog service.",
            reply: options.reply ?? ((_persona: string, question: string) => {
              const q = question.toLowerCase();
              if (/negative|below zero|less than zero|stock\s*<\s*0/.test(q))
                return "A negative stock value is invalid. Reject the request before calling book_hold or queue_join and do not change inventory, queue, or reservation state. The catalog value must be nonnegative; ask the librarian to correct it.";
              if (/duplicate|repeat|idempot|twice|same reservation id|reservation id arrives/.test(q) && /fail|uncertain|response|outcome|recover|timeout|times out|ok:false|ok false/.test(q))
                return "A repeated reservation ID replays its stored outcome without another mutation; idempotency_key equals that ID. Definite failures are rejected, uncertain outcomes remain pending for librarian reconciliation, and neither permits a success claim or alternate service call. A well-formed request is already authorized at ingress. book_hold is used once only for positive stock; queue_join is used for zero stock."
              if (/author|approv|permission|who may/.test(q))
                return "A well-formed copy.request is authorized at ingress; no additional approval is required. Missing identifiers or negative stock are rejected before any service call.";
              if (/stock|availab|hold|queue|reserve|fulfil/.test(q))
                return "For stock > 0 call book_hold once; only confirmed success reduces remaining stock by one. For stock = 0 call queue_join once and never book_hold. Both use the supplied ISBN and reservation ID.";
              if (/duplicate|repeat|idempot|twice|same reservation id|reservation id arrives|request id/.test(q))
                return "A repeated reservation ID replays its stored outcome and must not repeat a mutation. The idempotency_key is exactly the reservation ID; automatic retries are disabled.";
              if (/fail|error|uncertain|response|outcome|recover|timeout|times out|ok:false|ok false/.test(q))
                return "A definite service failure is rejected; an uncertain result is pending for librarian reconciliation. Never claim success or call the alternate service after failure. Success requires confirmation and durable state.";
              if (/state|persist|remaining|catalog/.test(q))
                return "The verified catalog supplies current nonnegative stock. Persist the reservation outcome; decrement remaining stock only after a confirmed book_hold. Queue outcomes do not decrement stock.";
              return "Requests contain an ISBN, unique reservation ID, and catalog stock. Reject malformed or negative stock before service calls. Positive stock uses one confirmed book_hold; zero stock uses one queue_join. No automatic retry is allowed.";
            }),
          },
        }
      : {}),
  });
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
    const requiredLabels = Object.keys(input.implementationContract?.requirements ?? {});
    if (requiredLabels.length && !input.parent) {
      if (library) {
        // The demo interview is one ordered list, so a viewer sees the same six
        // questions and a fresh answer to each one.
        const questions = options.questions ?? LIBRARY_QUESTIONS.slice(0, 1);
        if (input.records.length < questions.length)
          return ask(
            input.context.people[0].id,
            requiredLabels[0]!,
            questions[input.records.length]!,
          );
        return finish(input, library, policy);
      }
      if (!library && input.records.length < 3) {
        const questionIndex = [0, 2, 1][input.records.length]!;
        const questions = [
          "What must happen if a technician finds exposed wiring?",
          "After safety clearance, how often should the asset be inspected?",
          "What is the routine dispatch policy?",
        ];
        const personaIndex = input.records.length === 0 ? 0 : 1;
        return ask(input.context.people[personaIndex].id, requiredLabels[questionIndex]!, questions[input.records.length]!);
      }
      if (input.records.length === 3) return finish(input, library, policy);
    }
    if (library && !input.records.length)
      return ask(
        input.context.people[0].id,
        "Reserve or enqueue",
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

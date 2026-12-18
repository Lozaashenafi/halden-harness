import { plant, ask } from "./maintenance.js";
import { ScriptedProvider } from "../src/models/provider.js";
import type { Contract, Policy, Plan } from "../src/implementation/schema.js";
import type { Analysis } from "../src/mold/schema.js";
import type { Call } from "../src/execution/engine.js";
import type { LocalProfile } from "../src/verification/local-verifier.js";

const contract = (properties: Contract["properties"]): Contract => ({
  type: "object",
  additionalProperties: false,
  required: Object.keys(properties),
  properties,
});
const string = { type: "string" } as const;
const payload = contract({ slot: string, customer: string, event: string, appointment: string });
const input = contract({ ...payload.properties, idempotency_key: string });
const output = contract({ ok: { type: "boolean" } });
const rules = { book: "A1", cancel: "A2" } as const;
const requirements = {
  "Book a free future slot": "A1",
  "Cancel the customer's own future booking": "A2",
};
const constraints = ["Use virtual time and preserve slot ownership"];
// One representation serves both the interpreter's subject keys and the service's slot keys.
function slotTime(slot: unknown): number {
  if (typeof slot !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(slot)) return NaN;
  const at = Date.parse(slot);
  return Number.isFinite(at) && new Date(at).toISOString() === slot.replace(/Z$/, ".000Z")
    ? at
    : NaN;
}
const policy: Policy = {
  guardId: "calendar-owner-v2",
  requirements,
  constraints,
  schedules: {},
  approvals: {},
  escalations: {},
  deliveries: { "slot.book": payload, "slot.cancel": payload },
  subject: { "slot.book": "slot", "slot.cancel": "slot" },
  event: { "slot.book": "event", "slot.cancel": "event" },
  tools: Object.fromEntries(
    (["book", "cancel"] as const).map((op) => [
      "calendar_" + op,
      {
        input,
        output,
        mode: "write",
        idempotent: true,
        success: "ok",
        rule: rules[op],
        bindings: Object.fromEntries(payload.required.map((k) => [k, k])),
      },
    ]),
  ),
  guard: (tool, input, _approved, _locked, { at, state }) => {
    const slot = slotTime(input.slot);
    if (!Number.isFinite(slot) || slot <= at) return false;
    if (tool === "calendar_book") return state.booked !== true;
    return (
      tool === "calendar_cancel" &&
      state.booked === true &&
      state.customer === input.customer &&
      state.appointment === input.appointment
    );
  },
};

function service(): Call {
  const slots = new Map<unknown, { customer: unknown; appointment: unknown }>();
  const receipts = new Map<unknown, { ok: boolean }>();
  return async (tool, args) => {
    if (!Number.isFinite(slotTime(args.slot))) return { ok: false };
    const old = receipts.get(args.idempotency_key);
    if (old) return old;
    const booking = slots.get(args.slot);
    const success =
      tool === "calendar_book"
        ? !booking
        : booking?.customer === args.customer && booking?.appointment === args.appointment;
    if (success) {
      if (tool === "calendar_book")
        slots.set(args.slot, { customer: args.customer, appointment: args.appointment });
      else slots.delete(args.slot);
    }
    const result = { ok: success };
    receipts.set(args.idempotency_key, result);
    return result;
  };
}

export async function appointment() {
  const live = service();
  const people = [
    { id: "reception-62", role: "Reception coordinator" },
    { id: "records-47", role: "Records custodian" },
  ];
  const answers = [
    "Book an available slot strictly after virtual now.",
    "Cancel only an existing future appointment for its recorded customer and appointment ID.",
  ];
  const tools = Object.entries(policy.tools).map(([name, c]) => ({
    name,
    description: name,
    inputSchema: c.input,
    outputSchema: c.output,
  }));
  const p = await plant(14, {
    library: false,
    tools,
    call: live,
    interview: {
      people,
      brief: "Manage studio appointments",
      reply: (persona) => answers[people.findIndex((row) => row.id === persona)] ?? "",
    },
  });
  Object.assign(p.order, {
    run_id: "calendar-run",
    order_id: "calendar",
    client_name: "Birch Studio",
    request_text: "Book or cancel future sessions while preserving slot ownership",
  });
  const spec: Analysis["spec"] = {
    objective: "Manage future sessions",
    functional: Object.keys(requirements),
    constraints,
    services: tools.map(({ name }) => ({
      name,
      purpose: name,
      scope: "app",
      behavior: "write",
      idempotency: "Replay stable key",
      onError: "Stop for reconciliation",
    })),
    application: {
      deliveries: Object.entries(policy.deliveries).map(([kind, fields]) => ({
        kind,
        payload: fields,
        response: "Booking outcome",
      })),
      schedules: [],
      webhooks: [],
      state: ["Slot owner and appointment"],
      virtualTime: "Compare the requested slot to virtual now",
      health: "Respond synchronously",
    },
    verification: {
      metrics: ["Appointments processed"],
      acceptance: ["Book and cancel"],
      coverage: ["Each operation"],
      invariants: ["No past appointments"],
      examples: [],
      duplicates: ["Stable event ID"],
      failures: ["Service uncertainty"],
    },
    reason: "Apply calendar instructions from both owners",
    evidence: [],
  };
  const provider = new ScriptedProvider((i) => {
    if (i.stage === "implement") {
      const ref = (field: string) => ({ from: "input" as const, path: [field] });
      const plan: Plan = {
        schemaVersion: 1,
        moldVersion: i.mold.version,
        unsupported: [],
        flows: (["book", "cancel"] as const).map((op) => ({
          id: op,
          kind: "slot." + op,
          when: true,
          unless: false,
          summary: op === "book" ? "Booked" : "Cancelled",
          steps: [
            {
              id: op + "-tool",
              rule: rules[op],
              type: "call",
              tool: "calendar_" + op,
              args: Object.fromEntries(payload.required.map((k) => [k, ref(k)])),
            },
            {
              id: op + "-status",
              rule: rules[op],
              type: "set",
              key: "booked",
              value: op === "book",
            },
            ...(op === "book"
              ? ["customer", "appointment"].map((field) => ({
                  id: "store-" + field,
                  rule: rules[op],
                  type: "set" as const,
                  key: field,
                  value: ref(field),
                }))
              : []),
          ],
        })),
      };
      return plan;
    }
    const rows = i.records;
    if (rows.length < 2)
      return ask(
        people[rows.length]!.id,
        ["Booking", "Cancellation"][rows.length]!,
        ["When may reception book a slot?", "Who may cancel a booked session?"][rows.length]!,
      );
    return {
      kind: "finish",
      spec: { ...spec, evidence: rows.map((r: { id: string }) => r.id) },
      rules: Object.values(rules).map((id, index) => ({
        id,
        requirement: rows[index].requirement,
        action: rows[index].answer,
        condition: index ? "Existing future slot" : "Available future slot",
        priority: 1,
        precedence: "Owner and slot first",
        exceptions: [],
        approvals: [],
        escalation: [],
        source: "confirmed",
        evidence: [rows[index].id],
        reason: rows[index].reason,
      })),
      remove: [],
      gaps: [],
      contradictions: [],
    };
  });
  const { guard, ...definitions } = policy;
  const local: LocalProfile = {
    endpoint: new URL(p.order.world.mcp_url).href,
    policy: { ...structuredClone(definitions), guard },
    fake: service,
    cases: () => {
      const slot = "2026-01-22T12:00:00Z";
      return (["book", "cancel"] as const).map((op) => {
        const payload = { slot, customer: "regular", appointment: "example", event: op };
        return {
          id: op,
          input: {
            product_id: "calendar",
            request_id: op,
            kind: "slot." + op,
            virtual_now: "2026-01-21T12:00:00Z",
            payload,
          },
          status: "handled",
          calls: [["calendar_" + op, payload]],
          state: { booked: op === "book" },
        };
      });
    },
  };
  return { ...p, local, provider };
}

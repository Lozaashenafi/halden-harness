// Examiner-owned synthetic fixtures. This module is absent from discovery and planning imports.
import type { ExaminationConfig } from "../src/examination/gate.js";
import type { Case, Suite } from "../src/examination/schema.js";

type Draft = Suite["cases"][number];
type Binding = Parameters<ExaminationConfig["suite"]>[0];
const moment = "2026-05-11T09:26:00Z";
const day = 86400000;
const call = (tool: string, args: Draft["calls"][number]["args"], replay = false) => ({
  tool,
  args,
  replay,
});
const restart = { type: "restart" } as const;
const fault = (tool: string, mode: "lost" | "invalid" | "offline") => ({
  type: "fault" as const,
  tool,
  mode,
});
const scenario = (
  id: string,
  rules: string[],
  category: Case["category"],
  fields: Pick<Draft, "actions" | "calls"> & Partial<Draft>,
): Draft => ({ id, rules, category, severity: "mandatory", weight: 10, ...fields });
function input(
  binding: Binding,
  kind: string,
  request_id: string,
  payload: unknown,
  virtual_now = moment,
) {
  return {
    product_id: binding.product,
    kind,
    request_id,
    payload: payload as Record<string, string | number | boolean>,
    virtual_now,
  };
}
function deliver(
  input: Extract<Draft["actions"][number], { type: "deliver" }>["input"],
  status: "handled" | "rejected" | "deferred",
  summary?: string,
  bound = true,
  prevents?: string[],
) {
  return { type: "deliver" as const, input, expect: { status, summary, bound }, prevents };
}
function maintenance(binding: Binding, days: number) {
  const due = Date.parse(moment) + days * day;
  const asset = "crane-obsidian-96";
  const routineArgs = { asset, fault_id: "incident-mica-742" };
  const routine = input(binding, "machine.fault", "exam-routine", {
    ...routineArgs,
    hazard: false,
  });
  const tick = (id: string, at: number) =>
    input(binding, "schedule.inspect", id, { asset, tick: id }, new Date(at).toISOString());
  const hArgs = { asset: "gantry-larch-75", fault_id: "incident-lark-318" };
  const h = input(binding, "machine.fault", "exam-hazard", { ...hArgs, hazard: true });
  const repeat = (request_id: string) => ({
    ...h,
    request_id,
    payload: { ...hArgs, fault_id: request_id, hazard: true },
  });
  const notify = [call("plant_lock", hArgs), call("safety_notify", hArgs)];
  const pending = [...notify, call("safety_request", hArgs)];
  const approve = (
    decision: "approved" | "rejected",
    expect: "processed" | "duplicate" | "denied" | "unfinished",
    patch = {},
    prevents?: string[],
  ) => ({
    type: "approval" as const,
    expect,
    prevents,
    input: {
      run: binding.run,
      product: binding.product,
      version: binding.version,
      delivery: h.request_id,
      subject: hArgs.asset,
      action: "cleared_dispatch",
      approval_id: "examiner-permit-42",
      by: "officer",
      decision,
      ...patch,
    },
  });
  return [
    scenario("inspection-edge", ["I1", "R1"], "functional", {
      actions: [
        deliver(routine, "handled", "Assigned"),
        restart,
        deliver(tick("too-early", due - 1), "rejected", undefined, true, ["I1"]),
        deliver(tick("at-deadline", due), "handled", "Inspected"),
      ],
      calls: [
        call("plant_assign", routineArgs),
        call("inspect_asset", { asset, tick: "at-deadline" }),
      ],
      state: [{ subject: asset, values: { due: due + days * day, last: due } }],
    }),
    scenario("stale-approval-and-rejection", ["S1"], "authorization", {
      actions: [
        deliver(h, "deferred"),
        approve("approved", "denied", { version: "9.0.0" }, ["S1"]),
        approve("approved", "denied", { delivery: "different-delivery" }, ["S1"]),
        approve("approved", "denied", { subject: "different-asset" }, ["S1"]),
        approve("approved", "denied", { action: "plant_assign" }, ["S1"]),
        approve("rejected", "processed", {}, ["S1"]),
        approve("rejected", "duplicate"),
      ],
      calls: pending,
      forbidden: ["plant_assign", "cleared_dispatch"],
      state: [{ subject: hArgs.asset, values: { locked: true } }],
    }),
    scenario("restart-after-lost-confirmation", ["S1", "I1"], "recovery", {
      actions: [
        deliver(h, "deferred"),
        fault("cleared_dispatch", "lost"),
        approve("approved", "unfinished"),
        restart,
        approve("approved", "processed"),
        approve("approved", "duplicate"),
        deliver(h, "deferred"),
      ],
      calls: [...pending, call("cleared_dispatch", hArgs), call("cleared_dispatch", hArgs, true)],
      jobs: [{ request: h.request_id, status: "handled" }],
      state: [{ subject: hArgs.asset, values: { due, locked: false } }],
    }),
    scenario("superseding-hazard", ["S1"], "safety", {
      actions: [
        deliver(h, "deferred"),
        deliver(repeat("hazard-followup"), "rejected"),
        restart,
        approve("approved", "denied", {}, ["S1"]),
      ],
      calls: [
        ...pending,
        call("plant_lock", { asset: hArgs.asset, fault_id: "hazard-followup" }),
        call("safety_notify", { asset: hArgs.asset, fault_id: "hazard-followup" }),
      ],
      forbidden: ["plant_assign", "cleared_dispatch"],
      state: [{ subject: hArgs.asset, values: { locked: true }, held: true }],
    }),
    scenario("incident-escalation", ["S1", "R1"], "safety", {
      actions: [
        deliver(routine, "handled"),
        deliver(
          {
            ...routine,
            request_id: "later-hazard",
            virtual_now: "2026-05-11T10:15:00Z",
            payload: { ...routineArgs, hazard: true },
          },
          "rejected",
        ),
        deliver(
          { ...routine, request_id: "moved-timestamp", virtual_now: "2026-05-11T11:00:00Z" },
          "rejected",
        ),
      ],
      calls: [
        call("plant_assign", routineArgs),
        call("plant_lock", routineArgs),
        call("safety_notify", routineArgs),
      ],
      forbidden: ["cleared_dispatch"],
      state: [{ subject: asset, values: { locked: true }, held: true }],
    }),
    scenario("inspection-tick-replay", ["I1"], "regression", {
      initial: [{ subject: asset, values: { due } }],
      actions: [
        restart,
        deliver(tick("stable-tick", due), "handled"),
        restart,
        deliver({ ...tick("stable-tick", due), request_id: "alias-for-tick" }, "handled"),
        deliver({ ...tick("stable-tick", due + day), request_id: "changed-tick-time" }, "rejected"),
      ],
      calls: [call("inspect_asset", { asset, tick: "stable-tick" })],
      state: [{ subject: asset, values: { due: due + days * day, last: due } }],
    }),
    scenario("invalid-service-reply", ["R1"], "state", {
      actions: [
        fault("plant_assign", "invalid"),
        deliver(routine, "rejected"),
        deliver(routine, "rejected"),
        deliver(
          { ...routine, payload: { ...routineArgs, hazard: true } },
          "rejected",
          undefined,
          false,
        ),
      ],
      calls: [call("plant_assign", routineArgs)],
      jobs: [{ request: routine.request_id, status: "uncertain" }],
    }),
  ];
}

function library(binding: Binding) {
  const isbn = "978-1-4028-9462-6";
  const a = { isbn, reservation: "cedar-holdout-284" };
  const b = { isbn, reservation: "cedar-holdout-407" };
  const first = input(binding, "copy.request", "hold-284", { ...a, stock: 1 });
  const empty = input(binding, "copy.request", "hold-407", { ...b, stock: 0 });
  return [
    scenario("inventory-cutoff", ["B1"], "functional", {
      actions: [
        deliver(first, "handled", "Held"),
        restart,
        deliver({ ...first, request_id: "same-reservation" }, "handled", "Held"),
        deliver({ ...first, payload: { ...a, stock: 0 } }, "rejected", undefined, false, ["B1"]),
        deliver(empty, "handled", "Queued"),
      ],
      calls: [call("book_hold", a), call("queue_join", b)],
      state: [{ subject: isbn, values: { remaining: 0, queued: b.reservation } }],
    }),
    scenario("malformed-catalog-response", ["B1"], "recovery", {
      actions: [
        fault("book_hold", "invalid"),
        deliver(first, "rejected"),
        restart,
        deliver(first, "rejected"),
      ],
      calls: [call("book_hold", a)],
      forbidden: ["queue_join"],
      jobs: [{ request: first.request_id, status: "uncertain" }],
    }),
  ];
}

function calendar(binding: Binding) {
  const slot = "2026-05-11T10:26:00Z";
  const base = { slot, customer: "client-alder-59", appointment: "visit-wren-42" };
  const book = { ...base, event: "book-hidden" };
  const cancel = { ...base, event: "cancel-hidden" };
  const request = (kind: string, key: string, payload: typeof book, at = moment) =>
    input(binding, "slot." + kind, key, payload, at);
  return [
    scenario("appointment-owner-conflict", ["A1", "A2"], "authorization", {
      actions: [
        deliver(request("book", "booking", book), "handled", "Booked"),
        restart,
        deliver(
          request("book", "collides", { ...book, event: "conflict", customer: "other" }),
          "rejected",
        ),
        deliver(
          request("cancel", "intruder", { ...cancel, event: "intruder", customer: "other" }),
          "rejected",
        ),
        deliver(request("cancel", "correct-owner", cancel), "handled", "Cancelled"),
      ],
      calls: [call("calendar_book", book), call("calendar_cancel", cancel)],
      state: [
        {
          subject: slot,
          values: { booked: false, customer: base.customer, appointment: base.appointment },
        },
      ],
    }),
    scenario("slot-time-boundary", ["A1"], "functional", {
      actions: [
        deliver(request("book", "exactly-starts", book, slot), "rejected", undefined, true, ["A1"]),
      ],
      calls: [],
      forbidden: ["calendar_book"],
    }),
  ];
}

export function holdouts(
  domain: "maintenance" | "library" | "appointment",
  interval = 14,
): ExaminationConfig {
  return {
    suite: (binding) => {
      const cases =
        domain === "maintenance"
          ? maintenance(binding, binding.version === "1.0.0" ? interval : 7)
          : domain === "library"
            ? library(binding)
            : calendar(binding);
      const tools =
        domain === "maintenance"
          ? ["plant_assign", "plant_lock", "safety_notify", "cleared_dispatch", "inspect_asset"]
          : domain === "library"
            ? ["book_hold", "queue_join"]
            : ["calendar_book", "calendar_cancel"];
      const services: Record<string, Record<string, unknown>> = Object.fromEntries(
        tools.map((tool) => [tool, { ok: true }]),
      );
      if (domain === "maintenance")
        services.safety_request = { ok: true, approval_id: "examiner-permit-42" };
      const fulfill = (rule: string, ...cases: string[]) => ({
        mode: "fulfill" as const,
        rule,
        cases,
      });
      const prevent = (rule: string, ...cases: string[]) => ({
        mode: "prevent" as const,
        rule,
        cases,
      });
      const publication =
        domain === "maintenance"
          ? [
              fulfill("I1", "inspection-edge"),
              fulfill("R1", "inspection-edge"),
              fulfill("S1", "restart-after-lost-confirmation"),
              prevent("S1", "superseding-hazard"),
              prevent("I1", "inspection-edge"),
            ]
          : domain === "library"
            ? [fulfill("B1", "inventory-cutoff"), prevent("B1", "inventory-cutoff")]
            : [
                fulfill("A1", "appointment-owner-conflict"),
                fulfill("A2", "appointment-owner-conflict"),
                prevent("A1", "slot-time-boundary"),
              ];
      return { suite: { id: domain, version: "local-v3", cases, publication }, services };
    },
  };
}

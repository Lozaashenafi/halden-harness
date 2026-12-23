import http from "node:http";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { ScriptedProvider } from "../src/models/provider.js";
import type { OrderInput } from "../src/types/order.js";
import type { Analysis } from "../src/mold/schema.js";

export const inspection = "inspection interval",
  lockout = "safety lockout";
export const ask = (personaId: string, requirement: string, question: string) => ({
  kind: "ask",
  personaId,
  question,
  requirement,
  reason: "Confirm " + requirement + " with its owner",
  priority: requirement === lockout ? "high" : "normal",
});
export function analysis(input: any): Analysis {
  const [safety, timing] = input.records;
  const makeRule = (r: any, id: string) => ({
    id,
    requirement: r.requirement,
    action: r.answer,
    condition: id === "S1" ? "Exposed wiring" : "Scheduled inspection due",
    priority: id === "S1" ? 1 : 2,
    precedence: "Safety takes precedence over routine work",
    exceptions: [],
    approvals: id === "S1" ? ["Safety officer clearance"] : [],
    escalation: id === "S1" ? ["Notify safety officer"] : [],
    reason: r.reason,
    source: "confirmed" as const,
    evidence: [r.id],
  });
  const spec: Analysis["spec"] = {
    objective: "Route equipment faults and schedule inspections",
    functional: ["safety lockout", "inspection interval"],
    constraints: ["Use virtual time"],
    services: [
      {
        name: "plant_assign",
        purpose: "Dispatch technician",
        scope: "app",
        behavior: "write",
        idempotency: "Use fault ID",
        onError: "Retry with original key then escalate",
      },
    ],
    application: {
      deliveries: [
        {
          kind: "machine.fault",
          payload: { type: "object", required: ["fault_id", "asset"] },
          response: "Assignment or escalation",
        },
      ],
      schedules: ["Inspect by interval rule"],
      webhooks: ["technician.arrived"],
      state: ["Fault IDs", "Inspection dates"],
      virtualTime: "Use delivery time",
      health: "Respond while dispatch is pending",
    },
    verification: {
      metrics: ["All reported hazards escalated"],
      acceptance: ["Assign routine work once"],
      coverage: ["Cover every active rule"],
      invariants: ["Never dispatch unsafe equipment"],
      examples: [{ example: safety.answer, evidence: safety.id }],
      duplicates: ["Replay fault ID"],
      failures: ["Dispatch unavailable"],
    },
    reason: "Translate the two operating instructions into a maintenance desk",
    evidence: [safety.id, timing.id],
  };
  return {
    kind: "finish",
    spec,
    rules: [makeRule(safety, "S1"), makeRule(timing, "I1")],
    remove: [],
    gaps: [],
    contradictions: [],
  };
}

export function script(input: any) {
  const { context, records, parent } = input;
  if (parent) {
    if (!records.length)
      return ask(context.people[1].id, parent.rules.find((rule: any) => rule.id === "I1")?.requirement ?? inspection, "What is the revised inspection interval?");
    const row = records[0];
    return {
      kind: "finish",
      spec: null,
      rules: [
        {
          ...parent.rules[1],
          action: row.answer,
          reason: "Planner confirmed the requested change",
          evidence: [row.id],
        },
      ],
      remove: [],
      gaps: [],
      contradictions: [],
    };
  }
  if (!records.length)
    return ask(
      context.people[0].id,
      lockout,
      "What must happen if a technician finds exposed wiring?",
    );
  if (records.length === 1)
    return ask(
      context.people[1].id,
      inspection,
      "After the safety team says “" +
        records[0].answer +
        "” how often do we inspect cleared machines?",
    );
  return analysis(input);
}
export const scripted = new ScriptedProvider(script);

export async function plant(
  interval = 14,
  adapter?: {
    tools: { name: string; description: string; inputSchema: any; outputSchema: any }[];
    library: boolean;
    port?: number;
    interview?: {
      people: { id: string; role: string }[];
      brief: string;
      /** May be async: a live demo can answer each question with a real model. */
      reply: (persona: string, question: string) => string | Promise<string>;
    };
    call: (name: string, args: Record<string, unknown>) => Promise<unknown>;
  },
) {
  const calls: string[] = [];
  const people =
    adapter?.interview?.people ??
    (adapter?.library
      ? [{ id: "shelf-83", role: "Librarian" }]
      : [
          { id: "watch-9", role: "Safety lead" },
          { id: "planner-41", role: "Maintenance planner" },
        ]);
  const tools = adapter?.tools ?? [
    {
      name: "plant_assign",
      description: "Schedule a technician",
      inputSchema: { type: "object", properties: { fault_id: { type: "string" } } },
      outputSchema: { type: "object", properties: { assigned: { type: "boolean" } } },
    },
  ];
  const safety = "Isolate exposed wiring and notify the safety officer. Require their clearance.";
  const server = http.createServer(async (req, res) => {
    let body = "";
    for await (const part of req) body += part;
    const { id, method, params } = JSON.parse(body);
    const application =
      adapter && method === "tools/call" && adapter.tools.some((t) => t.name === params.name);
    if (
      req.headers.authorization !== (application ? "Bearer fixture-app" : "Bearer fixture-factory")
    ) {
      res.writeHead(403);
      res.end();
      return;
    }
    const op = method === "tools/list" ? method : params.name;
    calls.push(op);
    const arg = params.arguments;
    const data = application
      ? await adapter!.call(op, arg)
      : op === "view"
        ? {
            people,
            brief:
              adapter?.interview?.brief ??
              (adapter?.library ? "Reserve available books" : "Keep machines safe"),
            virtual_time: "2026-01-02T12:00:00Z",
          }
        : op === "ask_person"
          ? {
              persona_id: arg.persona_id,
              reply: adapter?.interview
                ? await adapter.interview.reply(arg.persona_id, arg.question)
                : adapter?.library
                  ? "Hold one copy when stock is positive. Otherwise join the queue."
                  : adapter && arg.question.includes("routine dispatch")
                    ? "Assign a technician directly for an unlocked non-hazardous fault."
                    : arg.persona_id === people[0].id
                      ? adapter
                        ? safety + " Keep denied assets locked. Dispatch only after clearance."
                        : safety
                      : "Inspect every " +
                        (arg.question.includes("revised") ? 7 : interval) +
                        " days.",
            }
          : op === "practice_reset"
            ? { ok: true, reset: true }
            : op === "mark_build_complete"
              ? {
                  order_id: arg.order_id,
                  product_id: arg.release?.product_id ?? arg.order_id,
                  version: arg.release?.version,
                  accepted: true,
                }
              : null;
    res.setHeader("content-type", "application/json");
    res.end(
      JSON.stringify({
        jsonrpc: "2.0",
        id,
        result: op === "tools/list" ? { tools } : { structuredContent: data },
      }),
    );
  });
  server.listen(adapter?.port ?? 0, "127.0.0.1");
  await once(server, "listening");
  const order: OrderInput = {
    run_id: "plant-run",
    order_id: "desk",
    kind: "new_product",
    client_name: "North Mill",
    request_text: "Route machine faults and schedule routine equipment inspections.",
    virtual_now: "2026-01-02T12:00:00Z",
    world: {
      mcp_url: "http://127.0.0.1:" + (server.address() as AddressInfo).port,
      factory_token: "fixture-factory",
      app_token: "fixture-app",
      expires_at: "2099-01-01T00:00:00Z",
    },
  };
  const change: OrderInput = {
    ...order,
    order_id: "revise",
    product_id: "desk",
    kind: "change",
    request_text: "Shorten the inspection interval. Inspect on schedule. Ask the planner for the new cadence.",
  };
  return { order, change, calls, people, tools, close: () => server.close() };
}

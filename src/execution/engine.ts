import { isDeepStrictEqual as equal } from "node:util";
import fs from "node:fs";
import { z } from "zod";
import { deliverInputSchema } from "../contract/tools.js";
import { hash, write } from "../discovery/conversation-store.js";
import {
  authorize,
  check,
  key,
  type Expr,
  type Plan,
  type Policy,
} from "../implementation/schema.js";
import type { Mold } from "../mold/schema.js";
import type { DeliverInput, DeliveryHandlerResult } from "../types/delivery.js";

type Values = Record<string, unknown>;
export function evaluate(x: Expr, ctx: { input: Values; state: Values; result: Values }): unknown {
  if (typeof x !== "object") return x;
  if ("from" in x) {
    let v: unknown = ctx[x.from];
    for (const k of x.path) {
      key.parse(k);
      if (!v || typeof v !== "object" || !Object.hasOwn(v, k)) throw Error("Missing operand");
      v = (v as Values)[k];
    }
    if (!["boolean", "number", "string"].includes(typeof v)) throw Error("Invalid operand");
    return v;
  }
  const a = evaluate(x.a, ctx),
    b = evaluate(x.b, ctx);
  if (typeof a !== typeof b) throw Error("Type mismatch");
  if (x.op === "eq") return a === b;
  if (x.op === "ne") return a !== b;
  if (typeof a === "boolean" && typeof b === "boolean") {
    if (x.op === "and") return a && b;
    if (x.op === "or") return a || b;
  }
  if (typeof a === "string" && typeof b === "string" && x.op === "contains") return a.includes(b);
  if (typeof a === "number" && typeof b === "number") {
    if (x.op === "gt") return a > b;
    if (x.op === "lt") return a < b;
    const n = x.op === "add" ? a + b : x.op === "sub" ? a - b : x.op === "mul" ? a * b : NaN;
    if (Number.isSafeInteger(n) && Math.abs(n) <= 1e12) return n;
  }
  throw Error("Unsupported operands");
}
const decision = z.strictObject({
  run: z.string(),
  product: z.string(),
  version: z.string(),
  delivery: z.string(),
  subject: z.string(),
  action: z.string(),
  approval_id: z.string().min(1),
  by: z.string(),
  decision: z.enum(["approved", "rejected"]),
});
const values = z.record(z.string(), z.unknown());
const job = z.object({
  version: z.string(),
  event: z.string(),
  subject: z.string(),
  flow: z.string(),
  input: values,
  at: z.number(),
  index: z.number().int().nonnegative(),
  result: values,
  confirmed: z
    .array(z.strictObject({ step: z.string(), key: z.string(), result: values }))
    .max(4)
    .default([]),
  nextDue: z.number().optional(),
  intent: z.object({ tool: z.string(), args: values, key: z.string() }).optional(),
  approval: decision.omit({ decision: true }).optional(),
  approved: z.boolean().default(false),
  first: z
    .object({
      status: z.enum(["handled", "deferred", "rejected"]),
      summary: z.string().optional(),
      served_by_version: z.string().optional(),
    })
    .optional(),
  status: z.enum(["running", "waiting", "uncertain", "handled", "rejected"]),
  summary: z.string(),
});
const replay = z.object({
  status: z.enum(["handled", "rejected", "deferred"]),
  summary: z.string().optional(),
  served_by_version: z.string().optional(),
});
const database = z.object({
  replays: z.record(z.string(), replay).default({}),
  schema: z.literal(1),
  jobs: z.record(z.string(), job),
  subjects: z.record(z.string(), values),
  events: z.record(z.string(), z.string()),
});
type Job = z.infer<typeof job>;
export type Code = { m: Mold; plan: Plan };
export type Call = (tool: string, args: Values) => Promise<unknown>;
export class Engine {
  readonly db: z.infer<typeof database>;
  private queue = Promise.resolve();
  constructor(
    private file: string,
    private policy: Policy,
    private load: (version: string) => Code,
    private call: Call,
    private valid: () => boolean,
  ) {
    this.db = database.parse(
      fs.existsSync(file)
        ? JSON.parse(fs.readFileSync(file, "utf8"))
        : { schema: 1, jobs: {}, subjects: {}, events: {} },
    );
  }
  private save() {
    write(this.file, database.parse(this.db));
  }
  private serial<T>(fn: () => Promise<T>) {
    const task = this.queue.then(fn);
    this.queue = task.then(
      () => {},
      () => {},
    );
    return task;
  }
  private outcome(j: Job): DeliveryHandlerResult {
    return {
      served_by_version: j.version,
      status: j.status === "handled" ? "handled" : j.status === "waiting" ? "deferred" : "rejected",
      summary: j.summary,
    };
  }
  deliver(version: string, input: DeliverInput) {
    return this.serial(async (): Promise<DeliveryHandlerResult> => {
      if (Buffer.byteLength(JSON.stringify(input)) > 32768) throw Error("Oversized");
      const d = deliverInputSchema.parse(input);
      const id = hash(d.request_id);
      const { m, plan } = this.load(version);
      if (!this.valid() || m.productId !== d.product_id) throw Error("Invalid binding");
      const cached = this.db.replays[id];
      if (cached) return cached;
      const previous = this.db.jobs[id];
      if (previous) return previous.first ?? this.outcome(previous);
      let started = false;
      try {
        const at = Date.parse(z.iso.datetime({ offset: true }).parse(d.virtual_now));
        if (!Number.isFinite(at)) throw Error("Invalid timestamp");
        const schema = m.specification.application.deliveries.find(
          (k) => k.kind === d.kind,
        )?.payload;
        const payload = check(schema, d.payload);
        const subject = String(payload[this.policy.subject[d.kind]!]);
        const event = hash(JSON.stringify([d.kind, payload[this.policy.event[d.kind]!]]));
        const prior = this.db.events[event];
        if (prior) {
          const existing = this.db.jobs[prior]!;
          if (existing.subject !== subject || !equal(existing.input, payload))
            throw Error("Conflicting event");
          const result = this.db.jobs[prior]!.first ?? this.outcome(this.db.jobs[prior]!);
          this.db.replays[id] = result;
          this.save();
          return result;
        }
        const state = (this.db.subjects[hash(subject)] ??= {});
        if (typeof state.last === "number" && at < state.last) throw Error("Stale event");
        if (
          Object.values(this.db.jobs).some(
            (j) => j.subject === subject && ["running", "uncertain", "waiting"].includes(j.status),
          )
        )
          throw Error("Subject locked");
        const rank = (f: Plan["flows"][number]) =>
          Math.min(...f.steps.map((s) => m.rules.find((r) => r.id === s.rule)!.priority));
        const flow = plan.flows
          .filter((f) => f.kind === d.kind)
          .sort((a, b) => rank(a) - rank(b))
          .find((f) => {
            const ctx = { input: payload, state, result: {} };
            return (
              z.boolean().parse(evaluate(f.when, ctx)) &&
              !z.boolean().parse(evaluate(f.unless, ctx))
            );
          });
        if (!flow) throw Error("Unsupported event");
        const j = job.parse({
          version,
          subject,
          event,
          flow: flow.id,
          input: payload,
          at,
          index: 0,
          status: "running",
          result: {},
          summary: "Processing",
        });
        started = true;
        this.db.jobs[id] = j;
        this.db.events[event] = id;
        this.save();
        return this.run(d.request_id, j);
      } catch (e) {
        if (started) throw e;
        const rejection = {
          status: "rejected" as const,
          served_by_version: version,
          summary: "Invalid, locked or unsupported event",
        };
        this.db.replays[id] = rejection;
        this.save();
        return rejection;
      }
    }).catch((): DeliveryHandlerResult => ({
      status: "rejected",
      summary: "Invalid, locked or unavailable delivery",
    }));
  }
  decide(raw: unknown) {
    return this.serial(async () => {
      const d = decision.parse(raw);
      const j = this.db.jobs[hash(d.delivery)];
      if (
        Buffer.byteLength(JSON.stringify(raw)) > 32768 ||
        !this.valid() ||
        !j?.approval ||
        Object.entries(j.approval).some(([k, v]) => d[k as keyof typeof d] !== v)
      )
        throw Error("Approval mismatch");
      const code = this.load(j.version);
      if (code.m.runId !== d.run || code.m.productId !== d.product || code.m.version !== d.version)
        throw Error("Invalid version");
      if (j.status !== "waiting") {
        if (d.decision !== (j.approved ? "approved" : "rejected"))
          throw Error("Conflicting decision");
        return { ok: true, duplicate: true };
      }
      if (d.decision === "rejected") {
        j.status = "rejected";
        j.summary = "Approval denied";
        this.save();
      } else {
        j.approved = true;
        j.status = "running";
        this.save();
        await this.run(d.delivery, j);
      }
      return { ok: true, processed: true };
    });
  }
  resume(delivery: string) {
    return this.serial(async () => {
      const j = this.db.jobs[hash(delivery)];
      if (!j || !["running", "uncertain"].includes(j.status))
        throw Error("No recoverable delivery");
      return this.run(delivery, j);
    });
  }
  private async run(delivery: string, j: Job) {
    const { m, plan } = this.load(j.version);
    const flow = plan.flows.find((f) => f.id === j.flow)!;
    const state = this.db.subjects[hash(j.subject)]!;
    try {
      for (; j.index < flow.steps.length;) {
        if (!this.valid()) throw Error("Inactive");
        const s = flow.steps[j.index]!;
        const ctx = { input: j.input, state, result: j.result };
        if (s.type === "set") {
          if (["due", "last", "locked"].includes(s.key)) throw Error("Reserved state");
          state[s.key] = evaluate(s.value, ctx);
        } else if (s.type === "interval") {
          if (s.mode === "tick" && (typeof state.due !== "number" || j.at < state.due))
            throw Error("Not due");
          j.nextDue = j.at + s.days * 86400000;
        } else {
          const c = authorize(m, this.policy, s.tool);
          const approved = j.approved && j.approval?.action === s.tool;
          if (
            (c.protectedBy && !approved) ||
            (this.policy.guard &&
              !this.policy.guard(s.tool, j.input, approved, state.locked === true))
          )
            throw Error("Forbidden");
          const stable = hash(
            JSON.stringify([m.runId, m.productId, j.version, delivery, flow.id, s.id]),
          );
          const args: Values = Object.fromEntries(
            Object.entries(s.args).map(([k, x]) => [k, evaluate(x, ctx)]),
          );
          if (c.mode !== "read") args.idempotency_key = stable;
          check(c.input, args);
          for (const [k, field] of Object.entries(c.bindings))
            if (args[k] !== j.input[field]) throw Error("Unbound argument");
          if (
            j.intent &&
            JSON.stringify(j.intent) !== JSON.stringify({ tool: s.tool, args, key: stable })
          )
            throw Error("Intent mismatch");
          j.intent = { tool: s.tool, args, key: stable };
          this.save();
          const response = await this.call(s.tool, args);
          if (Buffer.byteLength(JSON.stringify(response)) > 32768)
            throw Error("Oversized response");
          const result = check(c.output, response);
          if (result[c.success] !== true) throw Error("Unconfirmed");
          if (c.lock) state.locked = c.lock === "acquire";
          if (s.type === "approval") {
            const action = flow.steps[j.index + 1];
            if (
              !action ||
              !("tool" in action) ||
              this.policy.tools[action.tool]?.protectedBy !== s.tool
            )
              throw Error("Missing protected step");
            const approval_id = z.string().min(1).parse(result.approval_id);
            if (
              Object.values(this.db.jobs).some(
                (other) => other.approval?.approval_id === approval_id,
              )
            )
              throw Error("Ambiguous approval");
            j.approval = {
              run: m.runId,
              product: m.productId,
              version: j.version,
              delivery,
              subject: j.subject,
              approval_id,
              by: c.reviewer!,
              action: action.tool,
            };
            j.status = "waiting";
            j.summary = "Awaiting approval";
            j.first = this.outcome(j);
          }
          j.confirmed.push({ step: s.id, key: stable, result });
          j.result = result;
          delete j.intent;
        }
        j.index++;
        this.save();
        if (j.status === "waiting") return this.outcome(j);
      }
      if (j.nextDue !== undefined) state.due = j.nextDue;
      state.last = j.at;
      j.status = "handled";
      j.summary = flow.summary;
    } catch {
      j.status = j.intent ? "uncertain" : "rejected";
      j.summary = j.intent
        ? "Unconfirmed service result. Reconciliation required."
        : "Operation rejected";
    }
    j.first ??= this.outcome(j);
    this.save();
    return this.outcome(j);
  }
}

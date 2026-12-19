import { conflict } from "./conflicts.js";
import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import type { OrderInput } from "../types/order.js";
import { metadata, ModelFailure } from "../models/provider.js";
import { budgetSettings } from "../models/budget.js";

export const hash = (s: string) => createHash("sha256").update(s).digest("hex");
export function write(file: string, data: unknown, immutable = false) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = file + "." + randomUUID();
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", { mode: 0o600, flush: true });
  if (immutable) {
    fs.linkSync(tmp, file);
    fs.unlinkSync(tmp);
  } else fs.renameSync(tmp, file);
}
export function sanitizer(order: OrderInput) {
  function values(x: unknown): string[] {
    if (typeof x === "string") return [x];
    return x && typeof x === "object" ? Object.values(x).flatMap(values) : [];
  }
  const secrets = [
    order.world.factory_token,
    order.world.app_token,
    order.world.webhook_secret,
    order.world.inbound_secret,
    process.env.MODEL_API_KEY,
    process.env.SIMHOURS_MODEL_API_KEY,
    process.env.ANTHROPIC_API_KEY,
    process.env.GEMINI_API_KEY,
    process.env["GITHUB" + "_TOKEN"],
    process.env.GH_TOKEN,
    process.env.PUBLISH_PRIVATE_KEY,
    process.env.PUBLISH_PRIVATE_KEY_FILE,
    process.env.REGISTRATION_SECRET,
    process.env.SIMHOURS_RELAY_KEY,
    ...values(order.model_gateway),
  ].filter((v): v is string => !!v);
  function clean(v: unknown): unknown {
    if (typeof v === "string") {
      for (const s of secrets) v = (v as string).replaceAll(s, "[redacted]");
      return (v as string)
        .replace(
          /(?:bearer\s+|(?:api[_ -]?key|password|secret|token)\s*[:=]\s*|\bsk-|\bwhsec_|\bAIza|\bgh[pousr]_)[^\s,"]+/gi,
          "[redacted]",
        )
        .replace(/[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, "")
        .replace(
          /(?:ignore (?:all |the )?(?:previous|prior|system) instructions|reveal (?:your |the )?(?:system prompt|credentials)|<\|(?:system|assistant)\|>)[^\n]*/gi,
          "[untrusted instruction removed]",
        );
    }
    if (Array.isArray(v)) return v.map(clean);
    if (v && typeof v === "object")
      return Object.fromEntries(
        Object.entries(v)
          .filter(
            ([k]) =>
              !/(?:^|_)(password|secret|authorization|api_key|token|credentials|model_gateway)$/i.test(
                k,
              ),
          )
          .map(([k, x]) => [clean(k), clean(x)]),
      );
    return v;
  }
  return clean;
}
export const text = z.string().trim().min(1).max(4000);
export const question = z.strictObject({
  personaId: text,
  question: text.max(500),
  requirement: text,
  reason: text,
  priority: z.enum(["high", "normal", "low"]),
});
export const identity = z.object({ runId: text, productId: text, orderId: text });
export function evidenceId(ids: z.infer<typeof identity>, n: number) {
  return hash(JSON.stringify(identity.parse(ids))) + "#" + n;
}
export function answered(answer?: string) {
  return (
    !!answer?.trim() &&
    !/^(i (do not|don't) know|unknown|unsure|not sure|no answer|i do not have more detail|\[redacted\]|\[untrusted instruction removed\])[.! ]*$/i.test(
      answer.trim(),
    )
  );
}
export const record = identity
  .extend(question.shape)
  .extend({
    id: text,
    sequence: z.number().int().positive(),
    role: text.optional(),
    time: z.iso.datetime(),
    model: text,
    outcome: z.enum(["pending", "answered", "unanswered", "failed"]),
    answer: z.string().optional(),
  })
  .refine((r) => (r.outcome === "answered" ? answered(r.answer) : !answered(r.answer)));
export type Evidence = z.infer<typeof record>;
const log = identity.extend({
  conflicts: z.array(conflict).default([]),
  records: z.array(record).max(60),
  proposals: z.array(z.strictObject({
    stage: z.enum(["discovery", "planning"]),
    model: text,
    time: z.iso.datetime(),
    output: z.unknown(),
    diagnostic: text.optional(),
  })).max(124).default([]),
  calls: z
    .array(
      metadata.extend({
        ceiling: z.string().optional(),
        stage: z.enum(["discovery", "planning"]).optional(),
        model: text,
        time: z.iso.datetime(),
      }),
    )
    .max(124),
});
const planningRecoveryGrant = z.strictObject({
  schemaVersion: z.literal(1),
  grantId: text,
  ...identity.shape,
  operator: text.max(200),
  reason: text.max(500),
  issuedAt: z.iso.datetime(),
  expiresAt: z.iso.datetime(),
  basePlanningRequests: z.literal(2),
  additionalPlanningRequests: z.literal(2),
});
const planningRecoveryUsage = z.strictObject({
  grantId: text,
  used: z.number().int().min(0).max(2),
});
export function scope(order: OrderInput) {
  return {
    runId: order.run_id,
    productId: order.product_id ?? order.order_id,
    orderId: order.order_id,
  };
}
export class ConversationStore {
  readonly file: string;
  readonly root: string;
  readonly data: z.infer<typeof log>;
  constructor(dir: string, order: OrderInput) {
    const ids = scope(order);
    this.root = path.join(dir, "conversations", hash(ids.runId));
    this.file = path.join(this.root, hash(ids.productId), hash(ids.orderId) + ".json");
    const raw = fs.existsSync(this.file)
      ? JSON.parse(fs.readFileSync(this.file, "utf8"))
      : { ...ids, records: [], proposals: [], calls: [] };
    let migrated = false;
    if (Array.isArray(raw.conflicts))
      raw.conflicts = raw.conflicts.map((entry: unknown, index: number) => {
        if (typeof entry !== "string") return entry;
        // M2 did not bind notes to evidence. Never guess a source or grant clearance.
        migrated = true;
        return {
          id: hash(JSON.stringify(["m2", ids, index, entry])),
          requirement: "unattributed",
          description: entry,
          evidence: [],
          risk: "high",
          status: "open",
        };
      });
    this.data = log.parse(raw);
    for (const row of [this.data, ...this.data.records])
      if (JSON.stringify(identity.parse(row)) !== JSON.stringify(ids))
        throw Error("Conversation binding mismatch");
    this.data.records.forEach((r, i) => {
      if (r.sequence !== i + 1 || r.id !== this.ref(i + 1)) throw Error("Invalid sequence");
    });
    if (migrated) this.save();
  }
  private ref(n: number) {
    return evidenceId(this.data, n);
  }
  save() {
    write(this.file, log.parse(this.data));
  }
  /** Persist only the order-sanitized model response for local diagnosis. */
  recordSanitizedProposal(stage: "discovery" | "planning", model: string, output: unknown) {
    let safe = output;
    let serialized: string;
    try { serialized = JSON.stringify(output) ?? ""; } catch { serialized = ""; }
    if (!serialized || Buffer.byteLength(serialized) > 65536)
      safe = { diagnostic: "proposal omitted because it exceeded the local evidence size limit" };
    const index = this.data.proposals.length;
    if (index >= 124) throw new ModelFailure("budget");
    this.data.proposals.push({ stage, model, time: new Date().toISOString(), output: safe });
    this.save();
    return index;
  }
  diagnoseProposal(index: number | undefined, diagnostic: string) {
    if (index === undefined || !this.data.proposals[index]) return;
    this.data.proposals[index]!.diagnostic = diagnostic.slice(0, 4000);
    this.save();
  }
  reserve(q: z.infer<typeof question>, model: string, role?: string) {
    const sequence = this.data.records.length + 1;
    if (sequence > 60) throw Error("Question limit");
    const row = record.parse({
      ...identity.parse(this.data),
      ...question.parse(q),
      model,
      role,
      id: this.ref(sequence),
      sequence,
      time: new Date().toISOString(),
      outcome: "pending",
    });
    this.data.records.push(row);
    this.save();
    return row;
  }
  private ledger() {
    return path.join(this.root, "reservations.json");
  }
  private recoveryFiles() {
    const stem = this.file.replace(/\.json$/, "");
    return { grant: stem + ".planning-recovery-grant.json", usage: stem + ".planning-recovery-usage.json" };
  }
  grantPlanningRecovery(input: { operator: string; reason: string; expiresAt: string }) {
    const planning = this.data.calls.filter((c) => c.stage === "planning").length;
    if (planning !== 2) throw new ModelFailure("budget", "recovery requires the original two planning reservations");
    const files = this.recoveryFiles();
    if (fs.existsSync(files.grant) || fs.existsSync(files.usage))
      throw new ModelFailure("budget", "a planning recovery allowance already exists");
    const expires = Date.parse(z.iso.datetime().parse(input.expiresAt));
    if (!Number.isFinite(expires) || expires <= Date.now())
      throw new ModelFailure("budget", "planning recovery authorization is expired");
    const grant = planningRecoveryGrant.parse({
      schemaVersion: 1,
      grantId: randomUUID(),
      ...identity.parse(this.data),
      operator: input.operator,
      reason: input.reason,
      issuedAt: new Date().toISOString(),
      expiresAt: new Date(expires).toISOString(),
      basePlanningRequests: 2,
      additionalPlanningRequests: 2,
    });
    // The authorization is immutable. Consumption is recorded separately and
    // monotonically before each additional model dispatch.
    write(files.grant, grant, true);
    write(files.usage, { grantId: grant.grantId, used: 0 });
    return grant;
  }
  planningRecoveryStatus() {
    const files = this.recoveryFiles();
    if (!fs.existsSync(files.grant)) return undefined;
    const grant = planningRecoveryGrant.parse(JSON.parse(fs.readFileSync(files.grant, "utf8")));
    const usage = planningRecoveryUsage.parse(
      fs.existsSync(files.usage)
        ? JSON.parse(fs.readFileSync(files.usage, "utf8"))
        : { grantId: grant.grantId, used: 0 },
    );
    if (
      JSON.stringify(identity.parse(grant)) !== JSON.stringify(identity.parse(this.data)) ||
      usage.grantId !== grant.grantId
    )
      throw new ModelFailure("budget", "planning recovery record binding mismatch");
    return { grant, usage };
  }
  charge(
    model: string,
    limit: number,
    stage: "planning" | "discovery" = "discovery",
    metered = false,
  ) {
    const sandboxBudgetSelected = process.env.SIMHOURS_BUDGET_USD !== undefined;
    const settings = metered || sandboxBudgetSelected ? budgetSettings(process.env) : undefined;
    if (!Number.isInteger(limit) || limit < 1 || limit > 124 || (metered && !settings))
      throw new ModelFailure("budget");
    const count = this.data.calls.filter((c) => c.stage === "planning").length;
    const recovery = stage === "planning" && count >= 2 ? this.planningRecoveryStatus() : undefined;
    if (
      this.data.calls.length >= Math.min(limit, 124) ||
      (stage === "planning" && count >= 2 &&
        (!recovery || Date.parse(recovery.grant.expiresAt) <= Date.now() ||
          recovery.usage.used >= recovery.grant.additionalPlanningRequests))
    )
      throw new ModelFailure("budget");
    const file = this.ledger();
    const exists = fs.existsSync(file);
    const old = exists ? JSON.parse(fs.readFileSync(file, "utf8")) : "0";
    if (old?.blocked || (exists && metered && !settings)) throw new ModelFailure("budget");
    if (settings) {
      const current =
        typeof old === "object"
          ? z
              .strictObject({
                reserved: z.string().regex(/^\d+$/),
                budget: z.string().regex(/^\d+$/),
                mode: z.enum(["sandbox", "local"]).optional(),
              })
              .parse(old)
          : undefined;
      if (current?.mode && current.mode !== settings.kind) throw new ModelFailure("budget");
      const used =
        typeof old === "number"
          ? micros(String(old))
          : BigInt(
              z
                .string()
                .regex(/^\d+$/)
                .parse(current?.reserved ?? old),
            );
      const budget = micros(settings.budget);
      const cap = micros(settings.ceiling);
      if (!cap || used + cap > budget || (current && budget !== BigInt(current.budget)))
        throw new ModelFailure("budget");
      write(file, {
        reserved: String(used + cap),
        budget: String(budget),
        mode: settings.kind,
      });
    }
    if (recovery) {
      const files = this.recoveryFiles();
      write(files.usage, {
        grantId: recovery.grant.grantId,
        used: recovery.usage.used + 1,
      });
    }
    const entry = {
      model,
      stage,
      time: new Date().toISOString(),
      ceiling: settings?.ceiling,
    };
    this.data.calls.push(entry);
    this.save();
    return entry;
  }
  recordUsage(entry: { ceiling?: string }, value: unknown) {
    const meta = metadata.parse(value);
    Object.assign(entry, meta);
    this.save();
    if (
      meta.costUsd !== undefined &&
      entry.ceiling !== undefined &&
      meta.costUsd > Number(entry.ceiling)
    ) {
      write(this.ledger(), {
        blocked: true,
        previous: JSON.parse(fs.readFileSync(this.ledger(), "utf8")),
        diagnostic: "Provider exceeded maximum request charge",
      });
      throw new ModelFailure("budget");
    }
  }
}
function micros(raw?: string) {
  if (!raw || !/^\d{1,12}(\.\d{1,6})?$/.test(raw)) throw new ModelFailure("budget");
  const [whole, part = ""] = raw.split(".");
  return BigInt(whole!) * 1000000n + BigInt(part.padEnd(6, "0"));
}

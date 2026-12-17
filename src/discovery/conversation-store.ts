import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import type { OrderInput } from "../types/order.js";
import { metadata, ModelFailure } from "../models/provider.js";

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
    process.env.REGISTRATION_SECRET,
    process.env.SIMHOURS_RELAY_KEY,
    ...values(order.model_gateway),
  ].filter((v): v is string => !!v);
  function clean(v: unknown): unknown {
    if (typeof v === "string") {
      for (const s of secrets) v = (v as string).replaceAll(s, "[redacted]");
      return (v as string)
        .replace(
          /(?:bearer\s+|(?:api[_ -]?key|password|secret|token)\s*[:=]\s*|\bsk-|\bwhsec_)[^\s,"]+/gi,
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
  conflicts: z.array(text).default([]),
  records: z.array(record).max(60),
  calls: z.array(metadata.extend({ model: text, time: z.iso.datetime() })).max(124),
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
    this.data = log.parse(
      fs.existsSync(this.file)
        ? JSON.parse(fs.readFileSync(this.file, "utf8"))
        : { ...ids, records: [], calls: [] },
    );
    for (const row of [this.data, ...this.data.records])
      if (JSON.stringify(identity.parse(row)) !== JSON.stringify(ids))
        throw Error("Conversation binding mismatch");
    this.data.records.forEach((r, i) => {
      if (r.sequence !== i + 1 || r.id !== this.ref(i + 1)) throw Error("Invalid sequence");
    });
  }
  private ref(n: number) {
    return evidenceId(this.data, n);
  }
  save() {
    write(this.file, log.parse(this.data));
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
  charge(model: string, limit: number) {
    if (this.data.calls.length >= Math.min(124, limit)) throw new ModelFailure("budget");
    const raw = process.env.SIMHOURS_BUDGET_USD;
    if (raw !== undefined) {
      // Reserve an operator-supplied contractual ceiling, including for lost responses.
      const cap = Number(process.env.MODEL_MAX_REQUEST_USD);
      const budget = Number(raw);
      if (!Number.isFinite(cap) || cap <= 0 || !Number.isFinite(budget) || budget <= 0)
        throw new ModelFailure("budget");
      const file = path.join(this.root, "reservations.json");
      const used = fs.existsSync(file)
        ? z
            .number()
            .nonnegative()
            .parse(JSON.parse(fs.readFileSync(file, "utf8")))
        : 0;
      if (used + cap > budget) throw new ModelFailure("budget");
      write(file, used + cap);
    }
    const entry = { model, time: new Date().toISOString() };
    this.data.calls.push(entry);
    this.save();
    return entry;
  }
}

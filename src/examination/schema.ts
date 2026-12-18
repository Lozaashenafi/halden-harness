import { z } from "zod";
import { deliverInputSchema } from "../contract/tools.js";
import { key } from "../implementation/schema.js";

export const digestSchema = z.string().regex(/^[a-f0-9]{64}$/);
export const versionSchema = z.string().regex(/^[1-9]\d*\.0\.0$/);
const text = z.string().min(1).max(500);
const values = z.record(key, z.union([z.string().max(500), z.boolean(), z.number().int().safe()]));
export const callback = z.strictObject({
  run: text,
  product: text,
  version: versionSchema,
  delivery: text,
  subject: text,
  action: key,
  approval_id: text,
  by: text,
  decision: z.enum(["approved", "rejected"]),
});
const outcome = z.strictObject({
  status: z.enum(["handled", "rejected", "deferred"]),
  summary: text.optional(),
  bound: z.boolean().default(true),
});
const action = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("deliver"),
    input: deliverInputSchema,
    expect: outcome,
    prevents: z.array(key).max(20).optional(),
  }),
  z.strictObject({
    type: z.literal("approval"),
    input: callback,
    prevents: z.array(key).max(20).optional(),
    expect: z.enum(["processed", "duplicate", "denied", "unfinished"]),
  }),
  z.strictObject({
    type: z.literal("resume"),
    request: text,
    prevents: z.array(key).max(20).optional(),
    expect: z.enum(["handled", "rejected", "deferred", "denied"]),
  }),
  z.strictObject({ type: z.literal("restart") }),
  z.strictObject({
    type: z.literal("fault"),
    tool: key,
    mode: z.enum(["invalid", "lost", "offline"]),
  }),
]);
export const categories = z.enum([
  "functional",
  "safety",
  "authorization",
  "state",
  "recovery",
  "regression",
]);
export const examinationCase = z
  .strictObject({
    id: key,
    rules: z.array(key).min(1).max(20),
    category: categories,
    severity: z.enum(["mandatory", "advisory"]),
    weight: z.number().int().min(1).max(100),
    initial: z
      .array(z.strictObject({ subject: text, values }))
      .max(16)
      .default([]),
    actions: z.array(action).min(1).max(24),
    calls: z
      .array(z.strictObject({ tool: key, args: values, replay: z.boolean().default(false) }))
      .max(32),
    forbidden: z.array(key).max(16).default([]),
    state: z
      .array(
        z.strictObject({
          subject: text,
          values,
          absent: z.array(key).max(16).optional(),
          held: z.boolean().optional(),
        }),
      )
      .max(16)
      .default([]),
    jobs: z
      .array(
        z.strictObject({
          request: text,
          status: z.enum(["running", "waiting", "uncertain", "handled", "rejected"]),
        }),
      )
      .max(16)
      .default([]),
  })
  .refine(
    (c) =>
      c.actions.every((a) => {
        if (!("prevents" in a) || !a.prevents?.length) return true;
        if (!a.prevents.every((id) => c.rules.includes(id))) return false;
        if (a.type === "deliver") return a.expect.status === "rejected";
        if (a.type === "approval") return a.expect === "denied" || a.input.decision === "rejected";
        return a.expect === "rejected" || a.expect === "denied";
      }),
    "Prevention must name a declared rule and a negative outcome",
  );
export const suiteSchema = z
  .strictObject({
    id: key,
    version: key,
    cases: z.array(examinationCase).min(1).max(48),
    publication: z
      .array(
        z.discriminatedUnion("mode", [
          z.strictObject({
            mode: z.literal("fulfill"),
            rule: key,
            cases: z.array(key).min(1).max(12),
          }),
          z.strictObject({
            mode: z.literal("prevent"),
            rule: key,
            cases: z.array(key).min(1).max(12),
          }),
        ]),
      )
      .max(40)
      .optional(),
  })
  .refine((s) => new Set(s.cases.map((c) => c.id)).size === s.cases.length);
export type Suite = z.input<typeof suiteSchema>;
export type Case = z.output<typeof examinationCase>;
export const identity = z.strictObject({
  run: text,
  product: text,
  version: versionSchema,
  mold: digestSchema,
  executable: digestSchema,
  manifest: digestSchema,
  policy: digestSchema,
  runtime: digestSchema,
});
export const resultSchema = z.strictObject({
  case: key,
  rules: z.array(key),
  category: categories,
  severity: z.enum(["mandatory", "advisory"]),
  weight: z.number().int().min(1).max(100),
  fulfilledRules: z.array(key).max(192),
  observedRules: z.array(key).max(192),
  dispatchedRules: z.array(key).max(192),
  preventedRules: z.array(key).max(20),
  failures: z.array(
    z.enum([
      "response",
      "version",
      "calls",
      "arguments",
      "forbidden",
      "approval",
      "idempotency",
      "state",
      "recovery",
      "limit",
      "coverage",
    ]),
  ),
});

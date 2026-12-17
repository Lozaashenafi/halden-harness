import { z } from "zod";
import { identity, question, record, text } from "../discovery/conversation-store.js";
const strings = z.array(text);
const object = z.record(z.string(), z.json());
export const tool = z.object({
  name: text,
  description: z.string().optional(),
  inputSchema: object.optional(),
  outputSchema: object.optional(),
});
export const discoveryContext = z.object({
  brief: z.string().optional(),
  virtualTime: text,
  people: z.array(z.object({ id: text, role: text.optional(), name: text.optional() })),
  tools: z.array(tool),
});
const rule = z.strictObject({
  id: text,
  requirement: text,
  condition: text,
  action: text,
  exceptions: strings,
  priority: z.number().int(),
  precedence: text,
  approvals: strings,
  escalation: strings,
  source: z.enum(["confirmed", "derived"]),
  evidence: strings.min(1),
  reason: text,
});
const service = z.strictObject({
  name: text,
  purpose: text,
  scope: z.enum(["factory", "app"]),
  behavior: z.enum(["read", "write"]),
  idempotency: text,
  onError: text,
});
const spec = z.strictObject({
  objective: text,
  functional: strings.min(1),
  constraints: strings,
  services: z.array(service),
  application: z.strictObject({
    deliveries: z.array(z.strictObject({ kind: text, payload: object, response: text })).min(1),
    schedules: strings,
    webhooks: strings,
    state: strings,
    virtualTime: text,
    health: text,
  }),
  verification: z.strictObject({
    metrics: strings.min(1),
    acceptance: strings.min(1),
    coverage: strings.min(1),
    invariants: strings.min(1),
    examples: z.array(z.strictObject({ example: text, evidence: text })),
    duplicates: strings.min(1),
    failures: strings.min(1),
  }),
  reason: text,
  evidence: strings.min(1),
});
const gap = z.strictObject({
  requirement: text,
  selectedDefault: text.nullable(),
  reason: text,
  risk: z.enum(["low", "high"]),
  confirmationRequired: z.boolean(),
});
const finish = z.strictObject({
  kind: z.literal("finish"),
  spec: spec.nullable(),
  rules: z.array(rule),
  remove: z.array(z.strictObject({ id: text, reason: text, evidence: strings.min(1) })),
  gaps: z.array(gap),
  contradictions: strings,
});
export const response = z.discriminatedUnion("kind", [
  question.extend({ kind: z.literal("ask") }),
  finish,
]);
export type Analysis = z.infer<typeof finish>;
export const mold = identity.extend({
  schemaVersion: z.literal(1),
  version: z.string().regex(/^\d+\.0\.0$/),
  parent: z.string().nullable(),
  client: text,
  request: text,
  created: z.iso.datetime(),
  disposition: z.enum(["accepted", "candidate", "blocked"]),
  context: discoveryContext,
  evidence: z.array(record),
  specification: spec,
  services: z.array(
    service.extend({ inputSchema: object.optional(), outputSchema: object.optional() }),
  ),
  rules: z.array(rule),
  changes: z.array(
    z.object({
      id: text,
      type: z.enum(["added", "modified", "removed"]),
      reason: text,
      evidence: strings,
    }),
  ),
  decisions: z.array(
    z.object({
      id: text,
      source: z.enum(["confirmed", "derived", "assumed"]),
      requirement: text,
      reason: text,
      evidence: strings,
    }),
  ),
  completeness: z.object({
    confirmed: strings,
    defaults: z.array(gap),
    unresolved: z.array(gap),
    contradictions: strings,
    unverifiedTools: strings,
    ready: z.boolean(),
  }),
});
export type Mold = z.infer<typeof mold>;
export const artifact = z.object({ fingerprint: z.string().length(64), mold });

import { z } from "zod";
import type { WorldOrder, WorldOrderLine } from "../types/world.js";

const id = z.string().trim().min(1);
const amount = z.number().finite().nonnegative();
const line = z.object({
  line_id: id.optional(),
  id: id.optional(),
  name: id.optional(),
  label: id.optional(),
  price_paid: amount,
  remaining: amount.optional(),
  refunded: amount.optional(),
  credited: amount.optional(),
  already_refunded: amount.optional(),
  final_sale: z.boolean().optional(),
  kit_parts: z.array(z.object({ name: id, list_price: amount.positive() })).optional(),
});
const orderSchema = z.object({
  order_id: id.optional(),
  id: id.optional(),
  order_number: id.optional(),
  number: id.optional(),
  customer_id: id.optional(),
  customer_email: id.optional(),
  customer: z.object({ id: id.optional(), email: id.optional() }).optional(),
  gift: z.boolean(),
  open_dispute: z.boolean(),
  delivered_at: id.optional(),
  delivery_date: id.optional(),
  shipping_fee: amount.optional(),
  shipping_line: line.optional(),
  already_refunded: amount.optional(),
  lines: z.array(line).min(1),
  currency: z.literal("USD").optional(),
  amounts_minor: z.boolean().optional(),
  currency_unit: z.enum(["minor", "major"]).optional(),
});

export function cents(n: number, minor = false) {
  const value = minor ? n : n * 100;
  if (
    n < 0 ||
    !Number.isSafeInteger(Math.round(value)) ||
    Math.abs(value - Math.round(value)) > 1e-7
  )
    throw new Error("Invalid USD amount");
  return Math.round(value);
}

export function normalizeOrder(raw: unknown): WorldOrder {
  const root = z.record(z.string(), z.unknown()).parse(raw);
  const order = orderSchema.parse(root.order ?? root.data ?? root);
  const minor =
    order.amounts_minor ??
    (order.currency_unit === undefined ? undefined : order.currency_unit === "minor");
  if (minor === undefined || (order.currency_unit && minor !== (order.currency_unit === "minor")))
    throw new Error("Missing or conflicting currency units");
  const usd = (n: number) => cents(n, minor) / 100;
  const seen = new Set<string>();
  function parseLine(l: z.infer<typeof line>): WorldOrderLine {
    const line_id = id.parse(l.line_id ?? l.id);
    if (seen.has(line_id)) throw new Error("Duplicate payment line");
    seen.add(line_id);
    const paid = cents(l.price_paid, minor);
    if (
      l.refunded !== undefined &&
      l.already_refunded !== undefined &&
      l.refunded !== l.already_refunded
    )
      throw new Error("Conflicting refunds");
    const used =
      cents(l.refunded ?? l.already_refunded ?? 0, minor) + cents(l.credited ?? 0, minor);
    const remaining = l.remaining === undefined ? paid - used : cents(l.remaining, minor);
    if (
      remaining < 0 ||
      remaining > paid - used ||
      (l.remaining !== undefined && used > 0 && remaining !== paid - used)
    )
      throw new Error("Conflicting payment balance");
    return {
      line_id,
      name: l.name ?? l.label,
      price_paid: paid / 100,
      remaining: remaining / 100,
      final_sale: l.final_sale,
      kit_parts: l.kit_parts?.map((p) => ({ ...p, list_price: usd(p.list_price) })),
    };
  }
  const lines = order.lines.map(parseLine);
  const shipping = order.shipping_line && parseLine(order.shipping_line);
  if (
    shipping &&
    order.shipping_fee !== undefined &&
    shipping.price_paid !== usd(order.shipping_fee)
  )
    throw new Error("Conflicting shipping");
  if (
    order.already_refunded !== undefined &&
    cents(order.already_refunded, minor) >
      [...lines, ...(shipping ? [shipping] : [])].reduce(
        (n, l) => n + cents(l.price_paid!) - cents(l.remaining!),
        0,
      )
  )
    throw new Error("Unallocated prior refunds");
  return {
    order_id: id.parse(order.order_id ?? order.id),
    order_number: order.order_number ?? order.number,
    customer_id: order.customer_id ?? order.customer?.id,
    customer_email: order.customer_email ?? order.customer?.email,
    delivered_at: order.delivered_at ?? order.delivery_date,
    gift: order.gift,
    open_dispute: order.open_dispute,
    amounts_minor: minor,
    shipping_line: shipping,
    shipping_fee: shipping?.remaining ?? usd(order.shipping_fee ?? 0),
    lines,
  };
}

export const dateMs = (s: string) =>
  Date.parse(z.union([z.iso.date(), z.iso.datetime({ offset: true })]).parse(s));
export const planSchema = z
  .object({
    ticketId: id,
    productId: id,
    version: id,
    orderId: id,
    customer: id,
    amount: amount.positive(),
    amountsMinor: z.boolean(),
    action: z.enum(["credit", "refund"]),
    labelMode: z.enum(["free", "paid"]),
    clauses: z.array(id),
    summary: id,
    lines: z.array(z.object({ lineId: id, amount: amount.positive(), key: id })).min(1),
    approvalId: z.string(),
    requiresApproval: z.boolean(),
    approved: z.boolean(),
    executed: z.boolean(),
    confirmed: z.array(id),
    labelKey: id,
  })
  .superRefine((plan, ctx) => {
    const prefix = "ticket:" + plan.ticketId + ":";
    const keys = new Set([
      plan.labelKey,
      prefix + "reply",
      prefix + "status-solved",
      ...plan.lines.map((l) => l.key),
    ]);
    if (
      plan.labelKey !== prefix + "label-" + plan.labelMode ||
      plan.lines.some((l) => l.key !== JSON.stringify([plan.ticketId, "money", l.lineId])) ||
      plan.confirmed.some((k) => !keys.has(k)) ||
      (plan.approved && (!plan.requiresApproval || !plan.approvalId)) ||
      (plan.requiresApproval && !plan.approved && plan.confirmed.length > 0) ||
      new Set(plan.lines.map((l) => l.lineId)).size !== plan.lines.length ||
      plan.lines.reduce((sum, l) => sum + cents(l.amount), 0) !== cents(plan.amount)
    )
      ctx.addIssue({ code: "custom", message: "Invalid payment distribution" });
  });
export type PaymentPlan = z.infer<typeof planSchema>;

// Allocate in cents, taking the fee once. Cumulative rounding keeps the
// last line within its own remaining balance, including very small lines.
export function allocate(
  lines: { lineId: string; amount: number }[],
  total: number,
  ticket: string,
) {
  const groups = new Map<string, number>();
  for (const l of lines) groups.set(l.lineId, (groups.get(l.lineId) ?? 0) + cents(l.amount));
  const sum = [...groups.values()].reduce((a, b) => a + b, 0);
  const due = cents(total);
  if (!sum || due > sum || !Number.isSafeInteger(sum * due))
    throw new Error("Invalid payment total");
  let cumulative = 0,
    distributed = 0;
  return [...groups].flatMap(([lineId, cap]) => {
    cumulative += cap;
    const target = Math.round((cumulative * due) / sum);
    const share = target - distributed;
    distributed = target;
    if (share > cap) throw new Error("Line cap exceeded");
    return share
      ? [{ lineId, amount: share / 100, key: JSON.stringify([ticket, "money", lineId]) }]
      : [];
  });
}

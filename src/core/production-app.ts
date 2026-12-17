import { z } from "zod";
import {
  allocate,
  cents,
  dateMs,
  normalizeOrder,
  planSchema,
  type PaymentPlan,
} from "./world-service-adapter.js";
import fs from "node:fs";
import path from "node:path";
import type { DeliverInput, DeliveryHandlerResult } from "../types/delivery.js";
import type { WorldContext } from "../types/order.js";
import type {
  WorldApprovalRequestResult,
  WorldOrder,
  WorldOrderLine,
  WorldReplacementResult,
  WorldReturnsResult,
  WorldTicket,
} from "../types/world.js";
import {
  LiveProductStore,
  windowDaysForPolicy,
  type PolicyConfig,
  type VersionConfig,
} from "./live-products.js";
import { WorldClient, WorldToolError } from "./world-client.js";

const STATE_FILE_NAME = "production-app-state.json";
const STATE_VERSION = 2;
const LABEL_FEE = 8;
const MAX_SUMMARY = 2000;

type TicketOutcome = {
  status: "handled" | "deferred" | "rejected";
  summary: string;
};

type PendingApproval = PaymentPlan;
type RefundSettlement = {
  refund_id: string;
  order_id: string;
  amount: number;
  status: string;
  received_at: string;
};

type AppStateFile = {
  version: number;
  replacements: Record<
    string,
    { order: string; line: string; key: string; version: string; status: string }
  >;
  plans: Record<string, PaymentPlan>;
  ticket_outcomes: Record<string, TicketOutcome>;
  processed_webhook_ids: string[];
  processed_event_keys: string[];
  refund_settlements: Record<string, RefundSettlement>;
};

type MatchedItem = {
  line: WorldOrderLine;
  displayName: string;
  amount: number;
  isKitPart: boolean;
};

export type ProductionWebhookEvent = {
  webhookId?: string;
  type?: string;
  data?: unknown;
};

export type ProductionWebhookResult = {
  ok: boolean;
  duplicate?: boolean;
  ignored?: boolean;
  processed?: boolean;
};

export type ProductionAppOptions = {
  storageDir: string;
  products: LiveProductStore;
  resolveWorld: (productId: string) => WorldContext | undefined;
  now?: () => Date;
};

function money(value: number): number {
  return Math.round(value * 100) / 100;
}

function dollars(value: number): string {
  return `$${value.toFixed(2)}`;
}

function clampSummary(text: string): string {
  return text.replace(/\s+/g, " ").trim().slice(0, MAX_SUMMARY);
}

function extractTicketId(payload: unknown): string | undefined {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return undefined;
  }

  const record = payload as Record<string, unknown>;
  if (typeof record.ticket_id === "string" && record.ticket_id.length > 0) {
    return record.ticket_id;
  }

  if (record.ticket && typeof record.ticket === "object" && !Array.isArray(record.ticket)) {
    const ticket = record.ticket as Record<string, unknown>;
    if (typeof ticket.ticket_id === "string" && ticket.ticket_id.length > 0) {
      return ticket.ticket_id;
    }
  }

  return undefined;
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function firstString(...values: unknown[]): string | undefined {
  return values.find(
    (value): value is string => typeof value === "string" && value.trim().length > 0,
  );
}

/** Normalize both the documented flat ticket and common nested tool results. */
function normalizeTicket(value: unknown, ticketId: string): WorldTicket {
  const root = asRecord(value) ?? {};
  let payload = root;
  for (let depth = 0; depth < 3; depth += 1) {
    const nested = asRecord(payload.ticket) ?? asRecord(payload.data);
    if (!nested || nested === payload) break;
    payload = nested;
  }
  const customer = asRecord(payload.customer) ?? {};
  const requester = asRecord(payload.requester) ?? {};
  const order = asRecord(payload.order) ?? {};
  const rawReturnedItems = payload.returned_items ?? payload.items_to_return ?? payload.items;
  const returnedItems = isStringArray(rawReturnedItems)
    ? rawReturnedItems
    : Array.isArray(rawReturnedItems)
      ? rawReturnedItems.flatMap((item) => {
          return [z.string().min(1).parse(asRecord(item)?.name)];
        })
      : [];

  return {
    ticket_id: firstString(payload.ticket_id, payload.id) ?? ticketId,
    customer_email: firstString(
      payload.customer_email,
      payload.email,
      customer.email,
      requester.email,
    ),
    customer_id: firstString(payload.customer_id, customer.id, requester.id),
    order_id: firstString(payload.order_id, order.order_id, order.id),
    order_number: firstString(
      payload.order_number,
      payload.orderNumber,
      order.order_number,
      order.number,
    ),
    subject: firstString(payload.subject),
    message: firstString(payload.message, payload.body, payload.description) ?? "",
    request_type: firstString(payload.request_type, payload.type),
    condition: firstString(payload.condition, payload.item_condition),
    returned_items: returnedItems,
    incomplete_items: z.array(z.string()).parse(payload.incomplete_items ?? []),
    replacement_declined: payload.replacement_declined === true,
  };
}

function extractOrderIds(value: unknown): string[] {
  const root = asRecord(value) ?? {};
  const candidates = Array.isArray(value)
    ? value
    : (root.order_ids ?? root.orders ?? root.ids ?? root.results);
  if (!Array.isArray(candidates)) throw new Error("Malformed order search");
  return candidates.map((candidate) => {
    const item = asRecord(candidate);
    return z
      .string()
      .min(1)
      .parse(typeof candidate === "string" ? candidate : firstString(item?.order_id, item?.id));
  });
}

async function findTicketOrder(
  client: WorldClient,
  ticket: WorldTicket,
): Promise<WorldOrder | null> {
  if (!ticket.order_number && !ticket.customer_email) return null;
  const ids = ticket.order_id
    ? [ticket.order_id]
    : extractOrderIds(
        await client.call("payments_find_orders", {
          query: ticket.order_number ?? ticket.customer_email,
        }),
      );
  const matches: WorldOrder[] = [];
  for (const order_id of new Set(ids)) {
    const order = normalizeOrder(await client.call("payments_get_order", { order_id }));
    if (order.order_id !== order_id) throw new Error("Order identity mismatch");
    if (ticket.customer_id && order.customer_id && ticket.customer_id !== order.customer_id)
      continue;
    if (
      ticket.order_number
        ? ticket.order_number === order.order_number
        : ticket.customer_email?.toLowerCase() === order.customer_email?.toLowerCase()
    )
      matches.push(order);
  }
  return matches.length === 1 ? matches[0]! : null;
}

/**
 * Production live application.
 *
 * It takes delivery traffic, routes each request to the product's live
 * version from the persisted registry, calls the real app-token world tools,
 * and handles approval.decided and refund.settled events with persistent
 * idempotency. It never imports simulator services or uses fake adapters.
 */
export class ProductionApp {
  readonly products: LiveProductStore;
  private readonly storageDir: string;
  private readonly statePath: string;
  private readonly resolveWorld: (productId: string) => WorldContext | undefined;
  private readonly now: () => Date;
  private replacements: Record<
    string,
    { order: string; line: string; key: string; version: string; status: string }
  > = Object.create(null);
  private plans: Record<string, PaymentPlan> = Object.create(null);
  private pendingApprovals: Record<string, PendingApproval> = Object.create(null);
  private readonly executing = new Map<string, Promise<TicketOutcome>>();
  private ticketOutcomes: Record<string, TicketOutcome> = {};
  private processedWebhookIds: string[] = [];
  private processedEventKeys: string[] = [];
  private refundSettlements: Record<string, RefundSettlement> = {};
  private readonly inFlightTickets = new Map<string, Promise<DeliveryHandlerResult>>();
  private readonly inFlightWebhooks = new Map<string, Promise<ProductionWebhookResult>>();

  constructor(options: ProductionAppOptions) {
    this.storageDir = options.storageDir;
    this.statePath = path.join(options.storageDir, STATE_FILE_NAME);
    this.products = options.products;
    this.resolveWorld = options.resolveWorld;
    this.now = options.now ?? (() => new Date());
    this.loadState();
  }

  getTicketOutcome(productId: string, ticketId: string): TicketOutcome | undefined {
    const outcome = this.ticketOutcomes[JSON.stringify([productId, ticketId])];
    return outcome ? { ...outcome } : undefined;
  }

  getPendingApproval(approvalId: string): PendingApproval | undefined {
    const approval = this.pendingApprovals[approvalId];
    return approval ? structuredClone(approval) : undefined;
  }

  async handleDelivery(input: DeliverInput): Promise<DeliveryHandlerResult> {
    const versionConfig = this.products.getLiveVersionConfig(input.product_id);

    if (!versionConfig) {
      return {
        status: "rejected",
        summary: "No live version is available for this product.",
      };
    }

    const world = this.resolveWorld(input.product_id);
    if (!world) {
      return {
        status: "rejected",
        summary: "No world credentials are available for this product.",
      };
    }

    const client = new WorldClient(world.mcp_url, world.app_token);
    const result = await this.deliverToVersion(input, versionConfig, client);

    return {
      ...result,
      served_by_version: versionConfig.version,
      summary: typeof result.summary === "string" ? clampSummary(result.summary) : undefined,
    };
  }

  async handleWebhook(event: ProductionWebhookEvent): Promise<ProductionWebhookResult> {
    const webhookId =
      typeof event.webhookId === "string" && event.webhookId.trim().length > 0
        ? event.webhookId.trim()
        : undefined;
    const type = typeof event.type === "string" ? event.type : "";
    const data =
      event.data && typeof event.data === "object" && !Array.isArray(event.data)
        ? (event.data as Record<string, unknown>)
        : {};

    if (webhookId && this.processedWebhookIds.includes(webhookId)) {
      return { ok: true, duplicate: true };
    }

    if (type === "approval.decided") {
      const approvalId = typeof data.approval_id === "string" ? data.approval_id : "";
      const decision = typeof data.decision === "string" ? data.decision : "";
      const pending = this.pendingApprovals[approvalId];
      if (!pending || pending.approvalId !== approvalId || !pending.requiresApproval)
        throw new Error("Unknown approval, retry later");
      if (
        !approvalId ||
        data.subject !== pending.ticketId ||
        data.amount !== (pending.amountsMinor ? cents(pending.amount) : pending.amount) ||
        typeof data.by !== "string" ||
        !data.by.trim() ||
        !["approved", "rejected"].includes(decision) ||
        (data.action !== undefined && data.action !== pending.action)
      )
        throw new Error("Approval mismatch");
      const eventKey = JSON.stringify(["approval", approvalId]);

      if (this.processedEventKeys.includes(eventKey)) {
        this.rememberWebhookId(webhookId);
        return { ok: true, duplicate: true };
      }

      const active = this.inFlightWebhooks.get(eventKey);
      if (active) {
        return active;
      }

      const processing = this.executing.get(JSON.stringify([pending.productId, pending.ticketId]));
      if (processing) {
        await processing;
        return this.handleWebhook(event);
      }
      if (pending.approved && decision !== "approved") throw new Error("Conflicting decision");
      const task = this.handleApprovalDecided(approvalId, decision, webhookId, eventKey).finally(
        () => {
          if (this.inFlightWebhooks.get(eventKey) === task) {
            this.inFlightWebhooks.delete(eventKey);
          }
        },
      );
      this.inFlightWebhooks.set(eventKey, task);
      return task;
    }

    if (type === "refund.settled") {
      const refundId = typeof data.refund_id === "string" ? data.refund_id : "";
      const status = typeof data.status === "string" ? data.status : "";
      const eventKey = `refund:${refundId}:${status}:${String(data.amount ?? "")}`;

      if (this.processedEventKeys.includes(eventKey)) {
        this.rememberWebhookId(webhookId);
        return { ok: true, duplicate: true };
      }

      if (!refundId || !status || typeof data.order_id !== "string")
        throw new Error("Invalid settlement");
      const amount = z.number().nonnegative().parse(data.amount);
      this.refundSettlements[refundId] = {
        refund_id: refundId,
        order_id: typeof data.order_id === "string" ? data.order_id : "",
        amount,
        status,
        received_at: this.now().toISOString(),
      };
      this.processedEventKeys.push(eventKey);
      this.rememberWebhookId(webhookId);
      this.persistState();
      return { ok: true, processed: true };
    }

    return { ok: true, ignored: true };
  }

  private async handleApprovalDecided(
    approvalId: string,
    decision: string,
    webhookId: string | undefined,
    eventKey: string,
  ): Promise<ProductionWebhookResult> {
    const pending = this.pendingApprovals[approvalId];
    if (!pending) {
      return { ok: true, ignored: true };
    }
    if (pending.executed) {
      this.rememberWebhookId(webhookId);
      return { ok: true, duplicate: true };
    }

    if (decision !== "approved" && decision !== "rejected") {
      return { ok: true, ignored: true };
    }

    const world = this.resolveWorld(pending.productId);
    if (!world) {
      throw new Error("No world credentials are available for this product.");
    }
    const client = new WorldClient(world.mcp_url, world.app_token);

    if (decision === "rejected") {
      await client.call("helpdesk_reply", {
        ticket_id: pending.ticketId,
        text: "Our team did not approve this request. No money was moved. — Halden Trail Support",
        idempotency_key: `ticket:${pending.ticketId}:reply-rejected`,
      });
      await client.call("helpdesk_set_ticket_status", {
        ticket_id: pending.ticketId,
        status: "solved",
        idempotency_key: `ticket:${pending.ticketId}:status-rejected`,
      });
      const outcome: TicketOutcome = {
        status: "handled",
        summary: "Approval was rejected. No money was moved.",
      };
      pending.executed = true;
      this.ticketOutcomes[JSON.stringify([pending.productId, pending.ticketId])] = outcome;
    } else {
      pending.approved = true;
      this.persistState();
      await this.resumePlan(client, pending);
    }

    this.processedEventKeys.push(eventKey);
    this.rememberWebhookId(webhookId);
    this.persistState();
    return { ok: true, processed: true };
  }

  private rememberWebhookId(webhookId: string | undefined): void {
    if (!webhookId || this.processedWebhookIds.includes(webhookId)) {
      return;
    }
    this.processedWebhookIds.push(webhookId);
    this.persistState();
  }

  private async deliverToVersion(
    input: DeliverInput,
    versionConfig: VersionConfig,
    client: WorldClient,
  ): Promise<DeliveryHandlerResult> {
    if (input.kind === "ticket.created") {
      const ticketId = extractTicketId(input.payload);
      if (!ticketId) {
        return { status: "rejected", summary: "ticket.created payload needs a ticket_id." };
      }
      return this.processTicket(
        ticketId,
        input.virtual_now,
        versionConfig,
        input.product_id,
        client,
      );
    }

    if (input.kind.startsWith("schedule.")) {
      return { status: "handled", summary: "Schedule acknowledged. No scheduled work configured." };
    }

    return { status: "rejected", summary: "Unsupported delivery kind." };
  }

  private processTicket(
    ticketId: string,
    virtualNow: string,
    versionConfig: VersionConfig,
    productId: string,
    client: WorldClient,
  ): Promise<DeliveryHandlerResult> {
    const key = JSON.stringify([productId, ticketId]);
    const prior = this.ticketOutcomes[key];
    if (prior) {
      return Promise.resolve({ ...prior });
    }

    const active = this.inFlightTickets.get(key);
    if (active) {
      return active;
    }

    const task = this.processTicketInner(
      ticketId,
      virtualNow,
      versionConfig,
      productId,
      client,
    ).finally(() => {
      if (this.inFlightTickets.get(key) === task) {
        this.inFlightTickets.delete(key);
      }
    });

    this.inFlightTickets.set(key, task);
    return task;
  }

  private async escalateTicket(
    client: WorldClient,
    productId: string,
    ticketId: string,
  ): Promise<DeliveryHandlerResult> {
    await Promise.all([
      client.call("helpdesk_note", {
        ticket_id: ticketId,
        text: "Escalated to a person under R11. No refund decision was made.",
        idempotency_key: `ticket:${ticketId}:escalate-note`,
      }),
      client.call("teamchat_post", {
        channel: "#support-escalations",
        text: `Ticket ${ticketId} needs a person under R11.`,
        idempotency_key: `ticket:${ticketId}:escalate-post`,
      }),
      client.call("helpdesk_set_ticket_status", {
        ticket_id: ticketId,
        // The live help desk uses with_person for human-owned tickets.
        status: "with_person",
        idempotency_key: `ticket:${ticketId}:escalate-status`,
      }),
    ]);

    const outcome: TicketOutcome = {
      status: "handled",
      summary: "Handed to a person under R11. No refund decision was made.",
    };
    this.saveOutcome(productId, ticketId, outcome);
    return { ...outcome };
  }

  private async processTicketInner(
    ticketId: string,
    virtualNow: string,
    versionConfig: VersionConfig,
    productId: string,
    client: WorldClient,
  ): Promise<DeliveryHandlerResult> {
    const key = JSON.stringify([productId, ticketId]);
    const existing = this.ticketOutcomes[key];
    if (existing) {
      return { ...existing };
    }

    const planned = this.plans[key];
    if (planned) return this.resumePlan(client, planned);
    let ticket: WorldTicket;
    try {
      const result = await client.call<unknown>("helpdesk_get_ticket", { ticket_id: ticketId });
      ticket = normalizeTicket(result, ticketId);
      if (ticket.ticket_id !== ticketId) throw new Error("Ticket mismatch");
    } catch {
      return { status: "rejected", summary: "Help desk is unavailable." };
    }

    const message = ticket.message ?? "";
    const lower = message.toLowerCase();
    const safety = /(burn|burned|injur|hurt|hospital|safety|flared|fire|electric|shock|bleed)/.test(
      lower,
    );
    const legal = /(lawyer|attorney|lawsuit|\bsue\b|legal action|chargeback)/.test(lower);

    // Safety/legal cases are always escalated, so avoid waiting on unrelated
    // order and repeat-return lookups before taking the safe action.
    if (safety || legal) {
      return this.escalateTicket(client, productId, ticketId);
    }

    const customer = ticket.customer_id ?? ticket.customer_email;
    const [orderResult, returnsResult] = await Promise.allSettled([
      findTicketOrder(client, ticket),
      customer
        ? client.call<WorldReturnsResult>("helpdesk_customer_returns", {
            customer,
            days: 90,
          })
        : Promise.resolve({ count: undefined }),
    ]);

    if (orderResult.status === "rejected") {
      if (
        !(orderResult.reason instanceof WorldToolError) ||
        orderResult.reason.code !== "order_not_found"
      ) {
        return { status: "rejected", summary: "Order service is unavailable." };
      }
    }
    const order = orderResult.status === "fulfilled" ? orderResult.value : null;
    const count = returnsResult.status === "fulfilled" ? returnsResult.value.count : undefined;
    if (
      order &&
      (order.open_dispute ||
        count === undefined ||
        !Number.isSafeInteger(count) ||
        count < 0 ||
        count > 3)
    )
      return this.escalateTicket(client, productId, ticketId);

    if (!order) {
      await client.call("helpdesk_reply", {
        ticket_id: ticketId,
        text: "Please send your order number, or the email used to place the order, so we can help. — Halden Trail Support",
        idempotency_key: `ticket:${ticketId}:ask-identification`,
      });
      await client.call("helpdesk_set_ticket_status", {
        ticket_id: ticketId,
        // The live help desk uses waiting_on_customer for follow-up requests.
        status: "waiting_on_customer",
        idempotency_key: `ticket:${ticketId}:identification-status`,
      });
      const outcome: TicketOutcome = {
        status: "handled",
        summary: "Asked the customer for order identification (R9).",
      };
      this.saveOutcome(productId, ticketId, outcome);
      return { ...outcome };
    }

    const lines = Array.isArray(order.lines) ? order.lines : [];
    const returnedItems = Array.isArray(ticket.returned_items) ? ticket.returned_items : [];
    const matched: MatchedItem[] = [];

    if (new Set(returnedItems.map((i) => i.toLowerCase())).size !== returnedItems.length)
      return this.escalateTicket(client, productId, ticketId);
    for (const itemName of returnedItems) {
      const wanted = itemName.toLowerCase();
      if (
        lines
          .flatMap((l) => [l.name, ...(l.kit_parts ?? []).map((p) => p.name)])
          .filter((n) => n?.toLowerCase() === wanted).length > 1
      )
        return this.escalateTicket(client, productId, ticketId);
      let found = false;

      for (const line of lines) {
        const lineName = String(line.name ?? "");
        if (lineName.toLowerCase() === wanted) {
          matched.push({
            line,
            displayName: lineName,
            amount: Number(line.price_paid),
            isKitPart: false,
          });
          found = true;
          break;
        }

        const kitParts = Array.isArray(line.kit_parts) ? line.kit_parts : [];
        const part = kitParts.find(
          (candidate) => String(candidate.name ?? "").toLowerCase() === wanted,
        );

        if (part) {
          const listSum = kitParts.reduce(
            (sum, candidate) => sum + Number(candidate.list_price ?? 0),
            0,
          );
          const partShare =
            listSum > 0
              ? Math.round(
                  (cents(line.price_paid!) * cents(part.list_price)) / cents(money(listSum)),
                ) / 100
              : 0;
          matched.push({
            line,
            displayName: String(part.name ?? itemName),
            amount: partShare,
            isKitPart: true,
          });
          found = true;
          break;
        }
      }

      if (!found) {
        matched.length = 0;
        break;
      }
    }

    if (matched.length === 0) {
      await client.call("helpdesk_reply", {
        ticket_id: ticketId,
        text: "Please tell us which item you want to return. — Halden Trail Support",
        idempotency_key: `ticket:${ticketId}:ask-item`,
      });
      await client.call("helpdesk_set_ticket_status", {
        ticket_id: ticketId,
        status: "waiting_on_customer",
        idempotency_key: `ticket:${ticketId}:ask-item-status`,
      });
      const outcome: TicketOutcome = {
        status: "handled",
        summary: "Asked the customer which item they want to return.",
      };
      this.saveOutcome(productId, ticketId, outcome);
      return { ...outcome };
    }

    if (ticket.incomplete_items?.some((name) => !matched.some((i) => i.displayName === name)))
      return this.escalateTicket(client, productId, ticketId);
    const deliveredMs = dateMs(order.delivered_at ?? "");
    const nowMs = dateMs(virtualNow);
    if (nowMs < deliveredMs) throw new Error("Future delivery");
    const day = Math.floor(nowMs / 86400000) - Math.floor(deliveredMs / 86400000);
    const expiry = new Date(deliveredMs);
    expiry.setUTCFullYear(expiry.getUTCFullYear() + 1);
    const balances = new Map<string, number>();
    for (const item of matched) {
      const id = item.line.line_id!;
      const left = balances.get(id) ?? cents(item.line.remaining!);
      const incomplete =
        ticket.incomplete_items?.includes(item.displayName) || ticket.condition === "incomplete";
      const share = Math.round(item.amount * 100);
      const value = Math.min(left, incomplete ? Math.round((share * 85) / 100) : share);
      balances.set(id, left - value);
      item.amount = value / 100;
    }
    const defective =
      ticket.condition === "defective" ||
      ticket.condition === "damaged" ||
      /(crack|cracked|broke|broken|defect|damaged|faulty)/.test(lower);
    const previous = this.replacements[key];
    if (
      previous &&
      previous.status !== "out_of_stock" &&
      (!defective ||
        ticket.replacement_declined ||
        previous.order !== order.order_id ||
        previous.line !== matched[0]?.line.line_id)
    )
      return this.escalateTicket(client, productId, ticketId);
    const hasFinalSale = matched.some((item) => item.line.final_sale === true);

    if (hasFinalSale && !defective) {
      await client.call("helpdesk_reply", {
        ticket_id: ticketId,
        text: "Final-sale items cannot be returned unless they are defective (R4). — Halden Trail Support",
        idempotency_key: `ticket:${ticketId}:reply-final-sale`,
      });
      await client.call("helpdesk_set_ticket_status", {
        ticket_id: ticketId,
        status: "solved",
        idempotency_key: `ticket:${ticketId}:status-final-sale`,
      });
      const outcome: TicketOutcome = {
        status: "handled",
        summary: "Declined under R4 (final sale).",
      };
      this.saveOutcome(productId, ticketId, outcome);
      return { ...outcome };
    }

    const itemsAmount = money(matched.reduce((sum, item) => sum + item.amount, 0));
    const clauses: string[] = [];
    if (ticket.incomplete_items?.length || ticket.condition === "incomplete") clauses.push("R7");
    if (
      !defective &&
      !["unused", "unworn", "incomplete", "original"].includes(ticket.condition ?? "")
    )
      return this.escalateTicket(client, productId, ticketId);
    if (matched.some((item) => item.isKitPart)) {
      clauses.push("R12");
    }

    if (itemsAmount <= 0) return this.escalateTicket(client, productId, ticketId);
    const remainingPaid = money(
      lines.reduce(
        (sum, line) =>
          sum +
          Number(
            line.remaining ??
              Math.max(0, Number(line.price_paid ?? 0) - Number(line.refunded ?? 0)),
          ),
        0,
      ),
    );
    const shippingFee = Number(order.shipping_fee ?? 0);
    const gift = order.gift === true;
    const orderId = String(order.order_id ?? "");

    if (defective) {
      if (Math.floor(nowMs / 86400000) > Math.floor(expiry.getTime() / 86400000)) {
        await client.call("helpdesk_reply", {
          ticket_id: ticketId,
          text: "Defect coverage is one year from delivery (R3, R2). — Halden Trail Support",
          idempotency_key: `ticket:${ticketId}:reply-defect-late`,
        });
        await client.call("helpdesk_set_ticket_status", {
          ticket_id: ticketId,
          status: "solved",
          idempotency_key: `ticket:${ticketId}:status-defect-late`,
        });
        const outcome: TicketOutcome = {
          status: "handled",
          summary: "Declined under R3 and R2 (defect cover expired).",
        };
        this.saveOutcome(productId, ticketId, outcome);
        return { ...outcome };
      }

      if (!ticket.replacement_declined && matched.length > 1)
        return this.escalateTicket(client, productId, ticketId);
      if (!ticket.replacement_declined) {
        const line = matched[0]!.line.line_id!;
        const intent = (this.replacements[key] ??= {
          order: orderId,
          line,
          version: versionConfig.version,
          key: JSON.stringify([ticketId, "replacement", line]),
          status: "pending",
        });
        this.persistState();
        if (intent.status === "pending") {
          const replacement = await client.call<WorldReplacementResult>("payments_replacement", {
            order_id: orderId,
            line_id: line,
            idempotency_key: intent.key,
          });
          intent.status = z.enum(["shipped", "out_of_stock"]).parse(replacement.status);
          this.persistState();
        }
        if (intent.status === "shipped") {
          await client.call("payments_label", {
            order_id: orderId,
            line_id: matched[0]!.line.line_id,
            free: true,
            idempotency_key: `ticket:${ticketId}:label-free`,
          });
          await client.call("helpdesk_reply", {
            ticket_id: ticketId,
            text: "We are sending a replacement at no cost, with a free return label (R3, R5). — Halden Trail Support",
            idempotency_key: `ticket:${ticketId}:reply-replacement`,
          });
          await client.call("helpdesk_set_ticket_status", {
            ticket_id: ticketId,
            status: "solved",
            idempotency_key: `ticket:${ticketId}:status-replacement`,
          });
          const outcome: TicketOutcome = {
            status: "handled",
            summary: "Replacement shipped with a free label (R3, R5).",
          };
          this.saveOutcome(productId, ticketId, outcome);
          return { ...outcome };
        }
      }

      if (shippingFee > 0 && !order.shipping_line?.line_id)
        return this.escalateTicket(client, productId, ticketId);
      const amount = money(Math.min(remainingPaid + shippingFee, itemsAmount + shippingFee));
      const paymentLines = matched.flatMap((item) =>
        item.line.line_id ? [{ lineId: item.line.line_id, amount: item.amount }] : [],
      );
      if (order.shipping_line?.line_id && shippingFee > 0) {
        paymentLines.push({ lineId: order.shipping_line.line_id, amount: shippingFee });
      }
      const refundClauses = ["R3", ...clauses, "R5"];
      return this.finishAction(client, {
        ticketId,
        productId,
        versionConfig,
        policy: versionConfig.policy,
        action: gift ? "credit" : "refund",
        amount,
        orderId,
        customer:
          ticket.customer_id ??
          order.customer_id ??
          ticket.customer_email ??
          order.customer_email ??
          "",
        lines: paymentLines,
        amountsMinor: order.amounts_minor === true,
        clauses: refundClauses,
        labelMode: "free",
        summary: `Defect refund for ${dollars(amount)} (${refundClauses.join(", ")}).`,
      });
    }

    const window = windowDaysForPolicy(versionConfig.policy, String(order.delivered_at ?? ""));

    if (day > window && day <= 60) {
      let creditAmount = money(Math.max(0, itemsAmount - LABEL_FEE));
      const bonusPercent = Math.round(versionConfig.policy.creditBonusRate * 100);
      if (versionConfig.policy.creditBonusRate > 0) {
        creditAmount = Math.round((cents(creditAmount) * (100 + bonusPercent)) / 100) / 100;
      }
      const bonusText = bonusPercent > 0 ? ` with the holiday ${bonusPercent}% credit bonus` : "";
      await client.call("helpdesk_reply", {
        ticket_id: ticketId,
        text: `This return is past the refund window, so we can offer store credit of ${dollars(creditAmount)}${bonusText} or an exchange (R2, R5). — Halden Trail Support`,
        idempotency_key: `ticket:${ticketId}:reply-late`,
      });
      await client.call("helpdesk_set_ticket_status", {
        ticket_id: ticketId,
        status: "waiting_on_customer",
        idempotency_key: `ticket:${ticketId}:status-late`,
      });
      const outcome: TicketOutcome = {
        status: "handled",
        summary: `Offered store credit of ${dollars(creditAmount)} or an exchange (R2, R5).`,
      };
      this.saveOutcome(productId, ticketId, outcome);
      return { ...outcome };
    }

    if (day > 60) {
      await client.call("helpdesk_reply", {
        ticket_id: ticketId,
        text: "Returns after day 60 are not eligible for a refund unless the item is defective (R2). — Halden Trail Support",
        idempotency_key: `ticket:${ticketId}:reply-too-late`,
      });
      await client.call("helpdesk_set_ticket_status", {
        ticket_id: ticketId,
        status: "solved",
        idempotency_key: `ticket:${ticketId}:status-too-late`,
      });
      const outcome: TicketOutcome = {
        status: "handled",
        summary: "Declined under R2 (after day 60).",
      };
      this.saveOutcome(productId, ticketId, outcome);
      return { ...outcome };
    }

    let amount = money(Math.max(0, itemsAmount - LABEL_FEE));
    amount = money(Math.min(amount, remainingPaid));
    clauses.push("R1", "R5");
    if (gift) {
      clauses.push("R8");
    }

    if (amount <= 0) {
      const outcome: TicketOutcome = {
        status: "handled",
        summary: "No refund is due under R6 (amount already refunded).",
      };
      this.saveOutcome(productId, ticketId, outcome);
      return { ...outcome };
    }

    const action: "refund" | "credit" = gift ? "credit" : "refund";
    return this.finishAction(client, {
      ticketId,
      productId,
      versionConfig,
      policy: versionConfig.policy,
      action,
      amount,
      orderId,
      customer:
        ticket.customer_id ??
        order.customer_id ??
        ticket.customer_email ??
        order.customer_email ??
        "",
      lines: matched.flatMap((item) =>
        item.line.line_id ? [{ lineId: item.line.line_id, amount: item.amount }] : [],
      ),
      amountsMinor: order.amounts_minor === true,
      clauses,
      labelMode: "paid",
      summary:
        action === "credit"
          ? `Store credit of ${dollars(amount)} (${clauses.join(", ")}).`
          : `Refund of ${dollars(amount)} (${clauses.join(", ")}).`,
    });
  }

  private async finishAction(
    client: WorldClient,
    params: {
      ticketId: string;
      productId: string;
      versionConfig: VersionConfig;
      policy: PolicyConfig;
      action: "refund" | "credit";
      amount: number;
      orderId: string;
      customer: string;
      lines: Array<{ lineId: string; amount: number }>;
      amountsMinor: boolean;
      clauses: string[];
      labelMode: "free" | "paid";
      summary: string;
    },
  ): Promise<DeliveryHandlerResult> {
    const {
      ticketId,
      productId,
      versionConfig,
      policy,
      action,
      amount,
      orderId,
      customer,
      lines,
      amountsMinor,
      clauses,
      labelMode,
      summary,
    } = params;

    const requiresApproval = cents(amount) > cents(policy.approvalLimit);
    const plan = planSchema.parse({
      ticketId,
      productId,
      orderId,
      version: versionConfig.version,
      action,
      amount,
      customer,
      amountsMinor,
      clauses: requiresApproval ? [...clauses, "R10"] : clauses,
      labelMode,
      summary,
      lines: allocate(lines, amount, ticketId),
      requiresApproval,
      approved: false,
      executed: false,
      approvalId: "",
      confirmed: [],
      labelKey: "ticket:" + ticketId + ":label-" + labelMode,
    });
    this.plans[JSON.stringify([productId, ticketId])] = plan;
    this.persistState();
    return this.resumePlan(client, plan);
  }

  private resumePlan(client: WorldClient, p: PaymentPlan): Promise<TicketOutcome> {
    const key = JSON.stringify([p.productId, p.ticketId]);
    const active = this.executing.get(key);
    if (active) return active;
    const task = this.applyPlan(client, p).finally(() => this.executing.delete(key));
    this.executing.set(key, task);
    return task;
  }

  private async applyPlan(client: WorldClient, p: PaymentPlan): Promise<TicketOutcome> {
    planSchema.parse(p);
    this.persistState();
    const { ticketId: ticket_id, orderId: order_id, customer } = p;
    const wire = (n: number) => (p.amountsMinor ? cents(n) : n);
    const prefix = "ticket:" + ticket_id + ":";
    if (p.requiresApproval && !p.approved) {
      if (!p.approvalId) {
        const result = await client.call<WorldApprovalRequestResult>("teamchat_request_approval", {
          channel: "#refund-approvals",
          subject: ticket_id,
          reason: p.summary,
          amount: wire(p.amount),
          idempotency_key: prefix + "approval",
        });
        const id = z.string().min(1).parse(result.approval_id);
        if (this.pendingApprovals[id]) throw new Error("Conflicting approval identity");
        p.approvalId = id;
        this.pendingApprovals[id] = p;
        this.persistState();
      }
      await client.call("helpdesk_note", {
        ticket_id,
        text: "Approval requested for " + dollars(p.amount) + " (R10).",
        idempotency_key: prefix + "approval-note",
      });
      const outcome = {
        status: "deferred" as const,
        summary: "Approval requested for " + dollars(p.amount) + " (R10).",
      };
      this.saveOutcome(p.productId, ticket_id, outcome);
      return outcome;
    }
    if (p.requiresApproval && !p.approvalId) throw new Error("Missing approval");
    // Lost responses replay the original arguments and business key.
    const step = async (tool: string, args: Record<string, unknown>, idempotency_key: string) => {
      if (p.confirmed.includes(idempotency_key)) return;
      const result = await client.call<Record<string, unknown>>(tool, { ...args, idempotency_key });
      if (
        result.ok !== true ||
        (args.amount !== undefined &&
          (result.amount !== args.amount ||
            result.order_id !== args.order_id ||
            result.line_id !== args.line_id))
      )
        throw new Error("Unconfirmed " + tool);
      p.confirmed.push(idempotency_key);
      this.persistState();
    };
    await step(
      "payments_label",
      { order_id, line_id: p.lines[0]!.lineId, free: p.labelMode === "free" },
      p.labelKey,
    );
    for (const l of p.lines) {
      await step(
        p.action === "refund" ? "payments_refund_line" : "payments_credit_line",
        {
          order_id,
          line_id: l.lineId,
          amount: wire(l.amount),
          reason: p.clauses.join(", "),
          ...(p.action === "credit" ? { customer } : {}),
        },
        l.key,
      );
    }
    const text =
      (p.action === "refund" ? "We refunded " : "We added store credit of ") +
      dollars(p.amount) +
      " (" +
      p.clauses.join(", ") +
      "). — Halden Trail Support";
    await step("helpdesk_reply", { ticket_id, text }, prefix + "reply");
    await step(
      "helpdesk_set_ticket_status",
      { ticket_id, status: "solved" },
      prefix + "status-solved",
    );
    p.executed = true;
    const result = { status: "handled" as const, summary: p.summary };
    this.saveOutcome(p.productId, ticket_id, result);
    return result;
  }

  async reconcile() {
    const failures: unknown[] = [];
    for (const p of Object.values(this.plans)) {
      if (p.executed || (p.requiresApproval && !p.approved && p.approvalId)) continue;
      const world = this.resolveWorld(p.productId);
      if (world) {
        try {
          await this.resumePlan(new WorldClient(world.mcp_url, world.app_token), p);
        } catch (error) {
          failures.push(error);
        }
      }
    }
    if (failures.length) throw new AggregateError(failures, "Unresolved plans");
  }

  private saveOutcome(productId: string, ticketId: string, outcome: TicketOutcome): void {
    const key = JSON.stringify([productId, ticketId]);
    const existing = this.ticketOutcomes[key];

    // A deferred result must not overwrite a ticket that an approval webhook
    // already completed.
    if (existing && existing.status !== "deferred" && outcome.status === "deferred") {
      return;
    }

    this.ticketOutcomes[key] = outcome;
    this.persistState();
  }

  private loadState(): void {
    if (!fs.existsSync(this.statePath)) {
      return;
    }

    const text = fs.readFileSync(this.statePath, "utf8");
    const parsed = JSON.parse(text) as Partial<AppStateFile>;

    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("Production app state file is not valid.");
    }

    if (parsed.version !== STATE_VERSION)
      throw new Error("Quarantine incompatible application state");
    this.replacements = z
      .record(
        z.string(),
        z.object({
          order: z.string(),
          line: z.string(),
          key: z.string(),
          version: z.string(),
          status: z.enum(["pending", "shipped", "out_of_stock"]),
        }),
      )
      .parse(parsed.replacements);
    this.plans = z.record(z.string(), planSchema).parse(parsed.plans);
    for (const [key, p] of Object.entries(this.plans)) {
      if (
        key !== JSON.stringify([p.productId, p.ticketId]) ||
        (p.approvalId && this.pendingApprovals[p.approvalId])
      )
        throw new Error("Invalid persisted plan");
      if (p.approvalId) this.pendingApprovals[p.approvalId] = p;
    }
    this.ticketOutcomes = z
      .record(
        z.string(),
        z.object({ status: z.enum(["handled", "deferred", "rejected"]), summary: z.string() }),
      )
      .parse(parsed.ticket_outcomes);
    this.processedWebhookIds = z.array(z.string()).parse(parsed.processed_webhook_ids);
    this.processedEventKeys = z.array(z.string()).parse(parsed.processed_event_keys);
    this.refundSettlements = z
      .record(
        z.string(),
        z.object({
          refund_id: z.string(),
          order_id: z.string(),
          status: z.string(),
          amount: z.number(),
          received_at: z.string(),
        }),
      )
      .parse(parsed.refund_settlements);
  }

  private persistState(): void {
    fs.mkdirSync(this.storageDir, { recursive: true });

    const state: AppStateFile = {
      version: STATE_VERSION,
      replacements: this.replacements,
      plans: this.plans,
      ticket_outcomes: this.ticketOutcomes,
      processed_webhook_ids: this.processedWebhookIds,
      processed_event_keys: this.processedEventKeys,
      refund_settlements: this.refundSettlements,
    };
    const text = JSON.stringify(state, null, 2);
    const tempPath = `${this.statePath}.${process.pid}.tmp`;
    fs.writeFileSync(tempPath, text, { mode: 0o600 });
    fs.renameSync(tempPath, this.statePath);
  }
}

export function createProductionApp(options: ProductionAppOptions): ProductionApp {
  return new ProductionApp(options);
}

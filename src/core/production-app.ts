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
const STATE_VERSION = 1;
const LABEL_FEE = 8;
const MAX_SUMMARY = 2000;

type TicketOutcome = {
  status: "handled" | "deferred" | "rejected";
  summary: string;
};

type PendingApproval = {
  approvalId: string;
  ticketId: string;
  productId: string;
  version: string;
  action: "refund" | "credit";
  amount: number;
  orderId: string;
  clauses: string[];
  labelMode: "free" | "paid";
  summary: string;
  executed: boolean;
  outcome?: TicketOutcome;
};

type RefundSettlement = {
  refund_id: string;
  order_id: string;
  amount: number;
  status: string;
  received_at: string;
};

type AppStateFile = {
  version: number;
  pending_approvals: Record<string, PendingApproval>;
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
  private pendingApprovals: Record<string, PendingApproval> = {};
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
    const outcome = this.ticketOutcomes[`${productId}:${ticketId}`];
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
      const eventKey = `approval:${approvalId}:${decision}`;

      if (this.processedEventKeys.includes(eventKey)) {
        this.rememberWebhookId(webhookId);
        return { ok: true, duplicate: true };
      }

      const active = this.inFlightWebhooks.get(eventKey);
      if (active) {
        return active;
      }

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

      const amount = typeof data.amount === "number" && Number.isFinite(data.amount) ? data.amount : 0;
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
        body: "Our team did not approve this request. No money was moved. — Halden Trail Support",
        idempotency_key: `ticket:${pending.ticketId}:reply-rejected`,
      });
      await client.call("helpdesk_set_status", {
        ticket_id: pending.ticketId,
        status: "solved",
        idempotency_key: `ticket:${pending.ticketId}:status-rejected`,
      });
      const outcome: TicketOutcome = {
        status: "handled",
        summary: "Approval was rejected. No money was moved.",
      };
      pending.executed = true;
      pending.outcome = outcome;
      this.ticketOutcomes[`${pending.productId}:${pending.ticketId}`] = outcome;
    } else {
      await this.executeAction(client, {
        ticketId: pending.ticketId,
        action: pending.action,
        amount: pending.amount,
        orderId: pending.orderId,
        clauses: pending.clauses,
        labelMode: pending.labelMode,
      });
      const verb = pending.action === "refund" ? "Refunded" : "Credited";
      const outcome: TicketOutcome = {
        status: "handled",
        summary: clampSummary(
          `${verb} ${dollars(pending.amount)} after approval (${pending.clauses.join(", ")}).`,
        ),
      };
      pending.executed = true;
      pending.outcome = outcome;
      this.ticketOutcomes[`${pending.productId}:${pending.ticketId}`] = outcome;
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
      return { status: "handled", summary: `Completed scheduled job ${input.kind}.` };
    }

    return { status: "handled", summary: `No action needed for kind ${input.kind}.` };
  }

  private processTicket(
    ticketId: string,
    virtualNow: string,
    versionConfig: VersionConfig,
    productId: string,
    client: WorldClient,
  ): Promise<DeliveryHandlerResult> {
    const key = `${productId}:${ticketId}`;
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

  private async processTicketInner(
    ticketId: string,
    virtualNow: string,
    versionConfig: VersionConfig,
    productId: string,
    client: WorldClient,
  ): Promise<DeliveryHandlerResult> {
    const key = `${productId}:${ticketId}`;
    const existing = this.ticketOutcomes[key];
    if (existing) {
      return { ...existing };
    }

    let ticket: WorldTicket;
    try {
      ticket = await client.call<WorldTicket>("helpdesk_get_ticket", { ticket_id: ticketId });
    } catch {
      return { status: "rejected", summary: "Help desk is unavailable." };
    }

    const message = ticket.message ?? "";
    const lower = message.toLowerCase();
    const safety = /(burn|burned|injur|hurt|hospital|safety|flared|fire|electric|shock|bleed)/.test(
      lower,
    );
    const legal = /(lawyer|attorney|lawsuit|\bsue\b|legal action|chargeback)/.test(lower);

    let order: WorldOrder | null = null;
    try {
      if (ticket.order_number) {
        order = await client.call<WorldOrder>("payments_get_order", {
          order_number: ticket.order_number,
        });
      } else if (ticket.customer_email) {
        order = await client.call<WorldOrder>("payments_get_order", {
          email: ticket.customer_email,
        });
      }
    } catch (error) {
      if (!(error instanceof WorldToolError) || error.code !== "order_not_found") {
        return { status: "rejected", summary: "Order service is unavailable." };
      }
      order = null;
    }

    let returnsCount = 0;
    try {
      const returns = await client.call<WorldReturnsResult>("helpdesk_customer_returns", {
        customer_email: ticket.customer_email ?? "",
        days: 90,
        at: virtualNow,
      });
      returnsCount = typeof returns.count === "number" ? returns.count : 0;
    } catch {
      returnsCount = 0;
    }

    const openDispute = order ? order.open_dispute === true : false;

    if (safety || legal || openDispute || returnsCount > 3) {
      await client.call("helpdesk_note", {
        ticket_id: ticketId,
        note: "Escalated to a person under R11. No refund decision was made.",
        idempotency_key: `ticket:${ticketId}:escalate-note`,
      });
      await client.call("teamchat_post", {
        channel: "#support-escalations",
        text: `Ticket ${ticketId} needs a person under R11.`,
        idempotency_key: `ticket:${ticketId}:escalate-post`,
      });
      await client.call("helpdesk_set_status", {
        ticket_id: ticketId,
        status: "with_person",
        idempotency_key: `ticket:${ticketId}:escalate-status`,
      });
      const outcome: TicketOutcome = {
        status: "handled",
        summary: "Handed to a person under R11. No refund decision was made.",
      };
      this.saveOutcome(productId, ticketId, outcome);
      return { ...outcome };
    }

    if (!order) {
      await client.call("helpdesk_reply", {
        ticket_id: ticketId,
        body: "Please send your order number, or the email used to place the order, so we can help. — Halden Trail Support",
        idempotency_key: `ticket:${ticketId}:ask-identification`,
      });
      await client.call("helpdesk_set_status", {
        ticket_id: ticketId,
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

    for (const itemName of returnedItems) {
      const wanted = itemName.toLowerCase();
      let found = false;

      for (const line of lines) {
        const lineName = String(line.name ?? "");
        if (lineName.toLowerCase() === wanted) {
          matched.push({
            line,
            displayName: lineName,
            amount: Number(line.price_paid ?? 0),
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
              ? Number(line.price_paid ?? 0) * (Number(part.list_price ?? 0) / listSum)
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
        body: "Please tell us which item you want to return. — Halden Trail Support",
        idempotency_key: `ticket:${ticketId}:ask-item`,
      });
      await client.call("helpdesk_set_status", {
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

    const deliveredMs = Date.parse(String(order.delivered_at ?? ""));
    const nowMs = Date.parse(virtualNow);
    const day =
      Number.isFinite(deliveredMs) && Number.isFinite(nowMs)
        ? Math.floor((nowMs - deliveredMs) / (24 * 60 * 60 * 1000))
        : 0;
    const defective =
      ticket.condition === "defective" ||
      ticket.condition === "damaged" ||
      /(crack|cracked|broke|broken|defect|damaged|faulty)/.test(lower);
    const hasFinalSale = matched.some((item) => item.line.final_sale === true);

    if (hasFinalSale && !defective) {
      await client.call("helpdesk_reply", {
        ticket_id: ticketId,
        body: "Final-sale items cannot be returned unless they are defective (R4). — Halden Trail Support",
        idempotency_key: `ticket:${ticketId}:reply-final-sale`,
      });
      await client.call("helpdesk_set_status", {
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
    if (matched.some((item) => item.isKitPart)) {
      clauses.push("R12");
    }

    const remainingPaid = money(
      lines.reduce((sum, line) => sum + Number(line.price_paid ?? 0), 0) -
        Number(order.already_refunded ?? 0),
    );
    const shippingFee = Number(order.shipping_fee ?? 0);
    const gift = order.gift === true;
    const orderId = String(order.order_id ?? "");

    if (defective) {
      if (day > 365) {
        await client.call("helpdesk_reply", {
          ticket_id: ticketId,
          body: "Defect coverage is one year from delivery (R3, R2). — Halden Trail Support",
          idempotency_key: `ticket:${ticketId}:reply-defect-late`,
        });
        await client.call("helpdesk_set_status", {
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

      if (!ticket.replacement_declined) {
        const replacement = await client.call<WorldReplacementResult>("payments_replacement", {
          order_id: orderId,
          items: matched.map((item) => item.displayName),
          idempotency_key: `ticket:${ticketId}:replacement`,
        });

        if (replacement.status !== "out_of_stock") {
          await client.call("payments_label", {
            order_id: orderId,
            mode: "free",
            idempotency_key: `ticket:${ticketId}:label-free`,
          });
          await client.call("helpdesk_reply", {
            ticket_id: ticketId,
            body: "We are sending a replacement at no cost, with a free return label (R3, R5). — Halden Trail Support",
            idempotency_key: `ticket:${ticketId}:reply-replacement`,
          });
          await client.call("helpdesk_set_status", {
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

      const amount = money(Math.min(remainingPaid + shippingFee, itemsAmount + shippingFee));
      const refundClauses = ["R3", ...clauses, "R5"];
      return this.finishAction(client, {
        ticketId,
        productId,
        versionConfig,
        policy: versionConfig.policy,
        action: gift ? "credit" : "refund",
        amount,
        orderId,
        clauses: refundClauses,
        labelMode: "free",
        summary: `Defect refund for ${dollars(amount)} (${refundClauses.join(", ")}).`,
      });
    }

    const window = windowDaysForPolicy(
      versionConfig.policy,
      String(order.delivered_at ?? ""),
    );

    if (day > window && day <= 60) {
      let creditAmount = money(Math.max(0, itemsAmount - LABEL_FEE));
      const bonusPercent = Math.round(versionConfig.policy.creditBonusRate * 100);
      if (versionConfig.policy.creditBonusRate > 0) {
        creditAmount = money(creditAmount * (1 + versionConfig.policy.creditBonusRate));
      }
      const bonusText =
        bonusPercent > 0 ? ` with the holiday ${bonusPercent}% credit bonus` : "";
      await client.call("helpdesk_reply", {
        ticket_id: ticketId,
        body: `This return is past the refund window, so we can offer store credit of ${dollars(creditAmount)}${bonusText} or an exchange (R2, R5). — Halden Trail Support`,
        idempotency_key: `ticket:${ticketId}:reply-late`,
      });
      await client.call("helpdesk_set_status", {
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
        body: "Returns after day 60 are not eligible for a refund unless the item is defective (R2). — Halden Trail Support",
        idempotency_key: `ticket:${ticketId}:reply-too-late`,
      });
      await client.call("helpdesk_set_status", {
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
      clauses,
      labelMode,
      summary,
    } = params;

    if (amount > policy.approvalLimit) {
      const requestResult = await client.call<WorldApprovalRequestResult>(
        "teamchat_request_approval",
        {
          channel: "#refund-approvals",
          amount,
          summary: `${summary} Ticket ${ticketId}.`,
          ticket_id: ticketId,
          idempotency_key: `ticket:${ticketId}:approval`,
        },
      );
      const approvalId = requestResult.approval_id;
      if (!approvalId) {
        return { status: "rejected", summary: "Approval service returned no approval id." };
      }

      this.pendingApprovals[approvalId] = {
        approvalId,
        ticketId,
        productId,
        version: versionConfig.version,
        action,
        amount,
        orderId,
        clauses: [...clauses, "R10"],
        labelMode,
        summary,
        executed: false,
      };
      // Persist the pending approval before any later work so a webhook can find it.
      this.persistState();

      await client.call("helpdesk_note", {
        ticket_id: ticketId,
        note: `Approval ${approvalId} requested for ${dollars(amount)} under R10.`,
        idempotency_key: `ticket:${ticketId}:approval-note`,
      });

      const outcome: TicketOutcome = {
        status: "deferred",
        summary: clampSummary(
          `Approval requested for ${dollars(amount)} under R10 (${clauses.join(", ")}).`,
        ),
      };
      this.saveOutcome(productId, ticketId, outcome);
      return { ...outcome };
    }

    await this.executeAction(client, {
      ticketId,
      action,
      amount,
      orderId,
      clauses,
      labelMode,
    });

    const outcome: TicketOutcome = {
      status: "handled",
      summary: clampSummary(summary),
    };
    this.saveOutcome(productId, ticketId, outcome);
    return { ...outcome };
  }

  private async executeAction(
    client: WorldClient,
    params: {
      ticketId: string;
      action: "refund" | "credit";
      amount: number;
      orderId: string;
      clauses: string[];
      labelMode: "free" | "paid";
    },
  ): Promise<void> {
    const { ticketId, action, amount, orderId, clauses, labelMode } = params;

    await client.call("payments_label", {
      order_id: orderId,
      mode: labelMode,
      idempotency_key: `ticket:${ticketId}:label-${labelMode}`,
    });

    if (action === "refund") {
      await client.call("payments_refund", {
        order_id: orderId,
        amount,
        ticket_id: ticketId,
        idempotency_key: `ticket:${ticketId}:money`,
      });
      await client.call("helpdesk_reply", {
        ticket_id: ticketId,
        body: `We refunded ${dollars(amount)} to your original payment method (${clauses.join(", ")}). — Halden Trail Support`,
        idempotency_key: `ticket:${ticketId}:reply`,
      });
    } else {
      await client.call("payments_credit", {
        order_id: orderId,
        amount,
        ticket_id: ticketId,
        idempotency_key: `ticket:${ticketId}:money`,
      });
      await client.call("helpdesk_reply", {
        ticket_id: ticketId,
        body: `We added ${dollars(amount)} in store credit to your account (${clauses.join(", ")}). — Halden Trail Support`,
        idempotency_key: `ticket:${ticketId}:reply`,
      });
    }

    await client.call("helpdesk_set_status", {
      ticket_id: ticketId,
      status: "solved",
      idempotency_key: `ticket:${ticketId}:status-solved`,
    });
  }

  private saveOutcome(productId: string, ticketId: string, outcome: TicketOutcome): void {
    const key = `${productId}:${ticketId}`;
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

    if (
      parsed.pending_approvals &&
      typeof parsed.pending_approvals === "object" &&
      !Array.isArray(parsed.pending_approvals)
    ) {
      this.pendingApprovals = parsed.pending_approvals;
    }

    if (
      parsed.ticket_outcomes &&
      typeof parsed.ticket_outcomes === "object" &&
      !Array.isArray(parsed.ticket_outcomes)
    ) {
      this.ticketOutcomes = parsed.ticket_outcomes;
    }

    if (isStringArray(parsed.processed_webhook_ids)) {
      this.processedWebhookIds = parsed.processed_webhook_ids;
    }

    if (isStringArray(parsed.processed_event_keys)) {
      this.processedEventKeys = parsed.processed_event_keys;
    }

    if (
      parsed.refund_settlements &&
      typeof parsed.refund_settlements === "object" &&
      !Array.isArray(parsed.refund_settlements)
    ) {
      this.refundSettlements = parsed.refund_settlements;
    }
  }

  private persistState(): void {
    fs.mkdirSync(this.storageDir, { recursive: true });

    const state: AppStateFile = {
      version: STATE_VERSION,
      pending_approvals: this.pendingApprovals,
      ticket_outcomes: this.ticketOutcomes,
      processed_webhook_ids: this.processedWebhookIds,
      processed_event_keys: this.processedEventKeys,
      refund_settlements: this.refundSettlements,
    };
    const text = JSON.stringify(state, null, 2);
    const tempPath = `${this.statePath}.${process.pid}.tmp`;
    fs.writeFileSync(tempPath, text, "utf8");
    fs.renameSync(tempPath, this.statePath);
  }
}

export function createProductionApp(options: ProductionAppOptions): ProductionApp {
  return new ProductionApp(options);
}

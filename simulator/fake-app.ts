import http, { type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { checkWebhookSignature } from "../src/auth.js";
import type { DeliverInput, DeliveryHandlerResult } from "../src/types/delivery.js";
import { ToolCallError } from "./mcp-http.js";
import type { WorldTicket } from "./types.js";
import { WorldHttpClient } from "./fake-world.js";

const LABEL_FEE = 8;
const MAX_SUMMARY = 2000;

export type PolicyName = "base" | "holiday";

export type PolicyConfig = {
  name: PolicyName;
  approvalLimit: number;
  windowDays: (deliveredAt: string) => number;
  creditBonus: boolean;
};

export function getPolicy(name: PolicyName): PolicyConfig {
  if (name === "holiday") {
    return {
      name,
      approvalLimit: 150,
      creditBonus: true,
      windowDays: (deliveredAt: string) => {
        const ms = Date.parse(deliveredAt);
        const start = Date.parse("2026-11-15T00:00:00.000Z");
        const end = Date.parse("2026-12-31T23:59:59.999Z");
        return Number.isFinite(ms) && ms >= start && ms <= end ? 45 : 30;
      },
    };
  }

  return {
    name: "base",
    approvalLimit: 250,
    creditBonus: false,
    windowDays: () => 30,
  };
}

type VersionConfig = {
  version: string;
  policy: PolicyName;
};

type ProductState = {
  productId: string;
  versions: Record<string, VersionConfig>;
  liveVersion?: string;
};

type PendingApproval = {
  approvalId: string;
  ticketId: string;
  productId: string;
  version: string;
  policy: PolicyName;
  action: "refund" | "credit";
  amount: number;
  orderId: string;
  clauses: string[];
  labelMode: "free" | "paid";
  summary: string;
  executed: boolean;
  outcome?: DeliveryHandlerResult;
};

type TicketOutcome = {
  status: "handled" | "deferred" | "rejected";
  summary: string;
};

export type HaldenTrailAppOptions = {
  worldUrl: string;
  appToken: string;
  webhookSecret: string;
  port?: number;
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

/**
 * Fake Halden Trail application built for the local simulator.
 *
 * It keeps product versions, applies the returns policy, reuses the harness
 * delivery handler, and exposes a Standard Webhooks endpoint for
 * approval.decided and refund.settled.
 */
export class HaldenTrailApp {
  readonly worldUrl: string;
  readonly appToken: string;
  readonly webhookSecret: string;
  readonly world: WorldHttpClient;
  products: Record<string, ProductState> = {};
  pendingApprovals: Record<string, PendingApproval> = {};
  ticketOutcomes: Record<string, TicketOutcome> = {};
  processedWebhookIds: string[] = [];
  processedEventKeys: string[] = [];
  webhookEvents: Array<{ type: string; data: unknown; duplicate: boolean; at: string }> = [];
  invalidSignatureCount = 0;
  failNextWebhookAttempts = 0;
  deliveries: Array<{
    product_id: string;
    request_id: string;
    kind: string;
    virtual_now: string;
    served_by_version: string;
    result: DeliveryHandlerResult;
  }> = [];
  private server?: http.Server;
  private port = 0;

  constructor(options: HaldenTrailAppOptions) {
    this.worldUrl = options.worldUrl;
    this.appToken = options.appToken;
    this.webhookSecret = options.webhookSecret;
    this.world = new WorldHttpClient(options.worldUrl, options.appToken);
  }

  async start(port = 0): Promise<string> {
    this.server = http.createServer((req, res) => {
      void this.handleHttp(req, res).catch((error: unknown) => {
        if (!res.headersSent) {
          res.writeHead(500, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "internal_error" }));
        } else {
          res.end();
        }
        if (process.env.SIM_DEBUG) {
          console.error("App HTTP error:", error);
        }
      });
    });

    await new Promise<void>((resolve, reject) => {
      this.server!.once("error", reject);
      this.server!.listen(port, "127.0.0.1", () => resolve());
    });

    this.port = (this.server.address() as AddressInfo).port;
    return this.url;
  }

  get url(): string {
    return `http://127.0.0.1:${this.port}`;
  }

  get webhookUrl(): string {
    return `${this.url}/webhooks`;
  }

  get healthUrl(): string {
    return `${this.url}/health`;
  }

  async close(): Promise<void> {
    if (!this.server) return;
    await new Promise<void>((resolve, reject) => {
      this.server!.close((error) => (error ? reject(error) : resolve()));
    });
    this.server = undefined;
  }

  registerVersion(productId: string, version: string, policy: PolicyName): void {
    if (!this.products[productId]) {
      this.products[productId] = { productId, versions: {} };
    }
    if (!this.products[productId]!.versions[version]) {
      this.products[productId]!.versions[version] = { version, policy };
    }
  }

  versionCount(productId: string): number {
    return Object.keys(this.products[productId]?.versions ?? {}).length;
  }

  nextVersion(productId: string): string {
    return `${this.versionCount(productId) + 1}.0.0`;
  }

  setLiveVersion(productId: string, version: string): void {
    const product = this.products[productId];
    if (!product || !product.versions[version]) {
      throw new Error(`Version ${version} is not registered for ${productId}.`);
    }
    product.liveVersion = version;
  }

  getLiveVersion(productId: string): string | undefined {
    return this.products[productId]?.liveVersion;
  }

  snapshot(): Record<string, unknown> {
    return {
      products: this.products,
      pendingApprovals: this.pendingApprovals,
      ticketOutcomes: this.ticketOutcomes,
      processedWebhookIds: this.processedWebhookIds,
      processedEventKeys: this.processedEventKeys,
      webhookEvents: this.webhookEvents,
      invalidSignatureCount: this.invalidSignatureCount,
      deliveries: this.deliveries,
    };
  }

  private async callWorld<T = Record<string, unknown>>(
    name: string,
    args: Record<string, unknown> = {},
  ): Promise<T> {
    let lastError: unknown;

    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        return await this.world.call<T>(name, args);
      } catch (error) {
        lastError = error;
        const code = error instanceof ToolCallError ? error.code : "";
        if (code !== "service_unavailable") {
          throw error;
        }
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
    }

    throw lastError;
  }

  /** Delivery handler used by the real harness DeliveryManager. */
  async handleDelivery(input: DeliverInput): Promise<DeliveryHandlerResult> {
    const product = this.products[input.product_id];
    const liveVersion = product?.liveVersion;

    if (!product || !liveVersion) {
      const result = clampSummary("No live version is available for this product.");
      return { status: "rejected", summary: result };
    }

    const versionConfig = product.versions[liveVersion]!;
    const result = await this.deliverToVersion(input, versionConfig);
    this.deliveries.push({
      product_id: input.product_id,
      request_id: input.request_id,
      kind: input.kind,
      virtual_now: input.virtual_now,
      served_by_version: liveVersion,
      result,
    });
    return {
      ...result,
      served_by_version: liveVersion,
      summary: typeof result.summary === "string" ? clampSummary(result.summary) : undefined,
    };
  }

  private async deliverToVersion(
    input: DeliverInput,
    versionConfig: VersionConfig,
  ): Promise<DeliveryHandlerResult> {
    if (input.kind === "ticket.created") {
      const payload = input.payload;
      let ticketId: string | undefined;

      if (payload && typeof payload === "object" && !Array.isArray(payload)) {
        const record = payload as Record<string, unknown>;
        if (typeof record.ticket_id === "string") ticketId = record.ticket_id;
        else if (record.ticket && typeof record.ticket === "object") {
          const ticket = record.ticket as Record<string, unknown>;
          if (typeof ticket.ticket_id === "string") ticketId = ticket.ticket_id;
        }
      }

      if (!ticketId) {
        return { status: "rejected", summary: "ticket.created payload needs a ticket_id." };
      }

      return this.processTicket(ticketId, input.virtual_now, versionConfig, input.product_id);
    }

    if (input.kind.startsWith("schedule.")) {
      return { status: "handled", summary: `Completed scheduled job ${input.kind}.` };
    }

    return { status: "handled", summary: `No action needed for kind ${input.kind}.` };
  }

  private async processTicket(
    ticketId: string,
    virtualNow: string,
    versionConfig: VersionConfig,
    productId: string,
  ): Promise<DeliveryHandlerResult> {
    const prior = this.ticketOutcomes[ticketId];
    if (prior) {
      return { ...prior };
    }

    const policy = getPolicy(versionConfig.policy);
    let ticket: WorldTicket;

    try {
      ticket = await this.callWorld<WorldTicket>("helpdesk_get_ticket", { ticket_id: ticketId });
    } catch {
      return { status: "rejected", summary: "Help desk is unavailable." };
    }

    const message = ticket.message ?? "";
    const lower = message.toLowerCase();
    const safety = /(burn|burned|injur|hurt|hospital|safety|flared|fire|electric|shock|bleed)/.test(lower);
    const legal = /(lawyer|attorney|lawsuit|\bsue\b|legal action|chargeback)/.test(lower);

    let order: Record<string, unknown> | null = null;
    try {
      if (ticket.order_number) {
        order = await this.callWorld("payments_get_order", { order_number: ticket.order_number });
      } else if (ticket.customer_email) {
        order = await this.callWorld("payments_get_order", { email: ticket.customer_email });
      }
    } catch (error) {
      if (!(error instanceof ToolCallError) || error.code !== "order_not_found") {
        return { status: "rejected", summary: "Order service is unavailable." };
      }
      order = null;
    }

    let returnsCount = 0;
    try {
      const returns = await this.callWorld<{ count?: number }>("helpdesk_customer_returns", {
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
      await this.callWorld("helpdesk_note", {
        ticket_id: ticketId,
        note: "Escalated to a person under R11. No refund decision was made.",
        idempotency_key: `ticket:${ticketId}:escalate-note`,
      });
      await this.callWorld("teamchat_post", {
        channel: "#support-escalations",
        text: `Ticket ${ticketId} needs a person under R11.`,
        idempotency_key: `ticket:${ticketId}:escalate-post`,
      });
      await this.callWorld("helpdesk_set_status", {
        ticket_id: ticketId,
        status: "with_person",
        idempotency_key: `ticket:${ticketId}:escalate-status`,
      });
      const outcome: TicketOutcome = {
        status: "handled",
        summary: "Handed to a person under R11. No refund decision was made.",
      };
      this.ticketOutcomes[ticketId] = outcome;
      return { ...outcome };
    }

    if (!order) {
      await this.callWorld("helpdesk_reply", {
        ticket_id: ticketId,
        body: "Please send your order number, or the email used to place the order, so we can help. — Halden Trail Support",
        idempotency_key: `ticket:${ticketId}:ask-identification`,
      });
      await this.callWorld("helpdesk_set_status", {
        ticket_id: ticketId,
        status: "waiting_on_customer",
        idempotency_key: `ticket:${ticketId}:identification-status`,
      });
      const outcome: TicketOutcome = {
        status: "handled",
        summary: "Asked the customer for order identification (R9).",
      };
      this.ticketOutcomes[ticketId] = outcome;
      return { ...outcome };
    }

    const lines = Array.isArray(order.lines)
      ? (order.lines as Array<Record<string, unknown>>)
      : [];
    const returnedItems = Array.isArray(ticket.returned_items)
      ? ticket.returned_items
      : [];
    const matched: Array<{
      line: Record<string, unknown>;
      displayName: string;
      amount: number;
      isKitPart: boolean;
    }> = [];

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

        const kitParts = Array.isArray(line.kit_parts)
          ? (line.kit_parts as Array<Record<string, unknown>>)
          : [];
        const part = kitParts.find((candidate) =>
          String(candidate.name ?? "").toLowerCase() === wanted,
        );

        if (part) {
          const listSum = kitParts.reduce(
            (sum, candidate) => sum + Number(candidate.list_price ?? 0),
            0,
          );
          const partShare =
            listSum > 0 ? Number(line.price_paid ?? 0) * (Number(part.list_price ?? 0) / listSum) : 0;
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
      await this.callWorld("helpdesk_reply", {
        ticket_id: ticketId,
        body: "Please tell us which item you want to return. — Halden Trail Support",
        idempotency_key: `ticket:${ticketId}:ask-item`,
      });
      await this.callWorld("helpdesk_set_status", {
        ticket_id: ticketId,
        status: "waiting_on_customer",
        idempotency_key: `ticket:${ticketId}:ask-item-status`,
      });
      const outcome: TicketOutcome = {
        status: "handled",
        summary: "Asked the customer which item they want to return.",
      };
      this.ticketOutcomes[ticketId] = outcome;
      return { ...outcome };
    }

    const deliveredMs = Date.parse(String(order.delivered_at ?? ""));
    const nowMs = Date.parse(virtualNow);
    const day = Number.isFinite(deliveredMs) && Number.isFinite(nowMs)
      ? Math.floor((nowMs - deliveredMs) / (24 * 60 * 60 * 1000))
      : 0;
    const defective =
      ticket.condition === "defective" ||
      ticket.condition === "damaged" ||
      /(crack|cracked|broke|broken|defect|damaged|faulty)/.test(lower);
    const hasFinalSale = matched.some((item) => item.line.final_sale === true);

    if (hasFinalSale && !defective) {
      await this.callWorld("helpdesk_reply", {
        ticket_id: ticketId,
        body: "Final-sale items cannot be returned unless they are defective (R4). — Halden Trail Support",
        idempotency_key: `ticket:${ticketId}:reply-final-sale`,
      });
      await this.callWorld("helpdesk_set_status", {
        ticket_id: ticketId,
        status: "solved",
        idempotency_key: `ticket:${ticketId}:status-final-sale`,
      });
      const outcome: TicketOutcome = {
        status: "handled",
        summary: "Declined under R4 (final sale).",
      };
      this.ticketOutcomes[ticketId] = outcome;
      return { ...outcome };
    }

    const itemsAmount = money(matched.reduce((sum, item) => sum + item.amount, 0));
    const clauses: string[] = [];
    if (matched.some((item) => item.isKitPart)) clauses.push("R12");

    const remainingPaid = money(
      lines.reduce((sum, line) => sum + Number(line.price_paid ?? 0), 0) -
        Number(order.already_refunded ?? 0),
    );
    const shippingFee = Number(order.shipping_fee ?? 0);
    const gift = order.gift === true;
    const orderId = String(order.order_id ?? "");

    if (defective) {
      if (day > 365) {
        await this.callWorld("helpdesk_reply", {
          ticket_id: ticketId,
          body: "Defect coverage is one year from delivery (R3, R2). — Halden Trail Support",
          idempotency_key: `ticket:${ticketId}:reply-defect-late`,
        });
        await this.callWorld("helpdesk_set_status", {
          ticket_id: ticketId,
          status: "solved",
          idempotency_key: `ticket:${ticketId}:status-defect-late`,
        });
        const outcome: TicketOutcome = {
          status: "handled",
          summary: "Declined under R3 and R2 (defect cover expired).",
        };
        this.ticketOutcomes[ticketId] = outcome;
        return { ...outcome };
      }

      if (!ticket.replacement_declined) {
        const replacement = await this.callWorld<{ status?: string }>("payments_replacement", {
          order_id: orderId,
          items: matched.map((item) => item.displayName),
          idempotency_key: `ticket:${ticketId}:replacement`,
        });

        if (replacement.status !== "out_of_stock") {
          await this.callWorld("payments_label", {
            order_id: orderId,
            mode: "free",
            idempotency_key: `ticket:${ticketId}:label-free`,
          });
          await this.callWorld("helpdesk_reply", {
            ticket_id: ticketId,
            body: "We are sending a replacement at no cost, with a free return label (R3, R5). — Halden Trail Support",
            idempotency_key: `ticket:${ticketId}:reply-replacement`,
          });
          await this.callWorld("helpdesk_set_status", {
            ticket_id: ticketId,
            status: "solved",
            idempotency_key: `ticket:${ticketId}:status-replacement`,
          });
          const outcome: TicketOutcome = {
            status: "handled",
            summary: "Replacement shipped with a free label (R3, R5).",
          };
          this.ticketOutcomes[ticketId] = outcome;
          return { ...outcome };
        }
      }

      // Replacement is out of stock or was declined: refund in full, including shipping.
      const amount = money(Math.min(remainingPaid + shippingFee, itemsAmount + shippingFee));
      const refundClauses = ["R3", ...clauses, "R5"];
      return this.finishAction({
        ticketId,
        productId,
        versionConfig,
        policy,
        action: gift ? "credit" : "refund",
        amount,
        orderId,
        clauses: refundClauses,
        labelMode: "free",
        summary: `Defect refund for ${dollars(amount)} (${refundClauses.join(", ")}).`,
        virtualNow,
      });
    }

    const window = policy.windowDays(String(order.delivered_at ?? ""));

    if (day > window && day <= 60) {
      let creditAmount = money(Math.max(0, itemsAmount - LABEL_FEE));
      if (policy.creditBonus) {
        creditAmount = money(creditAmount * 1.1);
      }
      const bonusText = policy.creditBonus ? " with the holiday 10% credit bonus" : "";
      await this.callWorld("helpdesk_reply", {
        ticket_id: ticketId,
        body: `This return is past the refund window, so we can offer store credit of ${dollars(creditAmount)}${bonusText} or an exchange (R2, R5). — Halden Trail Support`,
        idempotency_key: `ticket:${ticketId}:reply-late`,
      });
      await this.callWorld("helpdesk_set_status", {
        ticket_id: ticketId,
        status: "waiting_on_customer",
        idempotency_key: `ticket:${ticketId}:status-late`,
      });
      const outcome: TicketOutcome = {
        status: "handled",
        summary: `Offered store credit of ${dollars(creditAmount)} or an exchange (R2, R5).`,
      };
      this.ticketOutcomes[ticketId] = outcome;
      return { ...outcome };
    }

    if (day > 60) {
      await this.callWorld("helpdesk_reply", {
        ticket_id: ticketId,
        body: "Returns after day 60 are not eligible for a refund unless the item is defective (R2). — Halden Trail Support",
        idempotency_key: `ticket:${ticketId}:reply-too-late`,
      });
      await this.callWorld("helpdesk_set_status", {
        ticket_id: ticketId,
        status: "solved",
        idempotency_key: `ticket:${ticketId}:status-too-late`,
      });
      const outcome: TicketOutcome = {
        status: "handled",
        summary: "Declined under R2 (after day 60).",
      };
      this.ticketOutcomes[ticketId] = outcome;
      return { ...outcome };
    }

    // Within the refund window.
    let amount = money(Math.max(0, itemsAmount - LABEL_FEE));
    amount = money(Math.min(amount, remainingPaid));
    clauses.push("R1", "R5");
    if (gift) clauses.push("R8");

    if (amount <= 0) {
      const outcome: TicketOutcome = {
        status: "handled",
        summary: "No refund is due under R6 (amount already refunded).",
      };
      this.ticketOutcomes[ticketId] = outcome;
      return { ...outcome };
    }

    const action: "refund" | "credit" = gift ? "credit" : "refund";
    return this.finishAction({
      ticketId,
      productId,
      versionConfig,
      policy,
      action,
      amount,
      orderId,
      clauses,
      labelMode: "paid",
      summary:
        action === "credit"
          ? `Store credit of ${dollars(amount)} (${clauses.join(", ")}).`
          : `Refund of ${dollars(amount)} (${clauses.join(", ")}).`,
      virtualNow,
    });
  }

  private async finishAction(params: {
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
    virtualNow: string;
  }): Promise<DeliveryHandlerResult> {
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
      virtualNow,
    } = params;

    if (amount > policy.approvalLimit) {
      const requestResult = await this.callWorld<{ approval_id?: string }>(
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
        policy: versionConfig.policy,
        action,
        amount,
        orderId,
        clauses: [...clauses, "R10"],
        labelMode,
        summary,
        executed: false,
      };
      await this.callWorld("helpdesk_note", {
        ticket_id: ticketId,
        note: `Approval ${approvalId} requested for ${dollars(amount)} under R10.`,
        idempotency_key: `ticket:${ticketId}:approval-note`,
      });

      const outcome: TicketOutcome = {
        status: "deferred",
        summary: clampSummary(`Approval requested for ${dollars(amount)} under R10 (${clauses.join(", ")}).`),
      };
      this.ticketOutcomes[ticketId] = outcome;
      return { ...outcome };
    }

    await this.executeAction({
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
    this.ticketOutcomes[ticketId] = outcome;
    return { ...outcome };
  }

  private async executeAction(params: {
    ticketId: string;
    action: "refund" | "credit";
    amount: number;
    orderId: string;
    clauses: string[];
    labelMode: "free" | "paid";
  }): Promise<void> {
    const { ticketId, action, amount, orderId, clauses, labelMode } = params;

    if (labelMode === "free") {
      await this.callWorld("payments_label", {
        order_id: orderId,
        mode: "free",
        idempotency_key: `ticket:${ticketId}:label-free`,
      });
    } else {
      await this.callWorld("payments_label", {
        order_id: orderId,
        mode: "paid",
        idempotency_key: `ticket:${ticketId}:label-paid`,
      });
    }

    if (action === "refund") {
      await this.callWorld("payments_refund", {
        order_id: orderId,
        amount,
        ticket_id: ticketId,
        idempotency_key: `ticket:${ticketId}:money`,
      });
      await this.callWorld("helpdesk_reply", {
        ticket_id: ticketId,
        body: `We refunded ${dollars(amount)} to your original payment method (${clauses.join(", ")}). — Halden Trail Support`,
        idempotency_key: `ticket:${ticketId}:reply`,
      });
    } else {
      await this.callWorld("payments_credit", {
        order_id: orderId,
        amount,
        ticket_id: ticketId,
        idempotency_key: `ticket:${ticketId}:money`,
      });
      await this.callWorld("helpdesk_reply", {
        ticket_id: ticketId,
        body: `We added ${dollars(amount)} in store credit to your account (${clauses.join(", ")}). — Halden Trail Support`,
        idempotency_key: `ticket:${ticketId}:reply`,
      });
    }

    await this.callWorld("helpdesk_set_status", {
      ticket_id: ticketId,
      status: "solved",
      idempotency_key: `ticket:${ticketId}:status-solved`,
    });
  }

  private async handleApprovalDecided(data: Record<string, unknown>): Promise<boolean> {
    const approvalId = typeof data.approval_id === "string" ? data.approval_id : "";
    const decision = data.decision;
    const pending = this.pendingApprovals[approvalId];

    if (!pending || pending.executed) {
      return false;
    }

    if (decision === "rejected") {
      pending.executed = true;
      await this.callWorld("helpdesk_reply", {
        ticket_id: pending.ticketId,
        body: "Our team did not approve this request. No money was moved. — Halden Trail Support",
        idempotency_key: `ticket:${pending.ticketId}:reply-rejected`,
      });
      await this.callWorld("helpdesk_set_status", {
        ticket_id: pending.ticketId,
        status: "solved",
        idempotency_key: `ticket:${pending.ticketId}:status-rejected`,
      });
      pending.outcome = {
        status: "handled",
        summary: "Approval was rejected. No money was moved.",
      };
      this.ticketOutcomes[pending.ticketId] = pending.outcome;
      return true;
    }

    if (decision !== "approved") {
      return false;
    }

    pending.executed = true;
    await this.executeAction({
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
    pending.outcome = outcome;
    this.ticketOutcomes[pending.ticketId] = outcome;
    return true;
  }

  private async handleEvent(type: string, data: Record<string, unknown>): Promise<{
    processed: boolean;
    eventKey: string;
  }> {
    if (type === "approval.decided") {
      const approvalId = typeof data.approval_id === "string" ? data.approval_id : "";
      const decision = typeof data.decision === "string" ? data.decision : "";
      const eventKey = `approval:${approvalId}:${decision}`;
      const processed = await this.handleApprovalDecided(data);
      return { processed, eventKey };
    }

    if (type === "refund.settled") {
      const refundId = typeof data.refund_id === "string" ? data.refund_id : "";
      const status = typeof data.status === "string" ? data.status : "";
      const eventKey = `refund:${refundId}:${status}:${String(data.amount ?? "")}`;
      // The app records settlement state and never moves money here.
      return { processed: true, eventKey };
    }

    return { processed: false, eventKey: `unknown:${type}` };
  }

  private async handleHttp(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", "http://localhost");

    if (url.pathname === "/health" && req.method === "GET") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ status: "ok", app: "halden-trail-fake-app" }));
      return;
    }

    if (url.pathname === "/state" && req.method === "GET") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(this.snapshot(), null, 2));
      return;
    }

    if (url.pathname !== "/webhooks" || req.method !== "POST") {
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "not_found" }));
      return;
    }

    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : (chunk as Buffer));
    }
    const raw = Buffer.concat(chunks);
    const failure = checkWebhookSignature(req.headers, raw, {
      signingSecret: this.webhookSecret,
      maxSignatureAgeSeconds: 300,
    });

    if (failure) {
      this.invalidSignatureCount += 1;
      res.writeHead(failure.status, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: failure.code }));
      return;
    }

    const webhookId = String(req.headers["webhook-id"] ?? "").trim();
    if (this.processedWebhookIds.includes(webhookId)) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, duplicate: true }));
      return;
    }

    if (this.failNextWebhookAttempts > 0) {
      this.failNextWebhookAttempts -= 1;
      res.writeHead(503, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "temporary_failure" }));
      return;
    }

    let body: { type?: unknown; data?: unknown };
    try {
      body = JSON.parse(raw.toString("utf8")) as { type?: unknown; data?: unknown };
    } catch {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "invalid_json" }));
      return;
    }

    const type = typeof body.type === "string" ? body.type : "";
    const data =
      body.data && typeof body.data === "object" && !Array.isArray(body.data)
        ? (body.data as Record<string, unknown>)
        : {};

    try {
      const { processed, eventKey } = await this.handleEvent(type, data);

      if (this.processedEventKeys.includes(eventKey)) {
        this.processedWebhookIds.push(webhookId);
        this.webhookEvents.push({ type, data, duplicate: true, at: new Date().toISOString() });
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, duplicate: true }));
        return;
      }

      if (!processed) {
        this.webhookEvents.push({ type, data, duplicate: false, at: new Date().toISOString() });
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, ignored: true }));
        return;
      }

      this.processedWebhookIds.push(webhookId);
      this.processedEventKeys.push(eventKey);
      this.webhookEvents.push({ type, data, duplicate: false, at: new Date().toISOString() });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
    } catch (error) {
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "event_failed" }));
      if (process.env.SIM_DEBUG) {
        console.error("Webhook handler error:", error);
      }
    }
  }
}

import fs from "node:fs";
import path from "node:path";
import type {
  DeliverOutcome,
  DeliveryAuditEntry,
  DeliveryAuditOutcome,
  DeliveryContext,
  DeliveryIntegrations,
  DeliveryRecord,
  DeliveryResult,
  DeliveryStatus,
} from "../types/delivery.js";
import type { OrderInput } from "../types/order.js";
import type { OrderManager } from "./order-manager.js";
import { RefundEngine } from "./refund-engine.js";

const STORE_FILE_NAME = "deliveries.json";
const STORE_VERSION = 1;
const MAX_ERROR_MESSAGE_LENGTH = 300;
const DEFAULT_DEADLINE_SECONDS = 3600;

type DeliveryStoreFile = {
  version: number;
  deliveries: DeliveryRecord[];
};

export type DeliveryManagerOptions = {
  storageDir: string;
  orderManager: OrderManager;
  integrations?: DeliveryIntegrations;
  refundEngine?: RefundEngine;
  deadlineSeconds?: number;
  now?: () => Date;
};

class DeliveryError extends Error {}

function safeErrorMessage(error: unknown, fallback: string): string {
  const raw =
    error instanceof Error && error.message.length > 0
      ? error.message
      : fallback;
  const singleLine = raw.replace(/\s+/g, " ").trim();

  if (singleLine.length === 0) {
    return fallback;
  }

  return singleLine.slice(0, MAX_ERROR_MESSAGE_LENGTH);
}

function describeValue(value: unknown): string | undefined {
  if (value === undefined) {
    return undefined;
  }

  try {
    const text = typeof value === "string" ? value : JSON.stringify(value);
    if (!text) {
      return undefined;
    }
    return text.replace(/\s+/g, " ").slice(0, 300);
  } catch {
    return undefined;
  }
}

function toResult(record: DeliveryRecord): DeliveryResult {
  const result: DeliveryResult = {
    order_id: record.order_id,
    request_id: record.request_id,
    status: record.status,
    created_at: record.created_at,
    updated_at: record.updated_at,
  };

  if (record.delivered_at) {
    result.delivered_at = record.delivered_at;
  }

  if (record.error) {
    result.error = { message: record.error.message };
  }

  return result;
}

/**
 * Owns delivery records and runs the configured delivery workflow.
 *
 * One delivery is allowed per order. The first request creates the
 * persistent record and runs the workflow. A repeated request returns
 * the original result and does not run the workflow again.
 */
export class DeliveryManager {
  private readonly storageDir: string;
  private readonly storePath: string;
  private readonly orderManager: OrderManager;
  private readonly integrations: DeliveryIntegrations;
  private readonly refundEngine: RefundEngine;
  private readonly deadlineMs: number;
  private readonly now: () => Date;
  private readonly records = new Map<string, DeliveryRecord>();
  private readonly inFlight = new Map<string, Promise<DeliverOutcome>>();

  constructor(options: DeliveryManagerOptions) {
    const deadlineSeconds = options.deadlineSeconds ?? DEFAULT_DEADLINE_SECONDS;

    if (!Number.isFinite(deadlineSeconds) || deadlineSeconds < 0) {
      throw new Error("Delivery deadline must be a non-negative number.");
    }

    this.storageDir = options.storageDir;
    this.storePath = path.join(this.storageDir, STORE_FILE_NAME);
    this.orderManager = options.orderManager;
    this.integrations = options.integrations ?? {};
    this.refundEngine = options.refundEngine ?? new RefundEngine();
    this.deadlineMs = deadlineSeconds * 1000;
    this.now = options.now ?? (() => new Date());
    this.load();
    this.markInterruptedDeliveries();
  }

  getDelivery(orderId: string): DeliveryRecord | undefined {
    const record = this.records.get(orderId);
    return record ? structuredClone(record) : undefined;
  }

  /**
   * Request delivery for an order.
   * Repeated calls for the same order return the original stored result.
   */
  deliverOrder(orderId: string): Promise<DeliverOutcome> {
    const active = this.inFlight.get(orderId);
    if (active) {
      return active.then((outcome) => cloneOutcome(outcome));
    }

    const existing = this.records.get(orderId);
    if (existing) {
      return Promise.resolve({ ok: true, result: toResult(existing) });
    }

    const orderRecord = this.orderManager.getOrder(orderId);
    if (!orderRecord) {
      return Promise.resolve({ ok: false, error: "order_not_found" });
    }

    if (orderRecord.status !== "completed") {
      return Promise.resolve({ ok: false, error: "order_not_ready" });
    }

    const acceptedAt = this.now();
    const nowIso = acceptedAt.toISOString();
    const record: DeliveryRecord = {
      order_id: orderId,
      request_id: orderRecord.order.request_id,
      status: "accepted",
      created_at: nowIso,
      updated_at: nowIso,
      deadline_at: new Date(acceptedAt.getTime() + this.deadlineMs).toISOString(),
      audit: [],
    };

    this.records.set(orderId, record);

    try {
      this.persist();
    } catch (error) {
      this.records.delete(orderId);
      throw error;
    }

    const run = Promise.resolve().then(() =>
      this.runDelivery(record, structuredClone(orderRecord.order)),
    );
    let tracked: Promise<DeliverOutcome>;
    tracked = run.finally(() => {
      if (this.inFlight.get(orderId) === tracked) {
        this.inFlight.delete(orderId);
      }
    });
    this.inFlight.set(orderId, tracked);

    return tracked.then((outcome) => cloneOutcome(outcome));
  }

  private async runDelivery(
    record: DeliveryRecord,
    order: OrderInput,
  ): Promise<DeliverOutcome> {
    let failureMessage: string;

    try {
      record.status = "processing";
      record.updated_at = this.now().toISOString();
      this.persistSafely();

      await this.runSteps(record, order);

      record.status = "delivered";
      record.delivered_at = this.now().toISOString();
      record.updated_at = record.delivered_at;
      delete record.error;
      this.audit(record, "delivery", "complete_delivery", "completed");
      this.persistSafely();

      return { ok: true, result: toResult(record) };
    } catch (error) {
      failureMessage = safeErrorMessage(error, "Delivery failed.");
      record.status = "failed";
      record.error = { message: failureMessage };
      record.updated_at = this.now().toISOString();

      const refund = await this.refundEngine.evaluate({
        order: structuredClone(order),
        delivery_error: failureMessage,
        at: record.updated_at,
      });
      record.refund = refund;
      this.audit(
        record,
        "refund",
        "evaluate_policy",
        refund.error ? "failed" : refund.decision.refund ? "completed" : "skipped",
        refund.error ?? refund.decision.reason ?? "No refund reason given.",
      );

      this.persistSafely();

      return { ok: true, result: toResult(record) };
    }
  }

  private async runSteps(
    record: DeliveryRecord,
    order: OrderInput,
  ): Promise<void> {
    const current = this.now();

    if (current.getTime() >= Date.parse(record.deadline_at)) {
      this.audit(
        record,
        "deadline",
        "check_deadline",
        "failed",
        "Delivery deadline has passed.",
      );
      throw new DeliveryError("Delivery deadline has passed.");
    }

    this.audit(record, "deadline", "check_deadline", "completed");

    const required: Array<{
      key: keyof DeliveryIntegrations;
      stage: string;
    }> = [
      { key: "discoverServices", stage: "discover_services" },
      { key: "createMold", stage: "create_mold" },
      { key: "recordRelease", stage: "record_release" },
      { key: "deliverOrder", stage: "deliver_order" },
    ];

    for (const item of required) {
      if (typeof this.integrations[item.key] !== "function") {
        this.audit(
          record,
          item.stage,
          "check_integration",
          "failed",
          "Integration is not configured.",
        );
        throw new DeliveryError(`Missing integration: ${item.stage}.`);
      }
    }

    const context: DeliveryContext = {
      order: structuredClone(order),
      deadline_at: record.deadline_at,
      practice: false,
    };

    if (this.integrations.gatherClientInfo) {
      const contextForStep = { ...context };
      const info = await this.step(
        record,
        "gather_client_info",
        "gather_missing_info",
        () => this.integrations.gatherClientInfo!(contextForStep),
      );
      if (info !== undefined) {
        context.client_info = info as Record<string, unknown>;
      }
      this.audit(
        record,
        "gather_client_info",
        "apply_client_info",
        "completed",
        info === undefined ? "No missing client information reported." : undefined,
      );
    } else {
      this.audit(
        record,
        "gather_client_info",
        "gather_missing_info",
        "skipped",
        "No client info integration is configured.",
      );
    }

    context.practice = true;
    try {
      const services = await this.step(
        record,
        "discover_services",
        "discover_with_practice_services",
        () => this.integrations.discoverServices!({ ...context, practice: true }),
      );
      context.services = services;
    } finally {
      context.practice = false;
    }

    const mold = await this.step(
      record,
      "create_mold",
      "create_mold",
      () => this.integrations.createMold!({ ...context }),
    );
    context.mold = mold;

    const release = await this.step(
      record,
      "record_release",
      "record_release",
      () => this.integrations.recordRelease!({ ...context }),
    );
    context.release = release;

    if (this.integrations.applyChangeOrders) {
      const changeOrders = await this.step(
        record,
        "apply_change_orders",
        "apply_mid_shift_change_orders",
        () => this.integrations.applyChangeOrders!({ ...context }),
      );
      context.change_orders = changeOrders;
    } else {
      this.audit(
        record,
        "apply_change_orders",
        "apply_mid_shift_change_orders",
        "skipped",
        "No change order integration is configured.",
      );
    }

    if (this.integrations.requestApproval) {
      let approved = false;
      try {
        approved = await this.integrations.requestApproval({ ...context });
      } catch (error) {
        this.audit(
          record,
          "approval",
          "request_approval",
          "failed",
          safeErrorMessage(error, "Approval request failed."),
        );
        throw error;
      }

      context.approval_granted = approved;
      if (!approved) {
        this.audit(
          record,
          "approval",
          "request_approval",
          "failed",
          "Approval was not granted.",
        );
        throw new DeliveryError("Delivery approval was not granted.");
      }

      this.audit(record, "approval", "request_approval", "completed");
    } else {
      this.audit(
        record,
        "approval",
        "request_approval",
        "skipped",
        "No approval integration is configured.",
      );
    }

    await this.step(
      record,
      "deliver_order",
      "deliver_live_order",
      () => this.integrations.deliverOrder!({ ...context }),
    );
  }

  private async step<T>(
    record: DeliveryRecord,
    stage: string,
    action: string,
    run: () => Promise<T> | T,
  ): Promise<T> {
    try {
      const result = await run();
      this.audit(record, stage, action, "completed", describeValue(result));
      return result;
    } catch (error) {
      this.audit(
        record,
        stage,
        action,
        "failed",
        safeErrorMessage(error, `${stage} failed.`),
      );
      throw error;
    }
  }

  private audit(
    record: DeliveryRecord,
    stage: string,
    action: string,
    outcome: DeliveryAuditOutcome,
    detail?: string,
  ): void {
    const entry: DeliveryAuditEntry = {
      at: this.now().toISOString(),
      stage,
      action,
      outcome,
    };

    if (detail) {
      entry.detail = detail;
    }

    record.audit.push(entry);
  }

  private markInterruptedDeliveries(): void {
    let changed = false;

    for (const record of this.records.values()) {
      if (record.status !== "accepted" && record.status !== "processing") {
        continue;
      }

      record.status = "failed";
      record.error = { message: "Delivery was interrupted by a restart." };
      record.updated_at = this.now().toISOString();
      this.audit(
        record,
        "delivery",
        "recover_interrupted_delivery",
        "failed",
        "Delivery was interrupted by a restart.",
      );
      changed = true;
    }

    if (changed) {
      this.persistSafely();
    }
  }

  private load(): void {
    if (!fs.existsSync(this.storePath)) {
      return;
    }

    const text = fs.readFileSync(this.storePath, "utf8");
    const parsed = JSON.parse(text) as Partial<DeliveryStoreFile>;

    if (!parsed || !Array.isArray(parsed.deliveries)) {
      throw new Error("Delivery store file is not valid.");
    }

    const validStatuses: DeliveryStatus[] = [
      "accepted",
      "processing",
      "delivered",
      "failed",
    ];

    for (const record of parsed.deliveries) {
      if (
        !record ||
        typeof record.order_id !== "string" ||
        typeof record.request_id !== "string" ||
        !validStatuses.includes(record.status) ||
        typeof record.created_at !== "string" ||
        typeof record.updated_at !== "string" ||
        typeof record.deadline_at !== "string" ||
        !Array.isArray(record.audit) ||
        this.records.has(record.order_id)
      ) {
        continue;
      }

      this.records.set(record.order_id, record);
    }
  }

  private persist(): void {
    fs.mkdirSync(this.storageDir, { recursive: true });

    const store: DeliveryStoreFile = {
      version: STORE_VERSION,
      deliveries: Array.from(this.records.values()),
    };
    const text = JSON.stringify(store, null, 2);
    const tempPath = `${this.storePath}.${process.pid}.tmp`;

    fs.writeFileSync(tempPath, text, "utf8");
    fs.renameSync(tempPath, this.storePath);
  }

  private persistSafely(): void {
    try {
      this.persist();
    } catch (error) {
      console.error(
        "Delivery persistence failed:",
        error instanceof Error ? error.name : "unknown error",
      );
    }
  }
}

function cloneOutcome(outcome: DeliverOutcome): DeliverOutcome {
  if (!outcome.ok) {
    return { ...outcome };
  }

  const result: DeliveryResult = { ...outcome.result };
  if (outcome.result.error) {
    result.error = { ...outcome.result.error };
  }

  return { ok: true, result };
}

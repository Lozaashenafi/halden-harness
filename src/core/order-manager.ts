import fs from "node:fs";
import path from "node:path";
import type {
  OrderInput,
  OrderProcessor,
  OrderProcessorContext,
  OrderRecord,
  OrderState,
  OrderStatusResult,
  OrderStatusUpdate,
  SubmitOrderResult,
} from "../types/order.js";

const STORE_FILE_NAME = "orders.json";
const STORE_VERSION = 2;
const MAX_ERROR_MESSAGE_LENGTH = 300;

type OrderStoreFile = {
  version: number;
  orders: OrderRecord[];
};

export type OrderManagerOptions = {
  storageDir: string;
  processor?: OrderProcessor;
  resumePending?: boolean;
  runId?: string;
};

const VALID_STATES: readonly OrderState[] = [
  "queued",
  "discovering",
  "building",
  "testing",
  "deploying",
  "live",
  "failed",
];

/**
 * Turn an unknown error into a short, single-line message.
 * Do not keep stack traces or multi-line internal details.
 */
function safeErrorMessage(error: unknown): string {
  const raw =
    error instanceof Error && error.message.length > 0 ? error.message : "Order processing failed.";
  const singleLine = raw.replace(/\s+/g, " ").trim();

  if (singleLine.length === 0) {
    return "Order processing failed.";
  }

  return singleLine.slice(0, MAX_ERROR_MESSAGE_LENGTH);
}

function isValidOrderRecord(value: unknown): value is OrderRecord {
  if (!value || typeof value !== "object") {
    return false;
  }

  const record = value as Partial<OrderRecord>;

  if (!record.order || typeof record.order !== "object") {
    return false;
  }

  const order = record.order as Partial<OrderInput>;

  if (
    typeof order.order_id !== "string" ||
    order.order_id.length === 0 ||
    typeof order.run_id !== "string" ||
    order.run_id.length === 0 ||
    (order.kind !== "new_product" && order.kind !== "change") ||
    typeof order.client_name !== "string" ||
    typeof order.request_text !== "string" ||
    !order.world ||
    typeof order.world !== "object" ||
    ![
      order.world.mcp_url,
      order.world.factory_token,
      order.world.app_token,
      order.world.expires_at,
    ].every((v) => typeof v === "string" && v.length > 0) ||
    record.product_id !== (order.product_id ?? order.order_id) ||
    typeof order.virtual_now !== "string"
  ) {
    return false;
  }

  if (order.kind === "change" && typeof order.product_id !== "string") {
    return false;
  }

  if (
    typeof record.product_id !== "string" ||
    record.product_id.length === 0 ||
    typeof record.state !== "string" ||
    !VALID_STATES.includes(record.state as OrderState) ||
    typeof record.created_at !== "string" ||
    typeof record.updated_at !== "string" ||
    !record.acknowledgment ||
    typeof record.acknowledgment.accepted !== "boolean"
  ) {
    return false;
  }

  return true;
}

export class OrderManager {
  private readonly storageDir: string;
  private readonly storePath: string;
  private readonly processor: OrderProcessor;
  private readonly ordersByOrderId = new Map<string, OrderRecord>();
  private readonly processingIds = new Set<string>();
  private readonly scheduledIds = new Set<string>();
  private readonly productTails = new Map<string, Promise<void>>();
  private pendingTasks = 0;
  private idleResolvers: Array<() => void> = [];

  constructor(options: OrderManagerOptions) {
    this.storageDir = options.storageDir;
    this.storePath = path.join(this.storageDir, STORE_FILE_NAME);
    this.processor = options.processor ?? (async () => {});
    this.load();
    for (const r of this.ordersByOrderId.values()) {
      if (options.runId && r.order.run_id !== options.runId) throw new Error("Order run mismatch");
    }

    if (options.resumePending ?? true) {
      for (const record of this.ordersByOrderId.values()) {
        if (record.state !== "live" && record.state !== "failed") {
          this.schedule(record.order.order_id);
        }
      }
    }
  }

  /**
   * Accept an order, persist it, and start background processing.
   * The same order_id twice is one order and returns the first acknowledgment.
   */
  submitOrder(input: OrderInput): SubmitOrderResult {
    const existing = this.ordersByOrderId.get(input.order_id);

    // Manager lifetime is scoped to a single run.
    if (existing) {
      return { ...existing.acknowledgment };
    }

    const productId =
      input.kind === "change" ? input.product_id : (input.product_id ?? input.order_id);
    const now = new Date().toISOString();
    const order = structuredClone(input);
    const acknowledgment: SubmitOrderResult = {
      accepted: true,
      product_id: productId,
    };
    const record: OrderRecord = {
      order,
      product_id: productId,
      state: "queued",
      acknowledgment,
      created_at: now,
      updated_at: now,
    };

    this.ordersByOrderId.set(order.order_id, record);

    try {
      this.persist();
    } catch (error) {
      this.ordersByOrderId.delete(order.order_id);
      throw error;
    }

    this.schedule(order.order_id);

    return { ...acknowledgment };
  }

  originalOrder(product: string) {
    return structuredClone(
      [...this.ordersByOrderId.values()].find(
        (r) => r.product_id === product && r.order.kind === "new_product",
      )?.order,
    );
  }

  /** Return the persisted root order for this run-scoped manager, if present. */
  rootOrderRecord(): OrderRecord | undefined {
    const record = [...this.ordersByOrderId.values()].find((candidate) => candidate.order.kind === "new_product");
    return record ? structuredClone(record) : undefined;
  }

  canChange(product: string, acceptedMold = false, client?: string, excludingOrderId?: string) {
    const ordered = [...this.ordersByOrderId.values()];
    const currentIndex = excludingOrderId === undefined
      ? ordered.length
      : ordered.findIndex((r) => r.order.order_id === excludingOrderId);
    if (currentIndex < 0) return false;
    // Only earlier orders gate this change. Later queued changes are serialized
    // behind it and must not make both jobs wait for each other.
    const records = ordered.slice(0, currentIndex).filter((r) => r.product_id === product);
    return (
      (!client || records.every((r) => r.order.client_name === client)) &&
      (acceptedMold || records.some((r) => r.state === "live")) &&
      records.every(
        (r) => r.state === "live" || (r.state === "failed" && !/reconcil/i.test(r.note ?? "")),
      )
    );
  }

  canServe(product: string) {
    return [...this.ordersByOrderId.values()].some(
      (r) => r.product_id === product && (r.state === "live" || r.state === "deploying"),
    );
  }

  getOrder(orderId: string): OrderRecord | undefined {
    const record = this.ordersByOrderId.get(orderId);
    return record ? structuredClone(record) : undefined;
  }

  /**
   * Find the world context that belongs to a live product.
   * A product can have a new-product order and later change orders, so prefer
   * the newest live record and otherwise use the newest matching record.
   */
  getWorldForProduct(productId: string): OrderInput["world"] | undefined {
    const matches = Array.from(this.ordersByOrderId.values())
      .filter((record) => record.product_id === productId)
      .sort((a, b) => b.updated_at.localeCompare(a.updated_at));

    const chosen = matches.find((record) => record.state === "live") ?? matches[0];
    return chosen ? structuredClone(chosen.order.world) : undefined;
  }

  /**
   * Read the current order status from the persisted store.
   * The store is the source of truth, so this reflects the latest
   * saved state even when it was written by another manager.
   */
  getOrderStatus(orderId: string): OrderStatusResult | undefined {
    const record = this.readPersistedOrder(orderId);

    if (!record) {
      return undefined;
    }

    const result: OrderStatusResult = { state: record.state };

    if (record.stage !== undefined) {
      result.stage = record.stage;
    }

    if (record.note !== undefined) {
      result.note = record.note;
    }

    if (record.release !== undefined) {
      result.release = record.release;
    }

    return result;
  }

  /** Wait for all scheduled background work to finish. */
  waitForIdle(): Promise<void> {
    if (this.pendingTasks === 0) {
      return Promise.resolve();
    }

    return new Promise<void>((resolve) => {
      this.idleResolvers.push(resolve);
    });
  }

  private schedule(orderId: string): void {
    if (this.processingIds.has(orderId) || this.scheduledIds.has(orderId)) return;
    const record = this.ordersByOrderId.get(orderId);
    if (!record) return;
    this.scheduledIds.add(orderId);

    this.pendingTasks += 1;
    const productId = record.product_id;
    const prior = this.productTails.get(productId) ?? Promise.resolve();
    const nextTurn = () => new Promise<void>((resolve) => setImmediate(resolve));
    const task = (this.productTails.has(productId)
      ? prior.catch(() => {}).then(nextTurn)
      : nextTurn())
      .then(() => this.processOrder(orderId));
    this.productTails.set(productId, task);
    void task.finally(() => {
      this.scheduledIds.delete(orderId);
      if (this.productTails.get(productId) === task) this.productTails.delete(productId);
      this.pendingTasks -= 1;
      if (this.pendingTasks === 0) {
        const resolvers = this.idleResolvers;
        this.idleResolvers = [];
        for (const resolve of resolvers) resolve();
      }
    });
  }

  private applyStatusUpdate(orderId: string, record: OrderRecord, update: OrderStatusUpdate): void {
    if (this.ordersByOrderId.get(orderId) !== record || !this.processingIds.has(orderId)) {
      return;
    }

    if (update.state !== undefined) {
      record.state = update.state;
    }

    if (update.stage !== undefined) {
      record.stage = update.stage;
    }

    if (update.note !== undefined) {
      record.note = update.note;
    }

    if (update.release !== undefined) {
      record.release = update.release;
    }

    record.updated_at = new Date().toISOString();
    this.persistSafely();
  }

  private async processOrder(orderId: string): Promise<void> {
    if (this.processingIds.has(orderId)) {
      return;
    }

    const record = this.ordersByOrderId.get(orderId);

    if (!record || record.state === "live" || record.state === "failed") {
      return;
    }

    this.processingIds.add(orderId);

    const context: OrderProcessorContext = {
      updateStatus: (update) => this.applyStatusUpdate(orderId, record, update),
    };

    try {
      await this.processor(structuredClone(record.order), context);
    } catch (error) {
      if (this.ordersByOrderId.get(orderId) === record) {
        record.state = "failed";
        record.note = safeErrorMessage(error);
        record.updated_at = new Date().toISOString();
        this.persistSafely();
      }
    } finally {
      this.processingIds.delete(orderId);
    }
  }

  private readPersistedOrder(orderId: string): OrderRecord | undefined {
    if (!fs.existsSync(this.storePath)) {
      return undefined;
    }

    const text = fs.readFileSync(this.storePath, "utf8");
    const parsed = JSON.parse(text) as Partial<OrderStoreFile>;

    if (!parsed || !Array.isArray(parsed.orders)) {
      throw new Error("Order store file is not valid.");
    }

    const found = parsed.orders.find(
      (item) => isValidOrderRecord(item) && item.order.order_id === orderId,
    );

    return found ? structuredClone(found) : undefined;
  }

  private load(): void {
    if (!fs.existsSync(this.storePath)) {
      return;
    }

    const text = fs.readFileSync(this.storePath, "utf8");
    const parsed = JSON.parse(text) as Partial<OrderStoreFile>;

    if (!parsed || parsed.version !== STORE_VERSION || !Array.isArray(parsed.orders)) {
      throw new Error("Order store file is not valid.");
    }

    for (const record of parsed.orders) {
      if (!isValidOrderRecord(record)) {
        throw new Error("Invalid or duplicate persisted record");
      }

      const orderId = record.order.order_id;

      if (this.ordersByOrderId.has(orderId)) {
        throw new Error("Invalid or duplicate persisted record");
      }

      this.ordersByOrderId.set(orderId, record);
    }
  }

  private persist(): void {
    fs.mkdirSync(this.storageDir, { recursive: true });

    const store: OrderStoreFile = {
      version: STORE_VERSION,
      orders: Array.from(this.ordersByOrderId.values()),
    };
    const text = JSON.stringify(store, null, 2);
    const tempPath = `${this.storePath}.${process.pid}.tmp`;

    fs.writeFileSync(tempPath, text, { mode: 0o600 });
    fs.renameSync(tempPath, this.storePath);
  }

  private persistSafely(): void {
    try {
      this.persist();
    } catch (error) {
      console.error(
        "Order persistence failed:",
        error instanceof Error ? error.name : "unknown error",
      );
    }
  }
}

import fs from "node:fs";
import path from "node:path";
import type {
  OrderInput,
  OrderProcessor,
  OrderRecord,
  OrderStatus,
  OrderStatusResult,
  SubmitOrderResult,
} from "../types/order.js";

const STORE_FILE_NAME = "orders.json";
const STORE_VERSION = 1;
const MAX_ERROR_MESSAGE_LENGTH = 300;

type OrderStoreFile = {
  version: number;
  orders: OrderRecord[];
};

export type OrderManagerOptions = {
  storageDir: string;
  processor?: OrderProcessor;
  resumePending?: boolean;
};

/**
 * Turn an unknown error into a short, single-line message.
 * Do not keep stack traces or multi-line internal details.
 */
function safeErrorMessage(error: unknown): string {
  const raw =
    error instanceof Error && error.message.length > 0
      ? error.message
      : "Order processing failed.";
  const singleLine = raw.replace(/\s+/g, " ").trim();

  if (singleLine.length === 0) {
    return "Order processing failed.";
  }

  return singleLine.slice(0, MAX_ERROR_MESSAGE_LENGTH);
}

/**
 * Owns order records in memory and on disk.
 *
 * Orders are stored in one JSON file inside the storage directory.
 * Each write uses a temporary file and a rename so a partial write
 * does not replace a good file.
 */
export class OrderManager {
  private readonly storageDir: string;
  private readonly storePath: string;
  private readonly processor: OrderProcessor;
  private readonly ordersByOrderId = new Map<string, OrderRecord>();
  private readonly ordersByRequestId = new Map<string, OrderRecord>();
  private readonly processingIds = new Set<string>();
  private pendingTasks = 0;
  private idleResolvers: Array<() => void> = [];

  constructor(options: OrderManagerOptions) {
    this.storageDir = options.storageDir;
    this.storePath = path.join(this.storageDir, STORE_FILE_NAME);
    this.processor = options.processor ?? (async () => {});
    this.load();

    if (options.resumePending ?? true) {
      for (const record of this.ordersByOrderId.values()) {
        if (record.status === "accepted" || record.status === "processing") {
          this.schedule(record.order.order_id);
        }
      }
    }
  }

  /**
   * Accept an order, persist it, and start background processing.
   * A repeated order_id or request_id returns the original acknowledgment.
   */
  submitOrder(input: OrderInput): SubmitOrderResult {
    const existing =
      this.ordersByOrderId.get(input.order_id) ??
      this.ordersByRequestId.get(input.request_id);

    if (existing) {
      return { ...existing.acknowledgment };
    }

    const now = new Date().toISOString();
    const order = structuredClone(input);
    const acknowledgment: SubmitOrderResult = {
      order_id: order.order_id,
      request_id: order.request_id,
      status: "accepted",
    };
    const record: OrderRecord = {
      order,
      status: "accepted",
      acknowledgment,
      created_at: now,
      updated_at: now,
    };

    this.ordersByOrderId.set(order.order_id, record);
    this.ordersByRequestId.set(order.request_id, record);

    try {
      this.persist();
    } catch (error) {
      this.ordersByOrderId.delete(order.order_id);
      this.ordersByRequestId.delete(order.request_id);
      throw error;
    }

    this.schedule(order.order_id);

    return { ...acknowledgment };
  }

  getOrder(orderId: string): OrderRecord | undefined {
    const record = this.ordersByOrderId.get(orderId);
    return record ? structuredClone(record) : undefined;
  }

  getOrderByRequestId(requestId: string): OrderRecord | undefined {
    const record = this.ordersByRequestId.get(requestId);
    return record ? structuredClone(record) : undefined;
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

    const result: OrderStatusResult = {
      order_id: record.order.order_id,
      request_id: record.order.request_id,
      status: record.status,
      created_at: record.created_at,
      updated_at: record.updated_at,
    };

    if (record.error) {
      result.error = { message: record.error.message };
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
    if (this.processingIds.has(orderId)) {
      return;
    }

    this.pendingTasks += 1;

    setImmediate(() => {
      void this.processOrder(orderId).finally(() => {
        this.pendingTasks -= 1;

        if (this.pendingTasks === 0) {
          const resolvers = this.idleResolvers;
          this.idleResolvers = [];
          for (const resolve of resolvers) {
            resolve();
          }
        }
      });
    });
  }

  private async processOrder(orderId: string): Promise<void> {
    if (this.processingIds.has(orderId)) {
      return;
    }

    const record = this.ordersByOrderId.get(orderId);

    if (!record || record.status === "completed" || record.status === "failed") {
      return;
    }

    this.processingIds.add(orderId);

    try {
      record.status = "processing";
      record.updated_at = new Date().toISOString();
      delete record.error;
      this.persistSafely();

      await this.processor(structuredClone(record.order));

      if (this.ordersByOrderId.get(orderId) === record) {
        record.status = "completed";
        record.updated_at = new Date().toISOString();
        delete record.error;
        this.persistSafely();
      }
    } catch (error) {
      if (this.ordersByOrderId.get(orderId) === record) {
        record.status = "failed";
        record.error = { message: safeErrorMessage(error) };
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

    const validStatuses: OrderStatus[] = [
      "accepted",
      "processing",
      "completed",
      "failed",
    ];
    const found = parsed.orders.find(
      (item) =>
        item &&
        item.order &&
        item.order.order_id === orderId &&
        typeof item.order.request_id === "string" &&
        validStatuses.includes(item.status) &&
        typeof item.created_at === "string" &&
        typeof item.updated_at === "string",
    );

    return found ? structuredClone(found) : undefined;
  }

  private load(): void {
    if (!fs.existsSync(this.storePath)) {
      return;
    }

    const text = fs.readFileSync(this.storePath, "utf8");
    const parsed = JSON.parse(text) as Partial<OrderStoreFile>;

    if (!parsed || !Array.isArray(parsed.orders)) {
      throw new Error("Order store file is not valid.");
    }

    for (const record of parsed.orders) {
      if (!record || !record.order || !record.acknowledgment) {
        continue;
      }

      const orderId = record.order.order_id;
      const requestId = record.order.request_id;

      if (
        typeof orderId !== "string" ||
        typeof requestId !== "string" ||
        this.ordersByOrderId.has(orderId) ||
        this.ordersByRequestId.has(requestId)
      ) {
        continue;
      }

      this.ordersByOrderId.set(orderId, record);
      this.ordersByRequestId.set(requestId, record);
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

    fs.writeFileSync(tempPath, text, "utf8");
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

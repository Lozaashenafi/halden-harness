import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import type {
  DeliverInput,
  DeliverResult,
  DeliverStatus,
  DeliveryHandler,
  DeliveryHandlerResult,
  DeliveryRecord,
} from "../types/delivery.js";

const STORE_FILE_NAME = "deliveries.json";
const STORE_VERSION = 3;
const MAX_SUMMARY_LENGTH = 2000;
const MAX_ERROR_SUMMARY_LENGTH = 300;

type DeliveryStoreFile = {
  version: number;
  deliveries: DeliveryRecord[];
};

export type DeliveryManagerOptions = {
  storageDir: string;
  handler?: DeliveryHandler;
  now?: () => Date;
};

const VALID_STATUSES: readonly DeliverStatus[] = ["handled", "deferred", "rejected"];

function safeSummary(error: unknown, fallback: string): string {
  const raw = error instanceof Error && error.message.length > 0 ? error.message : fallback;
  const singleLine = raw.replace(/\s+/g, " ").trim();

  if (singleLine.length === 0) {
    return fallback;
  }

  return singleLine.slice(0, MAX_ERROR_SUMMARY_LENGTH);
}

function isValidDeliveryRecord(value: unknown): value is DeliveryRecord {
  if (!value || typeof value !== "object") {
    return false;
  }

  const record = value as Partial<DeliveryRecord>;

  if (
    !record.result ||
    typeof record.result !== "object" ||
    typeof record.result.request_id !== "string" ||
    typeof record.result.status !== "string" ||
    !VALID_STATUSES.includes(record.result.status as DeliverStatus) ||
    typeof record.product_id !== "string" ||
    typeof record.kind !== "string" ||
    typeof record.virtual_now !== "string" ||
    (record.request_fingerprint !== undefined && !/^[a-f0-9]{64}$/.test(record.request_fingerprint)) ||
    typeof record.created_at !== "string" ||
    typeof record.updated_at !== "string"
  ) {
    return false;
  }

  return true;
}

function cloneResult(result: DeliverResult): DeliverResult {
  const copy: DeliverResult = {
    request_id: result.request_id,
    status: result.status,
  };

  if (result.served_by_version !== undefined) {
    copy.served_by_version = result.served_by_version;
  }

  if (result.summary !== undefined) {
    copy.summary = result.summary;
  }

  return copy;
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(",")}}`;
  }
  const text = JSON.stringify(value);
  if (text === undefined) throw new Error("Invalid delivery input");
  return text;
}

function deliveryFingerprint(input: DeliverInput): string {
  return createHash("sha256").update(canonical(input)).digest("hex");
}

/**
 * Owns delivery records and returns the Factory contract v1 deliver result.
 *
 * The first call for a request_id runs the configured handler and stores the
 * result. A repeated request_id returns the first result and changes nothing.
 * Without a configured live handler, a delivery is rejected.
 */
export class DeliveryManager {
  private readonly storageDir: string;
  private readonly storePath: string;
  private readonly handler?: DeliveryHandler;
  private readonly now: () => Date;
  private readonly records = new Map<string, DeliveryRecord>();
  private readonly inFlight = new Map<string, Promise<DeliverResult>>();
  private readonly inFlightFingerprints = new Map<string, string>();

  constructor(options: DeliveryManagerOptions) {
    this.storageDir = options.storageDir;
    this.storePath = path.join(this.storageDir, STORE_FILE_NAME);
    this.handler = options.handler;
    this.now = options.now ?? (() => new Date());
    this.load();
  }

  getDelivery(requestId: string): DeliveryRecord | undefined {
    const record = this.records.get(requestId);
    return record ? structuredClone(record) : undefined;
  }

  deliver(input: DeliverInput): Promise<DeliverResult> {
    let fingerprint: string;
    try { fingerprint = deliveryFingerprint(input); }
    catch { return Promise.resolve({ request_id: String(input?.request_id ?? ""), status: "rejected", summary: "Invalid delivery input." }); }
    const active = this.inFlight.get(input.request_id);

    if (active) {
      if (this.inFlightFingerprints.get(input.request_id) !== fingerprint)
        return Promise.resolve({ request_id: input.request_id, status: "rejected", summary: "Conflicting request_id." });
      return active.then((result) => cloneResult(result));
    }

    const existing = this.records.get(input.request_id);

    if (existing) {
      if (!existing.request_fingerprint || existing.request_fingerprint !== fingerprint)
        return Promise.resolve({ request_id: input.request_id, status: "rejected", summary: "Conflicting request_id or unverifiable legacy request." });
      return Promise.resolve(cloneResult(existing.result));
    }

    const task = this.runDelivery(input, fingerprint).finally(() => {
      if (this.inFlight.get(input.request_id) === task) {
        this.inFlight.delete(input.request_id);
        this.inFlightFingerprints.delete(input.request_id);
      }
    });
    this.inFlight.set(input.request_id, task);
    this.inFlightFingerprints.set(input.request_id, fingerprint);

    return task.then((result) => cloneResult(result));
  }

  private async runDelivery(input: DeliverInput, fingerprint: string): Promise<DeliverResult> {
    let handlerResult: DeliveryHandlerResult;

    if (!this.handler) {
      handlerResult = {
        status: "rejected",
        summary: "No live app version is available.",
      };
    } else {
      try {
        const raw = await this.handler(structuredClone(input));

        if (!VALID_STATUSES.includes(raw.status)) {
          handlerResult = {
            status: "rejected",
            summary: "Delivery handler returned an invalid status.",
          };
        } else {
          handlerResult = raw;
        }
      } catch (error) {
        handlerResult = {
          status: "rejected",
          summary: safeSummary(error, "Delivery failed."),
        };
      }
    }

    const result: DeliverResult = {
      request_id: input.request_id,
      status: handlerResult.status,
    };

    if (
      typeof handlerResult.served_by_version === "string" &&
      handlerResult.served_by_version.length > 0
    ) {
      result.served_by_version = handlerResult.served_by_version;
    }

    if (typeof handlerResult.summary === "string") {
      result.summary = handlerResult.summary.slice(0, MAX_SUMMARY_LENGTH);
    }

    const now = this.now().toISOString();
    const record: DeliveryRecord = {
      result,
      request_fingerprint: fingerprint,
      product_id: input.product_id,
      kind: input.kind,
      virtual_now: input.virtual_now,
      created_at: now,
      updated_at: now,
    };

    this.records.set(input.request_id, record);
    this.persistSafely();

    return result;
  }

  private load(): void {
    if (!fs.existsSync(this.storePath)) {
      return;
    }

    const text = fs.readFileSync(this.storePath, "utf8");
    const parsed = JSON.parse(text) as Partial<DeliveryStoreFile>;

    if (!parsed || ![2, STORE_VERSION].includes(parsed.version ?? 0) || !Array.isArray(parsed.deliveries)) {
      throw new Error("Delivery store file is not valid.");
    }

    for (const record of parsed.deliveries) {
      if (!isValidDeliveryRecord(record) || this.records.has(record.result.request_id)) {
        throw new Error("Invalid or duplicate persisted record");
      }

      this.records.set(record.result.request_id, record);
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

    fs.writeFileSync(tempPath, text, { mode: 0o600 });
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

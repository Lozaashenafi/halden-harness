import fs from "node:fs";
import path from "node:path";

const STORE_FILE_NAME = "webhook-idempotency.json";
const STORE_VERSION = 1;
const DEFAULT_TTL_SECONDS = 24 * 60 * 60;

/**
 * Only the status, response headers needed for replay, and the raw response
 * body are stored. Request headers and the signing secret are never stored.
 */
export type CachedWebhookResponse = {
  status: number;
  headers: Record<string, string>;
  bodyBase64: string;
};

type StoredEntry = CachedWebhookResponse & {
  createdAt: string;
};

type StoreFile = {
  version: number;
  entries: Record<string, StoredEntry>;
};

type InFlightEntry = {
  promise: Promise<CachedWebhookResponse | undefined>;
  resolve: (response: CachedWebhookResponse | undefined) => void;
};

export type WebhookClaim =
  | { type: "cached"; response: CachedWebhookResponse }
  | { type: "inflight"; promise: Promise<CachedWebhookResponse | undefined> }
  | {
      type: "owner";
      complete: (response: CachedWebhookResponse) => void;
      release: () => void;
    };

export type WebhookIdempotencyStoreOptions = {
  storageDir: string;
  ttlSeconds?: number;
  now?: () => Date;
};

function cloneResponse(response: CachedWebhookResponse): CachedWebhookResponse {
  return {
    status: response.status,
    headers: { ...response.headers },
    bodyBase64: response.bodyBase64,
  };
}

function isValidEntry(value: unknown): value is StoredEntry {
  if (!value || typeof value !== "object") {
    return false;
  }

  const entry = value as Partial<StoredEntry>;

  if (
    typeof entry.status !== "number" ||
    !Number.isInteger(entry.status) ||
    entry.status < 100 ||
    entry.status > 599 ||
    typeof entry.bodyBase64 !== "string" ||
    typeof entry.createdAt !== "string" ||
    !Number.isFinite(Date.parse(entry.createdAt)) ||
    !entry.headers ||
    typeof entry.headers !== "object" ||
    Array.isArray(entry.headers)
  ) {
    return false;
  }

  for (const headerValue of Object.values(entry.headers)) {
    if (typeof headerValue !== "string") {
      return false;
    }
  }

  return true;
}

/**
 * Persistent webhook-id deduplication for the MCP front door.
 *
 * A completed successful response is stored by webhook-id. A repeated
 * webhook-id replays that response without running the MCP handler again.
 * Concurrent calls with the same webhook-id wait for the first call and
 * then replay its result. Failed requests are released so a retry can run.
 */
export class WebhookIdempotencyStore {
  private readonly storageDir: string;
  private readonly storePath: string;
  private readonly ttlMs: number;
  private readonly now: () => Date;
  private readonly entries = new Map<string, StoredEntry>();
  private readonly inFlight = new Map<string, InFlightEntry>();

  constructor(options: WebhookIdempotencyStoreOptions) {
    const ttlSeconds = options.ttlSeconds ?? DEFAULT_TTL_SECONDS;

    if (!Number.isFinite(ttlSeconds) || ttlSeconds <= 0) {
      throw new Error("Webhook idempotency TTL must be a positive number.");
    }

    this.storageDir = options.storageDir;
    this.storePath = path.join(this.storageDir, STORE_FILE_NAME);
    this.ttlMs = ttlSeconds * 1000;
    this.now = options.now ?? (() => new Date());
    this.load();
  }

  /** Return a stored response for a webhook-id, or undefined if absent/expired. */
  get(webhookId: string): CachedWebhookResponse | undefined {
    const entry = this.entries.get(webhookId);

    if (!entry) {
      return undefined;
    }

    if (this.isExpired(entry)) {
      this.entries.delete(webhookId);
      this.persistSafely();
      return undefined;
    }

    return cloneResponse(entry);
  }

  /**
   * Claim a webhook-id for processing.
   *
   * - cached: replay the stored response and do not run the action.
   * - inflight: wait for the first call, then replay its result.
   * - owner: this caller must run the action and then call complete or release.
   */
  claim(webhookId: string): WebhookClaim {
    const cached = this.get(webhookId);

    if (cached) {
      return { type: "cached", response: cached };
    }

    const active = this.inFlight.get(webhookId);

    if (active) {
      return {
        type: "inflight",
        promise: active.promise.then((response) =>
          response ? cloneResponse(response) : undefined,
        ),
      };
    }

    let resolve!: (response: CachedWebhookResponse | undefined) => void;
    const promise = new Promise<CachedWebhookResponse | undefined>((res) => {
      resolve = res;
    });
    const entry: InFlightEntry = { promise, resolve };
    this.inFlight.set(webhookId, entry);
    let settled = false;

    const finish = (response: CachedWebhookResponse | undefined): void => {
      if (settled) {
        return;
      }

      settled = true;

      if (response) {
        this.entries.set(webhookId, {
          ...cloneResponse(response),
          createdAt: this.now().toISOString(),
        });
        this.persistSafely();
      }

      if (this.inFlight.get(webhookId) === entry) {
        this.inFlight.delete(webhookId);
      }

      entry.resolve(response ? cloneResponse(response) : undefined);
    };

    return {
      type: "owner",
      complete: (response) => finish(response),
      release: () => finish(undefined),
    };
  }

  private isExpired(entry: StoredEntry): boolean {
    const createdAt = Date.parse(entry.createdAt);

    if (!Number.isFinite(createdAt)) {
      return true;
    }

    return this.now().getTime() - createdAt > this.ttlMs;
  }

  private load(): void {
    if (!fs.existsSync(this.storePath)) {
      return;
    }

    const text = fs.readFileSync(this.storePath, "utf8");
    const parsed = JSON.parse(text) as Partial<StoreFile>;

    if (
      !parsed ||
      parsed.version !== STORE_VERSION ||
      typeof parsed.entries !== "object" ||
      parsed.entries === null ||
      Array.isArray(parsed.entries)
    ) {
      throw new Error("Webhook idempotency store file is not valid.");
    }

    let pruned = false;

    for (const [webhookId, entry] of Object.entries(parsed.entries)) {
      if (webhookId.length === 0 || !isValidEntry(entry)) {
        throw new Error("Invalid webhook replay record");
      }

      if (this.isExpired(entry)) {
        pruned = true;
        continue;
      }

      this.entries.set(webhookId, entry);
    }

    if (pruned) {
      this.persistSafely();
    }
  }

  private persist(): void {
    fs.mkdirSync(this.storageDir, { recursive: true });

    const entries: Record<string, StoredEntry> = {};

    for (const [webhookId, entry] of this.entries) {
      entries[webhookId] = entry;
    }

    const store: StoreFile = {
      version: STORE_VERSION,
      entries,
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
        "Webhook idempotency persistence failed:",
        error instanceof Error ? error.name : "unknown error",
      );
    }
  }
}

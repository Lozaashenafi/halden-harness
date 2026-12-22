import { operationDeadline } from "../core/world-client.js";
import { describeHarness } from "../contract/tools.js";
import { RelayMcpClient } from "./client.js";
import { parseRelayItem, isRelayItemExpired, relayItemDeadlineMs } from "./items.js";
import { executeRelayHarnessTool, handleRelayCallItem } from "./handlers.js";
import type { RelayConfig, RelayItem, RelayHandlerContext } from "./types.js";
import { readRelayConfig } from "./config.js";

type WorkerOptions = {
  config?: RelayConfig;
  relayConfig?: RelayConfig;
  relayKey?: string;
  relayUrl?: string;
  url?: string;
  key?: string;
  waitSeconds?: number;
  waitS?: number;
  wait_s?: number;
  orderManager?: any;
  deliveryManager?: any;
  orderManagerFactory?: () => any;
  deliveryManagerFactory?: () => any;
  managers?: { orderManager?: any; deliveryManager?: any };
  context?: RelayHandlerContext;
  client?: any;
  mcpClient?: any;
  relayClient?: RelayMcpClient;
  fetch?: typeof fetch;
  concurrency?: number;
  maxRetries?: number;
  backoffMs?: number;
  processor?: (item: RelayItem) => Promise<unknown>;
  onItem?: (item: RelayItem) => void;
  onError?: (error: unknown) => void;
};

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort().filter((key) => record[key] !== undefined)
      .map((key) => `${JSON.stringify(key)}:${stableJson(record[key])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

function relayRequestFingerprint(item: RelayItem): string {
  return stableJson({
    kind: item.kind,
    run_id: item.run_id,
    tool: item.tool,
    args: item.args,
    request: item.request,
    webhook_id: item.webhook_id,
    type: item.type,
    data: item.data,
  });
}

function normalizeConfig(options: WorkerOptions): RelayConfig {
  if (options.config || options.relayConfig) {
    return (options.config ?? options.relayConfig) as RelayConfig;
  }
  return readRelayConfig({
    SIMHOURS_RELAY_KEY: options.relayKey ?? options.key,
    SIMHOURS_RELAY_URL: options.relayUrl ?? options.url,
    SIMHOURS_RELAY_WAIT_S: String(options.waitSeconds ?? options.waitS ?? options.wait_s ?? 20),
  } as NodeJS.ProcessEnv);
}

function normalizeContext(options: WorkerOptions): RelayHandlerContext {
  if (options.context) return options.context;
  const orderManager =
    options.orderManager ?? options.managers?.orderManager ?? options.orderManagerFactory?.();
  const deliveryManager =
    options.deliveryManager ??
    options.managers?.deliveryManager ??
    options.deliveryManagerFactory?.();

  return {
    orderManager,
    deliveryManager,
    describe: () => describeHarness(),
  };
}

function isTransientRelayFailure(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  if (/unauthori[sz]ed|forbidden|invalid (?:relay )?(?:key|credential)|authentication failed|unsupported tool|invalid arguments/i.test(message))
    return false;
  // The Sim Hours host and the local network can drop or stall a request.
  // Those failures are retried; the worker keeps polling.
  if (
    /fetch failed|network|socket hang up|other side closed|terminated|aborted|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|EPIPE|UND_ERR|session (?:not found|expired|terminated)|not initialized|not connected/i.test(
      message,
    )
  )
    return true;
  return /server is busy|service_unavailable|temporarily unavailable|\bHTTP\s*(?:408|429|500|502|503|504)\b|\b(?:408|429|500|502|503|504)\b|Relay operation failed: endpoint_inbox_next/i.test(message);
}

export class RelayWorker {
  private readonly options: WorkerOptions;
  private readonly config: RelayConfig;
  private readonly context: RelayHandlerContext;
  private readonly client: RelayMcpClient;
  private running = false;
  private abortController: AbortController | null = null;
  private currentPoll: Promise<RelayItem | null> | null = null;
  private readonly claims = new Map<string, { fingerprint: string; promise: Promise<RelayItem> }>();
  private readonly tasks = new Set<Promise<void>>();
  private readonly replies = new Map<string, { fingerprint: string; output?: unknown; error?: unknown }>();
  private retryCount = 0;

  constructor(options: WorkerOptions = {}) {
    this.options = options;
    this.config = normalizeConfig(options);
    this.context = normalizeContext(options);

    if (options.relayClient) {
      this.client = options.relayClient;
    } else {
      this.client = new RelayMcpClient({
        config: this.config,
        client: options.client ?? options.mcpClient,
        fetch: options.fetch,
      });
    }
  }

  get relayConfig(): RelayConfig {
    return this.config;
  }

  get relayClient(): RelayMcpClient {
    return this.client;
  }

  get isRunning(): boolean {
    return this.running;
  }

  async connect(): Promise<void> {
    await this.client.connect();
  }

  async close(): Promise<void> {
    this.stop();
    if (this.currentPoll) {
      try {
        await this.currentPoll;
      } catch {
        // Ignore errors from an in-flight poll during shutdown.
      }
      this.currentPoll = null;
    }
    await Promise.allSettled([...this.tasks, ...[...this.claims.values()].map((claim) => claim.promise)]);
    await this.client.close();
  }

  stop(): void {
    this.running = false;
    this.abortController?.abort();
  }

  async handleItem(itemInput: unknown): Promise<unknown> {
    const item = parseRelayItem(itemInput);
    const now = Date.now();

    if (item.kind === "webhook") {
      if (this.context.handleWebhook) {
        return this.context.handleWebhook({
          webhookId: item.webhook_id ?? item.message_id,
          type: item.type,
          data: item.data,
          ...(item.run_id ? { runId: item.run_id } : {}),
        });
      }
      return {};
    }

    if (item.kind === "health") {
      // Sim Hours health items carry the tool to run (usually describe).
      if (item.tool === "describe") {
        try {
          return await executeRelayHarnessTool(
            item.tool,
            item.args !== undefined ? item.args : item.request,
            this.context,
          );
        } catch {
          return this.context.describe ? this.context.describe() : { status: "ok" };
        }
      }
      try {
        return this.context.describe ? this.context.describe() : { status: "ok" };
      } catch {
        return { status: "ok", name: "halden-harness", version: "1.0.0" };
      }
    }

    if (item.kind === "probe") {
      return { status: 200, body: { status: "ok" } };
    }

    // call
    if (isRelayItemExpired(item, now)) {
      throw new Error("Relay item deadline exceeded.");
    }

    if (this.options.processor) {
      return this.options.processor(item);
    }

    const args = item.args !== undefined ? item.args : item.request;
    if (item.tool) {
      return handleRelayCallItem({ tool: item.tool, args }, this.context);
    }

    // If no tool, maybe args contains tool? Try request.
    if (args && typeof args === "object" && "tool" in (args as any)) {
      const record = args as Record<string, unknown>;
      return handleRelayCallItem(
        { tool: String(record.tool), args: record.args ?? record.arguments },
        this.context,
      );
    }

    throw new Error("Relay call item is missing a tool name.");
  }

  async processItem(itemInput: unknown): Promise<RelayItem> {
    const item = parseRelayItem(itemInput);
    const received = Date.now();
    const deadline =
      relayItemDeadlineMs(item, received) ??
      received +
        (item.kind === "health" || item.tool === "order_status"
          ? 5000
          : item.tool === "deliver"
            ? 120000
            : 10000);
    const run =
      item.run_id ??
      (item.tool === "submit_order"
        ? ((item.args ?? item.request) as { run_id?: string })?.run_id
        : this.context.active?.()?.b.run);
    const key = JSON.stringify([run, item.message_id]);
    const fingerprint = relayRequestFingerprint(item);
    const cached = this.replies.get(key);
    if (cached && cached.fingerprint !== fingerprint)
      throw new Error("Conflicting relay message_id reuse.");
    const existing = this.claims.get(key);
    if (existing) {
      if (existing.fingerprint !== fingerprint)
        throw new Error("Conflicting in-flight relay message_id reuse.");
      return existing.promise;
    }
    const promise = this.claim(item, key, deadline, run, fingerprint).finally(() => this.claims.delete(key));
    this.claims.set(key, { fingerprint, promise });
    const task = promise;
    return task;
  }

  private async claim(item: RelayItem, key: string, deadline: number, receivedRun: string | undefined, fingerprint: string) {
    // Unknown ack outcome: leave execution to redelivery.
    await this.client.ack(item.message_id);
    const cached = this.replies.get(key);
    if (cached && cached.fingerprint !== fingerprint)
      throw new Error("Conflicting relay message_id reuse.");
    let answer: { output?: unknown; error?: unknown } | undefined =
      cached ? { output: cached.output, error: cached.error } : undefined;
    if (!answer) {
      const active = this.context.active?.()?.b.run;
      const receivedRunIsKnown = receivedRun ? this.context.hasRun?.(receivedRun) === true : false;
      const submitted = ((item.args ?? item.request) as { run_id?: string } | undefined)?.run_id;
      if (Date.now() >= deadline) {
        answer = { error: { code: "deadline_exceeded", message: "Relay item deadline exceeded." } };
      } else if (
        (item.tool !== "submit_order" && this.context.active && receivedRun !== active && !receivedRunIsKnown) ||
        (item.run_id &&
          ((item.tool === "submit_order" && submitted !== item.run_id) ||
            (item.tool !== "submit_order" && active && active !== item.run_id && !receivedRunIsKnown)))
      ) {
        answer = { error: { code: "run_mismatch", message: "Inactive run" } };
      } else {
        try {
          answer = { output: await operationDeadline.run(deadline, () => this.handleItem(item)) };
        } catch (error) {
          this.options.onError?.(error);
          answer = { error: { code: "internal_error", message: "Unable to process relay item" } };
        }
      }
      this.replies.set(key, { fingerprint, ...answer });
    }
    if (!answer) throw new Error("Relay response was not produced.");
    for (let i = 0; ; i++) {
      try {
        await this.client.reply(item.message_id, answer.output, answer.error);
        break;
      } catch (error) {
        if (i >= 1 || Date.now() >= deadline) throw error;
      }
    }
    this.options.onItem?.(item);
    return item;
  }

  async pollOnce(): Promise<RelayItem | null> {
    this.currentPoll = (async () => {
      const wait = this.config.waitSeconds ?? this.config.waitS ?? this.config.wait_s ?? 20;
      const item = await this.client.inboxNext(wait);
      if (!item) return null;
      await this.processItem(item);
      return item;
    })();
    try {
      return await this.currentPoll;
    } finally {
      this.currentPoll = null;
    }
  }

  async runOnce(): Promise<RelayItem | null> {
    return this.pollOnce();
  }

  async processOnce(item?: unknown): Promise<RelayItem | null> {
    if (item !== undefined) {
      await this.processItem(item);
      return parseRelayItem(item);
    }
    return this.pollOnce();
  }

  async processNext(item?: unknown): Promise<RelayItem | null> {
    return this.processOnce(item);
  }

  async processOne(item?: unknown): Promise<RelayItem | null> {
    return this.processOnce(item);
  }

  async runLoop(signal?: AbortSignal): Promise<void> {
    return this.run(signal);
  }

  async handleNext(): Promise<RelayItem | null> {
    return this.pollOnce();
  }

  async run(signal?: AbortSignal): Promise<void> {
    this.running = true;
    this.abortController = new AbortController();
    if (signal) {
      signal.addEventListener("abort", () => this.stop(), { once: true });
    }

    const maxRetries = this.options.maxRetries ?? 5;
    const baseBackoff = this.options.backoffMs ?? 1000;

    while (this.running) {
      try {
        const limit = Math.max(1, Math.min(4, Math.floor(this.options.concurrency || 4)));
        if (this.tasks.size >= limit) {
          await Promise.race(this.tasks);
          continue;
        }
        // Only one inbox poll waits at any time. Reserve capacity before polling.
        this.currentPoll = this.client.inboxNext(this.config.waitSeconds);
        const item = await this.currentPoll;
        this.currentPoll = null;
        if (item) {
          const job = this.processItem(item)
            .then(
              () => {},
              (err) => this.options.onError?.(err),
            )
            .finally(() => this.tasks.delete(job));
          this.tasks.add(job);
        }
        this.retryCount = 0;
      } catch (error) {
        this.retryCount += 1;
        if (this.options.onError) this.options.onError(error);
        const transient = isTransientRelayFailure(error);
        if (transient) {
          // A stale session cannot be reused. Rebuild it before the next poll.
          try {
            await (this.client as { reset?: () => Promise<void> }).reset?.();
            await this.client.connect();
          } catch {
            // The next poll retries the connection.
          }
        }
        if (this.retryCount > maxRetries && !transient) {
          this.running = false;
          await Promise.allSettled(this.tasks);
          throw error;
        }
        const delay = Math.min(baseBackoff * 2 ** Math.min(this.retryCount - 1, 5), 30000);
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
    }
    await Promise.allSettled(this.tasks);
  }

  async start(signal?: AbortSignal): Promise<void> {
    await this.connect();
    await this.run(signal);
  }
}

export function createRelayWorker(options: WorkerOptions = {}): RelayWorker {
  return new RelayWorker(options);
}

export async function runRelayWorker(options: WorkerOptions = {}): Promise<RelayWorker> {
  const worker = new RelayWorker(options);
  await worker.start();
  return worker;
}
export async function processRelayItem(item: unknown, context?: any): Promise<unknown> {
  const worker = new RelayWorker({
    relayKey: "relay",
    relayUrl: "http://127.0.0.1:0",
    waitSeconds: 0,
    context: context && context.orderManager ? context : (context ?? {}),
  });
  // Allow passing managers directly.
  if (context?.orderManager || context?.deliveryManager) {
    (worker as any).context = {
      orderManager: context.orderManager,
      deliveryManager: context.deliveryManager,
      describe: context.describe ?? (() => describeHarness()),
    };
  }
  return (worker as any).handleItem(item);
}

import { describeHarness } from "../contract/tools.js";
import { RelayMcpClient } from "./client.js";
import { parseRelayItem, isRelayItemExpired } from "./items.js";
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
  maxRetries?: number;
  backoffMs?: number;
  processor?: (item: RelayItem) => Promise<unknown>;
  onItem?: (item: RelayItem) => void;
  onError?: (error: unknown) => void;
};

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
    options.deliveryManager ?? options.managers?.deliveryManager ?? options.deliveryManagerFactory?.();

  return {
    orderManager,
    deliveryManager,
    describe: () => describeHarness(),
  };
}

export class RelayWorker {
  private readonly options: WorkerOptions;
  private readonly config: RelayConfig;
  private readonly context: RelayHandlerContext;
  private readonly client: RelayMcpClient;
  private running = false;
  private abortController: AbortController | null = null;
  private currentPoll: Promise<RelayItem | null> | null = null;
  private readonly processed = new Set<string>();
  private readonly replies = new Map<string, unknown>();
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
        });
      }
      return {};
    }

    if (item.kind === "health") {
      // Sim Hours health items carry the tool to run (usually describe).
      if (item.tool) {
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
    // Check the request deadline when it reaches the worker. Acknowledge is
    // another relay round trip; checking only after ack can turn a timely
    // health/describe request into a local deadline error on a slow relay.
    const expiredOnReceipt = isRelayItemExpired(item);
    console.log(
      `[relay] item ${item.message_id} kind=${item.kind}` +
        (item.tool ? ` tool=${item.tool}` : ""),
    );

    // Duplicate message: replay the cached reply without new side effects.
    if (this.processed.has(item.message_id)) {
      const cached = this.replies.get(item.message_id);
      try {
        await this.client.ack(item.message_id);
        console.log(`[relay] ack ok ${item.message_id} (duplicate)`);
      } catch (error) {
        console.error(
          `[relay] ack failed ${item.message_id} (duplicate):`,
          error instanceof Error ? `${error.name}: ${error.message}` : String(error),
        );
        if (this.options.onError) this.options.onError(error);
      }
      if (cached !== undefined) {
        try {
          await this.client.reply(item.message_id, cached);
          console.log(`[relay] reply ok ${item.message_id} (duplicate)`);
        } catch (error) {
          console.error(
            `[relay] reply failed ${item.message_id} (duplicate):`,
            error instanceof Error ? `${error.name}: ${error.message}` : String(error),
          );
          if (this.options.onError) this.options.onError(error);
        }
      }
      return item;
    }

    // Claim the item so it is not re-offered before its deadline.
    try {
      await this.client.ack(item.message_id);
      console.log(`[relay] ack ok ${item.message_id}`);
    } catch (error) {
      console.error(
        `[relay] ack failed ${item.message_id}:`,
        error instanceof Error ? `${error.name}: ${error.message}` : String(error),
      );
      if (this.options.onError) this.options.onError(error);
    }

    if (expiredOnReceipt) {
      const error = { code: "deadline_exceeded", message: "Relay item deadline exceeded." };
      let replied = false;
      try {
        await this.client.reply(item.message_id, undefined, error);
        replied = true;
        console.log(`[relay] reply ok ${item.message_id} (deadline_exceeded)`);
      } catch (replyError) {
        console.error(
          `[relay] reply failed ${item.message_id} (deadline_exceeded):`,
          replyError instanceof Error ? `${replyError.name}: ${replyError.message}` : String(replyError),
        );
        if (this.options.onError) this.options.onError(replyError);
      }
      if (replied) {
        this.processed.add(item.message_id);
        this.replies.set(item.message_id, { error });
      }
      return item;
    }

    try {
      const output = await this.handleItem(item);
      let replied = false;
      try {
        await this.client.reply(item.message_id, output);
        replied = true;
        console.log(`[relay] reply ok ${item.message_id}`);
      } catch (replyError) {
        console.error(
          `[relay] reply failed ${item.message_id}:`,
          replyError instanceof Error ? `${replyError.name}: ${replyError.message}` : String(replyError),
        );
        if (this.options.onError) this.options.onError(replyError);
      }
      if (replied) {
        this.replies.set(item.message_id, output);
        this.processed.add(item.message_id);
      }
    } catch (error) {
      console.error(
        `[relay] handler failed ${item.message_id}` + (item.tool ? ` tool=${item.tool}` : "") + ":",
        error instanceof Error ? `${error.name}: ${error.message}` : String(error),
      );
      if (this.options.onError) this.options.onError(error);

      const normalized =
        error instanceof Error
          ? { code: "internal_error", message: error.message }
          : { code: "internal_error", message: String(error) };

      let replied = false;
      try {
        await this.client.reply(item.message_id, undefined, normalized);
        replied = true;
        console.log(`[relay] reply ok ${item.message_id} (error)`);
      } catch (replyError) {
        console.error(
          `[relay] reply failed ${item.message_id} (error):`,
          replyError instanceof Error ? `${replyError.name}: ${replyError.message}` : String(replyError),
        );
        if (this.options.onError) this.options.onError(replyError);
      }
      if (replied) {
        this.processed.add(item.message_id);
        this.replies.set(item.message_id, { error: normalized });
      }
    }

    if (this.options.onItem) this.options.onItem(item);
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
        await this.pollOnce();
        this.retryCount = 0;
      } catch (error) {
        this.retryCount += 1;
        if (this.options.onError) this.options.onError(error);
        if (this.retryCount > maxRetries) {
          this.running = false;
          throw error;
        }
        const delay = Math.min(baseBackoff * 2 ** (this.retryCount - 1), 30000);
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
    }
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

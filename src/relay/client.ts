import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { RelayConfig, RelayItem, RelayWebhookSendParams } from "./types.js";
import { parseRelayItem } from "./items.js";
import { HARNESS_NAME, HARNESS_VERSION } from "../contract/tools.js";

type RelayClientOptions = {
  config?: RelayConfig;
  relayKey?: string;
  relayUrl?: string;
  url?: string;
  key?: string;
  waitSeconds?: number;
  waitS?: number;
  wait_s?: number;
  client?: any;
  mcpClient?: any;
  fetch?: typeof fetch;
  headers?: Record<string, string>;
};

function normalizeConfig(options: RelayClientOptions): RelayConfig {
  if (options.config) return options.config;

  const relayKey = options.relayKey ?? options.key ?? "";
  const relayUrl = options.relayUrl ?? options.url ?? "";
  const waitSeconds = options.waitSeconds ?? options.waitS ?? options.wait_s ?? 20;

  return {
    relayKey,
    key: relayKey,
    relayUrl,
    url: relayUrl,
    waitSeconds,
    waitS: waitSeconds,
    wait_s: waitSeconds,
  };
}

function extractPayload(result: any): unknown {
  if (result == null) return null;
  if (result.structuredContent !== undefined) return result.structuredContent;
  if (Array.isArray(result.content)) {
    const textPart = result.content.find((part: any) => part?.type === "text");
    if (textPart && typeof textPart.text === "string") {
      try {
        return JSON.parse(textPart.text);
      } catch {
        return textPart.text;
      }
    }
  }
  if (result.output !== undefined) return result.output;
  if (result.item !== undefined) return result;
  return result;
}

function extractItem(payload: any): RelayItem | null {
  if (payload == null) return null;
  if (payload === "") return null;

  let candidate: unknown = payload;

  if (candidate && typeof candidate === "object" && !Array.isArray(candidate)) {
    const record = candidate as Record<string, unknown>;
    if (record.empty === true || record.timeout === true) return null;
    if (record.item !== undefined) candidate = record.item;
  }

  if (candidate == null) return null;
  if (Array.isArray(candidate)) {
    candidate = candidate.length > 0 ? candidate[0] : null;
    if (candidate == null) return null;
  }

  if (typeof candidate !== "object") return null;
  const record = candidate as Record<string, unknown>;
  if (!record.message_id) return null;

  try {
    return parseRelayItem(record);
  } catch {
    return null;
  }
}

const relayRequestTimeoutMs = 120_000;

function withTimeout(base: typeof fetch): typeof fetch {
  return (input: any, init?: any) => {
    const signals = [init?.signal, AbortSignal.timeout(relayRequestTimeoutMs)].filter(
      (signal): signal is AbortSignal => !!signal,
    );
    return base(input, { ...init, signal: AbortSignal.any(signals) });
  };
}

export class RelayMcpClient {
  private readonly options: RelayClientOptions;
  private config: RelayConfig;
  private client: any;
  private transport: any;
  private connected = false;

  constructor(options: RelayClientOptions = {}) {
    this.options = options;
    this.config = normalizeConfig(options);
    this.client = options.client ?? options.mcpClient;
  }

  async connect(): Promise<any> {
    const injected = this.options.client ?? this.options.mcpClient;
    if (injected) {
      this.client = injected;
      this.connected = true;
      return this.client;
    }
    if (this.client && this.connected) return this.client;
    // A client whose connect failed cannot be reused; build a fresh session.
    if (this.client) await this.reset();

    const url = new URL(this.config.relayUrl || this.config.url);
    const headers = {
      Authorization: `Bearer ${this.config.relayKey || this.config.key}`,
      ...(this.options.headers ?? {}),
    };

    this.transport = new StreamableHTTPClientTransport(url, {
      requestInit: { headers },
      fetch: withTimeout(this.options.fetch ?? fetch),
    });

    this.client = new Client(
      { name: HARNESS_NAME, version: HARNESS_VERSION },
      { capabilities: {} },
    );

    await this.client.connect(this.transport);
    this.connected = true;
    return this.client;
  }

  async close(): Promise<void> {
    this.connected = false;
    try {
      await this.client?.close?.();
    } catch {
      // Ignore close errors during shutdown.
    }
    try {
      await this.transport?.close?.();
    } catch {
      // Ignore close errors during shutdown.
    }
  }

  // Drop a broken session so the next connect builds a fresh transport.
  async reset(): Promise<void> {
    if (this.options.client ?? this.options.mcpClient) return;
    const client = this.client;
    const transport = this.transport;
    this.client = undefined;
    this.transport = undefined;
    this.connected = false;
    try {
      await client?.close?.();
    } catch {
      // Ignore close errors during a reconnect.
    }
    try {
      await transport?.close?.();
    } catch {
      // Ignore close errors during a reconnect.
    }
  }

  private async ensureClient(): Promise<any> {
    if (!this.client || !this.connected) {
      await this.connect();
    }
    return this.client;
  }

  async callTool(name: string, args: Record<string, unknown> = {}): Promise<any> {
    const client = await this.ensureClient();
    const result = await client.callTool({ name, arguments: args });
    if (result?.isError || (extractPayload(result) as { ok?: boolean })?.ok === false)
      throw new Error("Relay operation failed: " + name);
    return result;
  }

  async inboxNext(waitS?: number): Promise<RelayItem | null> {
    const wait = waitS ?? this.config.waitSeconds ?? this.config.waitS ?? this.config.wait_s ?? 20;
    const result = await this.callTool("endpoint_inbox_next", { wait_s: wait });
    const payload = extractPayload(result);
    return extractItem(payload);
  }

  async ack(messageId: string): Promise<unknown> {
    return this.callTool("endpoint_inbox_ack", { message_id: messageId });
  }

  async reply(messageId: string, output?: unknown, error?: unknown): Promise<unknown> {
    const args: Record<string, unknown> = { message_id: messageId };
    if (error !== undefined) {
      args.error = error;
    } else {
      args.output = output ?? {};
    }
    return this.callTool("endpoint_reply", args);
  }

  async sendWebhook(params: RelayWebhookSendParams): Promise<unknown> {
    return this.callTool("run_webhook_send", {
      run_id: params.run_id,
      webhook_id: params.webhook_id,
      type: params.type,
      data: params.data ?? {},
      in_reply_to: params.in_reply_to,
    });
  }

  async runWebhookSend(params: RelayWebhookSendParams): Promise<unknown> {
    return this.sendWebhook(params);
  }

  async run_webhook_send(params: RelayWebhookSendParams): Promise<unknown> {
    return this.sendWebhook(params);
  }

  async send_webhook(params: RelayWebhookSendParams): Promise<unknown> {
    return this.sendWebhook(params);
  }

  get connectedState(): boolean {
    return this.connected;
  }

  get underlyingClient(): any {
    return this.client;
  }
}

export async function createRelayMcpClient(
  options: RelayClientOptions = {},
): Promise<RelayMcpClient> {
  const client = new RelayMcpClient(options);
  await client.connect();
  return client;
}

export function createRelayClient(options: RelayClientOptions = {}): RelayMcpClient {
  return new RelayMcpClient(options);
}
export { RelayMcpClient as RelayClient };
export const createRelayMcpClientAlias = createRelayMcpClient;

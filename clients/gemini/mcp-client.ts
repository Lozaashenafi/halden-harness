import { randomUUID } from "node:crypto";
import { z } from "zod";
import { buildWebhookSignature } from "../../src/auth.js";
import {
  deliverInputSchema,
  describeInputSchema,
  orderStatusInputSchema,
  submitOrderInputSchema,
} from "../../src/contract/tools.js";
import type { OrderInput } from "../../src/types/order.js";

export type McpTool = {
  name: string;
  description?: string;
  inputSchema?: unknown;
};

export type ToolResult =
  | { ok: true; result: unknown }
  | { ok: false; error: string };

const permitted = new Set(["describe", "submit_order", "order_status", "deliver"]);
const maxResponseBytes = 256 * 1024;

function parseBody(text: string, contentType: string): unknown {
  if (contentType.includes("text/event-stream") || /^(event:|data:)/.test(text.trimStart())) {
    const messages = text
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trim())
      .filter(Boolean);
    for (let i = messages.length - 1; i >= 0; i--)
      try {
        return JSON.parse(messages[i]!);
      } catch {
        /* try the previous message */
      }
    throw new Error("Invalid MCP event response");
  }
  return JSON.parse(text);
}

/**
 * Trusted local adapter between the external Gemini test client and the shared
 * harness HTTP MCP runtime. The signing secret and fictional world credentials
 * stay inside the adapter and are never sent to the model.
 */
export class HarnessMcpAdapter {
  #url: URL;
  #secret: string;
  #send: typeof fetch;
  #id = 0;
  #maxAge: number;
  #allowed = new Set(permitted);
  constructor(
    options: {
      url: string;
      signingSecret: string;
      maxSignatureAgeSeconds?: number;
      send?: typeof fetch;
    },
    private fictionalOrder?: OrderInput,
  ) {
    try {
      this.#url = new URL(options.url);
    } catch {
      throw new Error("Invalid harness URL");
    }
    const host = this.#url.hostname;
    if (
      this.#url.protocol !== "http:" ||
      !["127.0.0.1", "localhost", "[::1]"].includes(host) ||
      this.#url.username ||
      this.#url.password ||
      this.#url.search ||
      this.#url.hash
    )
      throw new Error("Harness URL must be loopback HTTP");
    if (!options.signingSecret.trim()) throw new Error("Signing secret unavailable");
    this.#secret = options.signingSecret;
    this.#send = options.send ?? fetch;
    this.#maxAge = options.maxSignatureAgeSeconds ?? 300;
  }

  /** Restrict the external client to a subset of host-approved tools after the
   * order has been built. The model never controls this transition. */
  restrictTools(names: readonly string[]) {
    const next = new Set(names);
    if ([...next].some((name) => !permitted.has(name)))
      throw new Error("Operation not permitted");
    this.#allowed = next;
  }

  private async rpc(method: string, params: unknown) {
    const body = JSON.stringify({ jsonrpc: "2.0", id: ++this.#id, method, params });
    const id = randomUUID();
    const timestamp = String(Math.floor(Date.now() / 1000));
    const raw = Buffer.from(body, "utf8");
    const response = await this.#send(this.#url, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(15000),
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "webhook-id": id,
        "webhook-timestamp": timestamp,
        "webhook-signature":
          "v1," + buildWebhookSignature(this.#secret, id, timestamp, raw),
      },
      body,
    });
    const text = await response.text();
    if (Buffer.byteLength(text) > maxResponseBytes) throw new Error("MCP response too large");
    if (!response.ok) throw new Error("MCP request failed");
    let parsed: unknown;
    try {
      parsed = parseBody(text, response.headers.get("content-type") ?? "");
    } catch {
      throw new Error("Invalid MCP response");
    }
    const message = parsed as { result?: unknown; error?: { message?: string } };
    if (message?.error) throw new Error("MCP protocol error");
    return message?.result;
  }

  async initialize() {
    return this.rpc("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "gemini-external-test-client", version: "0.1.0" },
    });
  }

  async listTools(): Promise<McpTool[]> {
    const result = (await this.rpc("tools/list", {})) as { tools?: unknown };
    const tools = z
      .array(
        z.object({
          name: z.string(),
          description: z.string().optional(),
          inputSchema: z.unknown().optional(),
        }),
      )
      .parse(result?.tools ?? []);
    return tools.filter((tool) => this.#allowed.has(tool.name));
  }

  async callTool(name: string, input: unknown): Promise<ToolResult> {
    if (!this.#allowed.has(name)) return { ok: false, error: "Operation not permitted" };
    let args: Record<string, unknown>;
    try {
      if (name === "describe") args = describeInputSchema.parse(input ?? {});
      else if (name === "order_status") args = orderStatusInputSchema.parse(input ?? {});
      else if (name === "deliver") args = deliverInputSchema.parse(input ?? {});
      else {
        z.object({}).strict().parse(input ?? {});
        if (!this.fictionalOrder) return { ok: false, error: "Fictional order unavailable" };
        args = submitOrderInputSchema.parse(this.fictionalOrder);
      }
    } catch {
      return { ok: false, error: "Invalid tool arguments" };
    }
    try {
      const result = (await this.rpc("tools/call", { name, arguments: args })) as {
        isError?: boolean;
        content?: { type?: string; text?: string }[];
        structuredContent?: unknown;
      };
      const text = result?.content?.find((part) => part.type === "text")?.text;
      if (result?.isError) return { ok: false, error: text ?? "Tool returned an error" };
      if (text !== undefined) {
        try {
          return { ok: true, result: JSON.parse(text) };
        } catch {
          return { ok: true, result: text };
        }
      }
      return { ok: true, result: result?.structuredContent ?? null };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : "MCP call failed" };
    }
  }
}

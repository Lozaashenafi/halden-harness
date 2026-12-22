import { AsyncLocalStorage } from "node:async_hooks";
export const operationDeadline = new AsyncLocalStorage<number>();
/**
 * Production MCP client for the Factory world tools.
 *
 * It sends JSON-RPC tools/call requests to world.mcp_url with the role token
 * (factory_token or app_token) in the Authorization header. It supports both
 * JSON and text/event-stream MCP responses and retries transient service
 * outages only. It never logs tokens or request payloads.
 */

/**
 * Accept the documented world view plus common envelope variants. The Factory
 * contract returns { brief, people, virtual_time, phase }, but some deployments
 * wrap the payload under data/result/view or name the list differently. This
 * only relocates an existing people array; it never invents entries.
 */
export function normalizeWorldView(raw: unknown): unknown {
  const isObject = (x: unknown): x is Record<string, unknown> =>
    !!x && typeof x === "object" && !Array.isArray(x);
  if (!isObject(raw)) return raw;
  const alternatives = ["persons", "team", "staff", "personas", "contacts", "people_list"] as const;
  const hasPeople = (o: Record<string, unknown>) =>
    Array.isArray(o.people) || alternatives.some((key) => Array.isArray(o[key]));
  let value: Record<string, unknown> = raw;
  for (const wrapper of ["data", "result", "view", "run", "world"]) {
    if (hasPeople(value)) break;
    const nested = value[wrapper];
    if (isObject(nested)) value = nested;
  }
  if (!Array.isArray(value.people)) {
    for (const key of alternatives) {
      if (Array.isArray(value[key])) {
        value = { ...value, people: value[key] };
        break;
      }
    }
  }
  return value;
}

/**
 * Reduce an ask_person result to { persona_id, reply }. The live service may
 * wrap the reply under data and may name the text reply/answer/response.
 */
export function normalizeAskReply(raw: unknown): { persona_id?: string; reply?: string } {
  const isObject = (x: unknown): x is Record<string, unknown> =>
    !!x && typeof x === "object" && !Array.isArray(x);
  if (typeof raw === "string") return { reply: raw };
  if (!isObject(raw)) return {};
  let value: Record<string, unknown> = raw;
  if (isObject(value.data)) value = value.data;
  const reply =
    typeof value.reply === "string"
      ? value.reply
      : typeof value.answer === "string"
        ? value.answer
        : typeof value.response === "string"
          ? value.response
          : undefined;
  return {
    reply,
    persona_id: typeof value.persona_id === "string" ? value.persona_id : undefined,
  };
}

export class WorldToolError extends Error {
  readonly code: string;

  constructor(code: string, message?: string) {
    super(message && message.length > 0 ? message : code);
    this.name = "WorldToolError";
    this.code = code;
  }
}

export class TemporaryFailure extends WorldToolError {
  constructor(
    code: string,
    readonly retryAfter = 0,
  ) {
    super(code);
  }
}

type JsonRpcResponse = {
  jsonrpc?: string;
  id?: unknown;
  result?: {
    content?: Array<{ type?: string; text?: string }>;
    isError?: boolean;
    [key: string]: unknown;
  };
  error?: { code?: number; message?: string };
};

export type WorldCallOptions = {
  /** Total attempts for transient service_unavailable errors. Default 3. */
  attempts?: number;
  /** Delay between transient retries in milliseconds. Default 50. */
  retryDelayMs?: number;
  timeoutMs?: number;
  deadline?: number;
  sleep?: (ms: number) => Promise<void>;
};

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseJsonRpcResponse(
  text: string,
  contentType: string,
  expectedId: number,
): JsonRpcResponse {
  const trimmed = text.trim();

  if (trimmed.length === 0) {
    throw new WorldToolError("empty_response", "World response body is empty.");
  }

  if (contentType.toLowerCase().includes("text/event-stream")) {
    const messages: JsonRpcResponse[] = [];

    for (const line of trimmed.split(/\r?\n/)) {
      if (!line.startsWith("data:")) {
        continue;
      }

      const data = line.slice("data:".length).trim();
      if (data.length === 0) {
        continue;
      }

      try {
        const parsed = JSON.parse(data) as JsonRpcResponse;
        if (parsed && typeof parsed === "object") {
          messages.push(parsed);
        }
      } catch {
        // Ignore keepalive or non-JSON SSE lines.
      }
    }

    if (messages.length === 0) {
      throw new WorldToolError("invalid_sse_response", "No JSON-RPC message in SSE response.");
    }

    const match = messages.find((message) => message.id === expectedId);
    if (!match) throw new WorldToolError("unexpected_response");
    return match;
  }

  try {
    return JSON.parse(trimmed) as JsonRpcResponse;
  } catch {
    throw new WorldToolError("invalid_json_response", "World response is not valid JSON.");
  }
}

function decode(response: JsonRpcResponse, id: number): unknown {
  if (!response || response.id !== id || response.jsonrpc !== "2.0" || response.error)
    throw new WorldToolError("jsonrpc_error");
  const result = response.result;
  if (
    !result ||
    typeof result !== "object" ||
    (result.isError !== undefined && typeof result.isError !== "boolean")
  )
    throw new WorldToolError("missing_result");
  let value = result.structuredContent;
  if (value === undefined) {
    if (!Array.isArray(result.content)) throw new WorldToolError("invalid_tool_result");
    const part = result.content.find((p) => p?.type === "text");
    try {
      value = JSON.parse(part?.text ?? "");
    } catch {
      throw new WorldToolError(result.isError ? "tool_error" : "invalid_tool_result");
    }
  }
  // Some tools return a bare string reply. Treat it as the result, not an error.
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean")
    return value;
  if (!value || typeof value !== "object") throw new WorldToolError("invalid_tool_result");
  const record = value as Record<string, unknown>;
  if (result.isError || record.ok === false || record.error) {
    const error = record.error;
    const code = typeof error === "string" ? error : (error as { code?: unknown })?.code;
    throw new WorldToolError(
      typeof code === "string" && /^[a-z_]{1,60}$/.test(code) ? code : "tool_error",
    );
  }
  if ("ok" in record && typeof record.ok !== "boolean")
    throw new WorldToolError("invalid_envelope");
  if (record.ok === true && "data" in record) {
    const data = record.data;
    if (typeof data === "string" || typeof data === "number" || typeof data === "boolean")
      return data;
    if (!data || typeof data !== "object") throw new WorldToolError("invalid_data");
    return data;
  }
  return value;
}

export class WorldClient {
  readonly mcpUrl: string;
  readonly token: string;
  private readonly fetchImpl: typeof fetch;
  private nextId = 0;

  constructor(
    mcpUrl: string,
    token: string,
    fetchImpl: typeof fetch = fetch,
    private readonly defaults: WorldCallOptions = {},
  ) {
    if (mcpUrl.trim().length === 0) {
      throw new Error("World MCP URL is required.");
    }
    if (token.trim().length === 0) {
      throw new Error("World token is required.");
    }

    this.mcpUrl = mcpUrl;
    this.token = token;
    this.fetchImpl = fetchImpl;
  }

  async listTools() {
    const tools: unknown[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 10; page++) {
      const result = await this.call<{ tools: unknown[]; nextCursor?: string }>(
        "tools/list",
        cursor ? { cursor } : {},
      );
      if (!Array.isArray(result.tools)) throw new WorldToolError("invalid_tool_list");
      tools.push(...result.tools);
      if (result.nextCursor === undefined) return tools;
      cursor = result.nextCursor;
      if (typeof cursor !== "string" || !cursor) throw new WorldToolError("invalid_cursor");
    }
    throw new WorldToolError("pagination_limit");
  }

  async call<T = unknown>(
    name: string,
    args: Record<string, unknown> = {},
    options: WorldCallOptions = {},
  ): Promise<T> {
    const opts = { ...this.defaults, ...options };
    const deadline = Math.min(
      operationDeadline.getStore() ?? Infinity,
      opts.deadline ?? Infinity,
      Date.now() + 30000,
    );
    const safe =
      name === "tools/list" ||
      !!args.idempotency_key ||
      /^(view|payments_get_order|payments_find_orders|helpdesk_customer_returns|helpdesk_get_ticket)$/.test(
        name,
      );
    const attempts = safe
      ? Math.min(5, Math.max(1, Number.isInteger(opts.attempts) ? opts.attempts! : 3))
      : 1;
    for (let i = 0; ; i++) {
      const remaining = Math.min(deadline - Date.now(), opts.timeoutMs ?? 8000);
      if (!(remaining > 0)) throw new TemporaryFailure("deadline_exceeded");
      const controller = new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const timeout = new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            controller.abort();
            reject(new TemporaryFailure("timeout"));
          }, remaining);
        });
        const value = await Promise.race([timeout, this.callOnce(name, args, controller.signal)]);
        return value as T;
      } catch (error) {
        const transient =
          error instanceof TemporaryFailure ||
          (error instanceof WorldToolError &&
            ["service_unavailable", "rate_limited"].includes(error.code));
        if (!transient || i + 1 >= attempts) throw error;
        const delay = Math.max(
          error instanceof TemporaryFailure ? error.retryAfter : 0,
          Math.ceil((opts.retryDelayMs ?? 50) * 2 ** i * (1 + Math.random())),
        );
        if (Date.now() + delay >= deadline) throw error;
        await (opts.sleep ?? wait)(delay);
      } finally {
        clearTimeout(timer);
      }
    }
  }

  async view<T = unknown>(): Promise<T> {
    return this.call<T>("view", {});
  }

  async askPerson<T = unknown>(personaId: string, question: string): Promise<T> {
    return this.call<T>("ask_person", { persona_id: personaId, question });
  }

  private async callOnce(
    name: string,
    args: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<unknown> {
    this.nextId += 1;
    const requestId = this.nextId;
    const body = JSON.stringify({
      jsonrpc: "2.0",
      id: requestId,
      ...(name === "tools/list"
        ? { method: name, params: args }
        : { method: "tools/call", params: { name, arguments: args } }),
    });

    let response: Response;
    let text: string;
    try {
      response = await this.fetchImpl(this.mcpUrl, {
        method: "POST",
        signal,
        redirect: "error",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
          Authorization: `Bearer ${this.token}`,
        },
        body,
      });
      text = await response.text();
    } catch {
      throw new TemporaryFailure(signal.aborted ? "timeout" : "network_error");
    }
    if (!response.ok) {
      if ([408, 429, 500, 502, 503, 504].includes(response.status)) {
        const raw = response.headers.get("retry-after") ?? "0";
        const delay = Number.isFinite(Number(raw))
          ? Number(raw) * 1000
          : Date.parse(raw) - Date.now();
        throw new TemporaryFailure("http_" + response.status, Number.isFinite(delay) ? delay : 0);
      }
      throw new WorldToolError("http_" + response.status);
    }
    const responseBody = parseJsonRpcResponse(
      text,
      response.headers.get("content-type") ?? "",
      requestId,
    );
    if (name === "tools/list") {
      if (
        responseBody?.jsonrpc !== "2.0" ||
        responseBody.id !== requestId ||
        responseBody.error ||
        !responseBody.result
      )
        throw new WorldToolError("invalid_tool_list");
      return responseBody.result;
    }
    return decode(responseBody, requestId);
  }
}

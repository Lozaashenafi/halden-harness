/**
 * Production MCP client for the Factory world tools.
 *
 * It sends JSON-RPC tools/call requests to world.mcp_url with the role token
 * (factory_token or app_token) in the Authorization header. It supports both
 * JSON and text/event-stream MCP responses and retries transient service
 * outages only. It never logs tokens or request payloads.
 */

export class WorldToolError extends Error {
  readonly code: string;

  constructor(code: string, message?: string) {
    super(message && message.length > 0 ? message : code);
    this.name = "WorldToolError";
    this.code = code;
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
    return match ?? messages[messages.length - 1]!;
  }

  try {
    return JSON.parse(trimmed) as JsonRpcResponse;
  } catch {
    throw new WorldToolError("invalid_json_response", "World response is not valid JSON.");
  }
}

function extractResultText(response: JsonRpcResponse): string {
  if (response.error) {
    throw new WorldToolError(
      "jsonrpc_error",
      `JSON-RPC error ${String(response.error.code ?? "")}: ${response.error.message ?? "unknown"}`,
    );
  }

  const result = response.result;
  if (!result) {
    throw new WorldToolError("missing_result", "World response has no result.");
  }

  const first = result.content?.[0];
  const text = first && first.type === "text" ? first.text : undefined;

  if (result.isError === true) {
    let code = "tool_error";
    let message = typeof text === "string" ? text : code;

    if (typeof text === "string") {
      try {
        const parsed = JSON.parse(text) as { error?: unknown; message?: unknown };
        if (typeof parsed.error === "string" && parsed.error.length > 0) {
          code = parsed.error;
        }
        if (typeof parsed.message === "string" && parsed.message.length > 0) {
          message = parsed.message;
        }
      } catch {
        // Keep the raw text as the message.
      }
    }

    throw new WorldToolError(code, message);
  }

  if (typeof text !== "string") {
    throw new WorldToolError("missing_text_content", "World tool result has no text content.");
  }

  return text;
}

export class WorldClient {
  readonly mcpUrl: string;
  readonly token: string;
  private readonly fetchImpl: typeof fetch;
  private nextId = 0;

  constructor(mcpUrl: string, token: string, fetchImpl: typeof fetch = fetch) {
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

  async call<T = unknown>(
    name: string,
    args: Record<string, unknown> = {},
    options: WorldCallOptions = {},
  ): Promise<T> {
    const attempts = Math.max(1, Math.min(5, options.attempts ?? 3));
    const retryDelayMs = Math.max(0, options.retryDelayMs ?? 50);
    let lastError: unknown;

    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      try {
        return await this.callOnce<T>(name, args);
      } catch (error) {
        lastError = error;
        const transient =
          error instanceof WorldToolError && error.code === "service_unavailable";

        if (!transient || attempt === attempts) {
          throw error;
        }

        await wait(retryDelayMs * attempt);
      }
    }

    throw lastError instanceof Error ? lastError : new Error("World call failed.");
  }

  async view<T = unknown>(): Promise<T> {
    return this.call<T>("view", {});
  }

  async askPerson<T = unknown>(personaId: string, question: string): Promise<T> {
    return this.call<T>("ask_person", { persona_id: personaId, question });
  }

  private async callOnce<T>(name: string, args: Record<string, unknown>): Promise<T> {
    this.nextId += 1;
    const requestId = this.nextId;
    const body = JSON.stringify({
      jsonrpc: "2.0",
      id: requestId,
      method: "tools/call",
      params: { name, arguments: args },
    });

    let response: Response;
    try {
      response = await this.fetchImpl(this.mcpUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
          Authorization: `Bearer ${this.token}`,
        },
        body,
      });
    } catch (error) {
      const reason = error instanceof Error ? error.name : "network error";
      throw new WorldToolError("network_error", `World request failed: ${reason}`);
    }

    const text = await response.text();

    if (!response.ok) {
      let code = "http_error";
      try {
        const parsed = JSON.parse(text) as { error?: unknown };
        if (typeof parsed.error === "string" && parsed.error.length > 0) {
          code = parsed.error;
        }
      } catch {
        // Keep the generic HTTP code.
      }
      throw new WorldToolError(code, `World HTTP ${response.status}`);
    }

    const envelope = parseJsonRpcResponse(
      text,
      response.headers.get("content-type") ?? "",
      requestId,
    );
    const resultText = extractResultText(envelope);

    let parsed: unknown;
    try {
      parsed = JSON.parse(resultText) as unknown;
    } catch {
      throw new WorldToolError("invalid_tool_result", "World tool result is not valid JSON.");
    }

    // Sim Hours wraps successful Factory tool values in a transport
    // envelope: { ok, data, error, grade }. Return the tool's data so
    // callers see the documented view/order/release shapes.
    if (
      parsed &&
      typeof parsed === "object" &&
      !Array.isArray(parsed) &&
      typeof (parsed as Record<string, unknown>).ok === "boolean" &&
      "data" in (parsed as Record<string, unknown>)
    ) {
      const wrapper = parsed as {
        ok: boolean;
        data: unknown;
        error?: unknown;
      };

      if (!wrapper.ok) {
        const failure = wrapper.error;
        const failureRecord =
          failure && typeof failure === "object"
            ? (failure as Record<string, unknown>)
            : undefined;
        const code =
          typeof failureRecord?.code === "string" ? failureRecord.code : "tool_error";
        const message =
          typeof failureRecord?.message === "string"
            ? failureRecord.message
            : typeof failure === "string"
              ? failure
              : "World tool call failed.";
        throw new WorldToolError(code, message);
      }

      return wrapper.data as T;
    }

    return parsed as T;
  }
}

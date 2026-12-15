/**
 * Small MCP Streamable HTTP helpers. The real harness and the fake world both
 * use the official MCP SDK server. These helpers let the simulator send raw
 * JSON-RPC requests so it can control the webhook headers and replay ids.
 */

export class ToolCallError extends Error {
  code: string;
  constructor(code: string, message?: string) {
    super(message ?? code);
    this.name = "ToolCallError";
    this.code = code;
  }
}

export type JsonRpcResponse = {
  jsonrpc?: string;
  id?: unknown;
  result?: {
    content?: Array<{ type: string; text?: string }>;
    isError?: boolean;
    [key: string]: unknown;
  };
  error?: { code: number; message: string };
};

export function toolCallBody(
  name: string,
  args: Record<string, unknown>,
  id: number = 1,
): string {
  return JSON.stringify({
    jsonrpc: "2.0",
    id,
    method: "tools/call",
    params: { name, arguments: args },
  });
}

export function parseMcpResponse(
  text: string,
  contentType: string,
  expectedId?: number,
): JsonRpcResponse {
  const trimmed = text.trim();

  if (trimmed.length === 0) {
    throw new ToolCallError("empty_response", "MCP response body is empty.");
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
        // Ignore non-JSON keepalive lines.
      }
    }

    if (messages.length === 0) {
      throw new ToolCallError("invalid_sse_response", "No JSON-RPC message in SSE response.");
    }

    if (expectedId !== undefined) {
      const match = messages.find((message) => message.id === expectedId);
      if (match) {
        return match;
      }
    }

    return messages[messages.length - 1]!;
  }

  try {
    return JSON.parse(trimmed) as JsonRpcResponse;
  } catch {
    throw new ToolCallError("invalid_json_response", "MCP response is not valid JSON.");
  }
}

export function extractToolResultText(response: JsonRpcResponse): string {
  if (response.error) {
    throw new ToolCallError(
      "jsonrpc_error",
      `${response.error.code}: ${response.error.message}`,
    );
  }

  const result = response.result;

  if (!result) {
    throw new ToolCallError("missing_result", "MCP response has no result.");
  }

  const first = result.content?.[0];
  const text = first && first.type === "text" ? first.text : undefined;

  if (result.isError === true) {
    let code = "tool_error";

    if (typeof text === "string") {
      try {
        const parsed = JSON.parse(text) as { error?: string };
        if (typeof parsed.error === "string") {
          code = parsed.error;
        }
      } catch {
        // Keep generic code.
      }
    }

    throw new ToolCallError(code, typeof text === "string" ? text : code);
  }

  if (typeof text !== "string") {
    throw new ToolCallError("missing_text_content", "MCP tool result has no text content.");
  }

  return text;
}

export async function postJsonRpc(
  url: string,
  body: string,
  headers: Record<string, string>,
): Promise<{ status: number; text: string; contentType: string; headers: Headers }> {
  const response = await fetch(url, {
    method: "POST",
    headers,
    body,
  });

  const text = await response.text();
  return {
    status: response.status,
    text,
    contentType: response.headers.get("content-type") ?? "",
    headers: response.headers,
  };
}

import http, { type IncomingMessage, type ServerResponse } from "node:http";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { HARNESS_NAME, HARNESS_VERSION } from "./contract/tools.js";
import { createHarnessMcpServer } from "./services/mcp-server.js";

export type ServerConfig = {
  host: string;
  port: number;
  mcpPath: string;
};

const MAX_BODY_BYTES = 1024 * 1024;

class HttpError extends Error {
  status: number;
  code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function sendJson(
  res: ServerResponse,
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): void {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": String(Buffer.byteLength(text)),
    ...headers,
  });
  res.end(text);
}

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;

  for await (const chunk of req) {
    const buffer = typeof chunk === "string" ? Buffer.from(chunk) : (chunk as Buffer);
    size += buffer.length;

    if (size > MAX_BODY_BYTES) {
      throw new HttpError(413, "payload_too_large", "Request body is too large.");
    }

    chunks.push(buffer);
  }

  const raw = Buffer.concat(chunks).toString("utf8").trim();

  if (raw.length === 0) {
    throw new HttpError(400, "invalid_json", "Request body must be valid JSON.");
  }

  try {
    return JSON.parse(raw) as unknown;
  } catch {
    throw new HttpError(400, "invalid_json", "Request body must be valid JSON.");
  }
}

async function handleMcpRequest(
  req: IncomingMessage,
  res: ServerResponse,
  parsedBody: unknown,
): Promise<void> {
  const server = createHarnessMcpServer();
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
  });

  res.on("close", () => {
    void transport.close();
    void server.close();
  });

  await server.connect(transport);
  await transport.handleRequest(req, res, parsedBody);
}

async function handleRequest(
  req: IncomingMessage,
  res: ServerResponse,
  config: ServerConfig,
): Promise<void> {
  const url = new URL(req.url ?? "/", "http://localhost");
  const pathname = url.pathname;

  if (pathname === "/health" && req.method === "GET") {
    sendJson(res, 200, {
      status: "ok",
      name: HARNESS_NAME,
      version: HARNESS_VERSION,
    });
    return;
  }

  if (pathname === config.mcpPath) {
    if (req.method !== "POST") {
      sendJson(
        res,
        405,
        { error: "Method not allowed. This MCP endpoint accepts POST only." },
        { Allow: "POST" },
      );
      return;
    }

    const contentType = (req.headers["content-type"] ?? "").toLowerCase();
    if (!contentType.includes("application/json")) {
      throw new HttpError(
        415,
        "unsupported_media_type",
        "Content-Type must be application/json.",
      );
    }

    const parsedBody = await readJsonBody(req);
    await handleMcpRequest(req, res, parsedBody);
    return;
  }

  sendJson(res, 404, { error: "Not found" });
}

export function createHttpServer(config: ServerConfig): http.Server {
  return http.createServer((req, res) => {
    handleRequest(req, res, config).catch((error: unknown) => {
      if (res.headersSent) {
        res.end();
        return;
      }

      if (error instanceof HttpError) {
        const url = new URL(req.url ?? "/", "http://localhost");

        if (url.pathname === config.mcpPath && error.code === "invalid_json") {
          sendJson(res, error.status, {
            jsonrpc: "2.0",
            id: null,
            error: { code: -32700, message: "Parse error" },
          });
          return;
        }

        sendJson(res, error.status, { error: error.code });
        return;
      }

      // Log only the message. Do not send internal details to the client.
      console.error(
        "Request failed:",
        error instanceof Error ? error.message : "unknown error",
      );
      sendJson(res, 500, { error: "Internal server error" });
    });
  });
}

export function readConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const host = env.HOST?.trim() || "127.0.0.1";
  const portText = env.PORT?.trim() || "3000";
  const port = Number(portText);

  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error("PORT must be an integer between 0 and 65535.");
  }

  const mcpPath = env.MCP_PATH?.trim() || "/mcp";

  if (!mcpPath.startsWith("/")) {
    throw new Error("MCP_PATH must start with '/'.");
  }

  return { host, port, mcpPath };
}

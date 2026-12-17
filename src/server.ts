import {
  createProductionRuntime,
  storageRoot,
  type ProductionRuntime,
} from "./core/production-runtime.js";
import path from "node:path";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { checkWebhookSignature, decodeSigningSecret, getWebhookId } from "./auth.js";
import { HARNESS_NAME, HARNESS_VERSION } from "./contract/tools.js";
import { DeliveryManager } from "./core/delivery-handler.js";
import { OrderManager } from "./core/order-manager.js";
import { WebhookIdempotencyStore, type CachedWebhookResponse } from "./core/webhook-idempotency.js";
import { createHarnessMcpServer } from "./services/mcp-server.js";

export type ServerConfig = {
  host: string;
  port: number;
  mcpPath: string;
  signingSecret: string;
  maxSignatureAgeSeconds: number;
  ordersDir?: string;
  runtime?: ProductionRuntime;
  orderManager?: OrderManager;
  deliveryManager?: DeliveryManager;
  webhookIdempotencyStore?: WebhookIdempotencyStore;
};

const MAX_BODY_BYTES = 1024 * 1024;
const DEFAULT_MAX_SIGNATURE_AGE_SECONDS = 300;

class HttpError extends Error {
  status: number;
  code: string;
  header?: string;

  constructor(status: number, code: string, message: string, header?: string) {
    super(message);
    this.status = status;
    this.code = code;
    this.header = header;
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

async function readRawBody(req: IncomingMessage): Promise<Buffer> {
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

  return Buffer.concat(chunks);
}

function parseJsonBody(rawBody: Buffer): unknown {
  const text = rawBody.toString("utf8");

  if (text.trim().length === 0) {
    throw new HttpError(400, "invalid_json", "Request body must be valid JSON.");
  }

  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new HttpError(400, "invalid_json", "Request body must be valid JSON.");
  }
}

type ResponseCapture = {
  finished: Promise<CachedWebhookResponse | undefined>;
};

/**
 * Record the response bytes and status while the MCP transport writes them.
 * The captured response is replayed for a repeated webhook-id.
 */
function captureResponse(res: ServerResponse): ResponseCapture {
  const chunks: Buffer[] = [];
  const originalWrite = res.write;
  const originalEnd = res.end;
  let ending = false;
  let capturedContentType: string | undefined;

  const rememberContentType = (): void => {
    if (capturedContentType !== undefined) {
      return;
    }
    const value = res.getHeader("content-type");
    if (typeof value === "string") {
      capturedContentType = value;
    }
  };

  const collect = (chunk: unknown, encoding?: unknown): void => {
    if (typeof chunk === "string") {
      const enc = typeof encoding === "string" ? (encoding as BufferEncoding) : "utf8";
      chunks.push(Buffer.from(chunk, enc));
      return;
    }

    if (Buffer.isBuffer(chunk)) {
      chunks.push(Buffer.from(chunk));
      return;
    }

    if (chunk instanceof Uint8Array) {
      chunks.push(Buffer.from(chunk));
    }
  };

  res.write = function (this: ServerResponse, ...args: unknown[]) {
    // Node may call write from inside end(). Do not record the same bytes twice.
    rememberContentType();
    if (!ending) {
      collect(args[0], args[1]);
    }
    return (originalWrite as (...inner: unknown[]) => boolean).apply(this, args);
  } as ServerResponse["write"];

  res.end = function (this: ServerResponse, ...args: unknown[]) {
    ending = true;
    rememberContentType();
    if (typeof args[0] !== "function") {
      collect(args[0], args[1]);
    }
    return (originalEnd as (...inner: unknown[]) => ServerResponse).apply(this, args);
  } as ServerResponse["end"];

  const finished = new Promise<CachedWebhookResponse | undefined>((resolve) => {
    let done = false;

    const finish = (): void => {
      if (done) {
        return;
      }

      done = true;
      const contentType = capturedContentType ?? res.getHeader("content-type");
      const headers: Record<string, string> = {};

      if (typeof contentType === "string") {
        headers["content-type"] = contentType;
      }

      resolve({
        status: res.statusCode,
        headers,
        bodyBase64: Buffer.concat(chunks).toString("base64"),
      });
    };

    const close = (): void => {
      if (done || res.writableFinished) {
        return;
      }

      done = true;
      resolve(undefined);
    };

    res.once("finish", finish);
    res.once("close", close);
  });

  return { finished };
}

function sendCachedResponse(res: ServerResponse, cached: CachedWebhookResponse): void {
  const body = Buffer.from(cached.bodyBase64, "base64");
  const headers: Record<string, string> = { ...cached.headers };

  if (!headers["content-type"]) {
    const start = body.subarray(0, 32).toString("utf8");
    headers["content-type"] = /^(event:|data:)/.test(start)
      ? "text/event-stream"
      : "application/json; charset=utf-8";
  }

  headers["content-length"] = String(body.length);
  res.writeHead(cached.status, headers);
  res.end(body);
}

async function handleMcpRequest(
  req: IncomingMessage,
  res: ServerResponse,
  parsedBody: unknown,
  orderManager: Pick<OrderManager, "submitOrder" | "getOrderStatus">,
  deliveryManager: Pick<DeliveryManager, "deliver">,
): Promise<void> {
  const server = createHarnessMcpServer(orderManager, deliveryManager);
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

async function handleAuthenticatedMcpRequest(
  req: IncomingMessage,
  res: ServerResponse,
  rawBody: Buffer,
  orderManager: Pick<OrderManager, "submitOrder" | "getOrderStatus">,
  deliveryManager: Pick<DeliveryManager, "deliver">,
  idempotencyStore: WebhookIdempotencyStore,
  runtime?: ProductionRuntime,
): Promise<void> {
  const webhookId = getWebhookId(req.headers);

  if (!webhookId) {
    throw new HttpError(401, "missing_webhook_id", "Authentication failed.");
  }

  const parsedBody = parseJsonBody(rawBody);
  const params = (parsedBody as { params?: { name?: string; arguments?: { run_id?: unknown } } })
    ?.params;
  const scope =
    params?.name === "submit_order" ? params.arguments?.run_id : runtime?.active()?.b.run;
  const replayId = runtime ? JSON.stringify(["http", scope, webhookId]) : webhookId;
  for (;;) {
    const claim = idempotencyStore.claim(replayId);

    if (claim.type === "cached") {
      sendCachedResponse(res, claim.response);
      return;
    }

    if (claim.type === "inflight") {
      const response = await claim.promise;

      if (response) {
        sendCachedResponse(res, response);
        return;
      }

      continue;
    }

    const capture = captureResponse(res);

    try {
      await handleMcpRequest(req, res, parsedBody, orderManager, deliveryManager);
      const captured = await capture.finished;

      if (captured && captured.status < 500) {
        claim.complete(captured);
      } else {
        claim.release();
      }
    } catch (error) {
      claim.release();
      throw error;
    }

    return;
  }
}

async function handleRequest(
  req: IncomingMessage,
  res: ServerResponse,
  config: ServerConfig,
  orderManager: Pick<OrderManager, "submitOrder" | "getOrderStatus">,
  deliveryManager: Pick<DeliveryManager, "deliver">,
  idempotencyStore: WebhookIdempotencyStore,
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

  if (pathname === "/webhooks" && req.method === "POST" && config.runtime) {
    const ctx = config.runtime.active();
    const secret = ctx?.orders.getWorldForProduct(ctx.b.product)?.webhook_secret;
    const raw = await readRawBody(req);
    if (
      !ctx ||
      !secret ||
      checkWebhookSignature(req.headers, raw, {
        signingSecret: secret,
        maxSignatureAgeSeconds: config.maxSignatureAgeSeconds,
      })
    )
      throw new HttpError(401, "unauthorized", "Authentication failed.");
    const body = parseJsonBody(raw) as { type?: string; data?: unknown; run_id?: string };
    if (
      (body.run_id !== undefined && body.run_id !== ctx.b.run) ||
      !config.runtime.uniqueWebhookSecret(secret)
    )
      throw new HttpError(409, "unbound", "Ambiguous webhook binding.");
    const result = await config.runtime.handleWebhook({
      runId: ctx.b.run,
      webhookId: getWebhookId(req.headers),
      type: body.type,
      data: body.data,
    });
    sendJson(res, 200, result);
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
      throw new HttpError(415, "unsupported_media_type", "Content-Type must be application/json.");
    }

    const rawBody = await readRawBody(req);
    const signatureFailure = checkWebhookSignature(req.headers, rawBody, {
      signingSecret: config.signingSecret,
      maxSignatureAgeSeconds: config.maxSignatureAgeSeconds,
    });

    if (signatureFailure) {
      throw new HttpError(signatureFailure.status, signatureFailure.code, "Authentication failed.");
    }

    await handleAuthenticatedMcpRequest(
      req,
      res,
      rawBody,
      orderManager,
      deliveryManager,
      idempotencyStore,
      config.runtime,
    );
    return;
  }

  sendJson(res, 404, { error: "Not found" });
}

export function createHttpServer(config: ServerConfig): http.Server {
  const storageDir = config.ordersDir ?? storageRoot();
  const runtime =
    config.runtime ??
    (!config.orderManager && !config.deliveryManager
      ? createProductionRuntime({ storageDir })
      : undefined);
  config = { ...config, runtime };
  const orderManager =
    config.orderManager ?? runtime?.orderManager ?? new OrderManager({ storageDir });
  const deliveryManager =
    config.deliveryManager ?? runtime?.deliveryManager ?? new DeliveryManager({ storageDir });
  const idempotencyStore =
    config.webhookIdempotencyStore ??
    new WebhookIdempotencyStore({
      storageDir: runtime ? path.join(storageDir, "runtime-v1") : storageDir,
    });

  return http.createServer((req, res) => {
    handleRequest(req, res, config, orderManager, deliveryManager, idempotencyStore).catch(
      (error: unknown) => {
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

          sendJson(
            res,
            error.status,
            { error: error.code },
            error.header ? { "WWW-Authenticate": error.header } : {},
          );
          return;
        }

        // Log only the error class name. Do not log headers, bodies, or secrets.
        console.error("Request failed:", error instanceof Error ? error.name : "unknown error");
        sendJson(res, 500, { error: "Internal server error" });
      },
    );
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

  // Sim Hours shows this secret once as whsec_... at registration.
  const signingSecret = env.REGISTRATION_SECRET?.trim() ?? "";

  if (signingSecret.length === 0) {
    throw new Error("REGISTRATION_SECRET must be set.");
  }

  decodeSigningSecret(signingSecret);

  const ageText =
    env.SIGNATURE_MAX_AGE_SECONDS?.trim() || String(DEFAULT_MAX_SIGNATURE_AGE_SECONDS);
  const maxSignatureAgeSeconds = Number(ageText);

  if (
    !Number.isInteger(maxSignatureAgeSeconds) ||
    maxSignatureAgeSeconds <= 0 ||
    maxSignatureAgeSeconds > 300
  ) {
    throw new Error("SIGNATURE_MAX_AGE_SECONDS must be an integer from 1 to 300.");
  }

  const ordersDir = storageRoot(env);

  return {
    host,
    port,
    mcpPath,
    signingSecret,
    maxSignatureAgeSeconds,
    ordersDir,
  };
}

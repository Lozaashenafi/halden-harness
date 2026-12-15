import { randomUUID } from "node:crypto";
import { z } from "zod";
import { buildWebhookSignature } from "../src/auth.js";
import {
  deliverInputSchema,
  describeInputSchema,
  orderStatusInputSchema,
  submitOrderInputSchema,
} from "../src/contract/tools.js";
import {
  ToolCallError,
  extractToolResultText,
  parseMcpResponse,
  postJsonRpc,
  toolCallBody,
} from "./mcp-http.js";

/** Contract v1 response schemas used by the fake Sim Hours factory driver. */
export const describeOutputSchema = z
  .object({
    contract_version: z.literal("1"),
    name: z.string().min(1),
    version: z.string().min(1),
    repo_url: z.string().optional(),
    harnesses: z.array(z.string()).optional(),
    models: z.array(z.string()).optional(),
  })
  .strict();

export const submitOrderOutputSchema = z
  .object({
    accepted: z.boolean(),
    product_id: z.string().min(1).optional(),
    message: z.string().optional(),
  })
  .strict();

export const orderStatusOutputSchema = z
  .object({
    state: z.enum(["queued", "discovering", "building", "testing", "deploying", "live", "failed"]),
    stage: z.string().optional(),
    note: z.string().optional(),
    release: z.string().optional(),
  })
  .strict();

export const deliverOutputSchema = z
  .object({
    request_id: z.string().min(1),
    status: z.enum(["handled", "deferred", "rejected"]),
    served_by_version: z.string().optional(),
    summary: z.string().max(2000).optional(),
  })
  .strict();

const INPUT_SCHEMAS: Record<string, z.ZodType> = {
  describe: describeInputSchema,
  submit_order: submitOrderInputSchema,
  order_status: orderStatusInputSchema,
  deliver: deliverInputSchema,
};

const OUTPUT_SCHEMAS: Record<string, z.ZodType> = {
  describe: describeOutputSchema,
  submit_order: submitOrderOutputSchema,
  order_status: orderStatusOutputSchema,
  deliver: deliverOutputSchema,
};

const DEFAULT_DEADLINES_MS: Record<string, number> = {
  describe: 5000,
  submit_order: 10000,
  order_status: 5000,
  deliver: 60000,
};

export type ToolCallOptions = {
  webhookId?: string;
  timestamp?: number;
  secret?: string;
  deadlineMs?: number;
  validateInput?: boolean;
  validateOutput?: boolean;
};

export type ToolCallResult<T = Record<string, unknown>> = {
  data: T;
  ms: number;
  status: number;
  text: string;
  webhookId: string;
  deadlineMs: number;
};

export type RawPostResult = {
  status: number;
  text: string;
  contentType: string;
  ms: number;
  headers: Headers;
};

export type ResponseMetric = {
  tool: string;
  ms: number;
  deadlineMs: number;
  ok: boolean;
  webhookId: string;
};

export type FakeFactoryOptions = {
  harnessUrl: string;
  signingSecret: string;
  maxSignatureAgeSeconds?: number;
};

/**
 * Sim Hours factory driver and contract checker.
 *
 * The harness is the MCP server. This class is the simulated Sim Hours side
 * that signs requests, sends the Factory v1 tools and checks the answers.
 */
export class FakeFactory {
  readonly harnessUrl: string;
  readonly signingSecret: string;
  readonly maxSignatureAgeSeconds: number;
  responseMetrics: ResponseMetric[] = [];
  contractValidationFailures: string[] = [];
  webhookIdUseCounts: Record<string, number> = {};
  private requestCounter = 0;
  private webhookCounter = 0;
  private readonly instanceId = randomUUID().slice(0, 8);

  constructor(options: FakeFactoryOptions) {
    this.harnessUrl = options.harnessUrl;
    this.signingSecret = options.signingSecret;
    this.maxSignatureAgeSeconds = options.maxSignatureAgeSeconds ?? 300;
  }

  nextWebhookId(): string {
    this.webhookCounter += 1;
    // Each factory process has its own ids, like a new Sim Hours run.
    return `wh-sim-${this.instanceId}-${this.webhookCounter}`;
  }

  signedHeaders(
    body: string,
    options: { webhookId?: string; timestamp?: number; secret?: string } = {},
  ): Record<string, string> {
    const timestamp = String(options.timestamp ?? Math.floor(Date.now() / 1000));
    const webhookId = options.webhookId ?? this.nextWebhookId();
    const secret = options.secret ?? this.signingSecret;
    const seen = (this.webhookIdUseCounts[webhookId] ?? 0) + 1;
    this.webhookIdUseCounts[webhookId] = seen;

    return {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "webhook-id": webhookId,
      "webhook-timestamp": timestamp,
      "webhook-signature": `v1,${buildWebhookSignature(
        secret,
        webhookId,
        timestamp,
        Buffer.from(body, "utf8"),
      )}`,
    };
  }

  /** Send a raw JSON-RPC body with custom headers. */
  async postRaw(
    body: string,
    options: { webhookId?: string; timestamp?: number; secret?: string; noAuth?: boolean } = {},
  ): Promise<RawPostResult> {
    const started = Date.now();
    const headers = options.noAuth
      ? {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
        }
      : this.signedHeaders(body, options);
    const response = await postJsonRpc(this.harnessUrl, body, headers);
    return {
      status: response.status,
      text: response.text,
      contentType: response.contentType,
      ms: Date.now() - started,
      headers: response.headers,
    };
  }

  async callTool<T = Record<string, unknown>>(
    name: string,
    args: Record<string, unknown>,
    options: ToolCallOptions = {},
  ): Promise<ToolCallResult<T>> {
    const inputSchema = INPUT_SCHEMAS[name];

    if (options.validateInput !== false && inputSchema) {
      const parsed = inputSchema.safeParse(args);
      if (!parsed.success) {
        const message = `${name} input failed contract schema: ${parsed.error.issues
          .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
          .join("; ")}`;
        this.contractValidationFailures.push(message);
        throw new ToolCallError("contract_input_mismatch", message);
      }
    }

    this.requestCounter += 1;
    const requestId = this.requestCounter;
    const body = toolCallBody(name, args, requestId);
    const webhookId = options.webhookId ?? this.nextWebhookId();
    const started = Date.now();
    const response = await postJsonRpc(
      this.harnessUrl,
      body,
      this.signedHeaders(body, {
        webhookId,
        timestamp: options.timestamp,
        secret: options.secret,
      }),
    );
    const ms = Date.now() - started;
    const deadlineMs = options.deadlineMs ?? DEFAULT_DEADLINES_MS[name] ?? 60000;

    if (response.status !== 200) {
      let code = "http_error";
      try {
        const parsed = JSON.parse(response.text) as { error?: string };
        if (parsed.error) code = parsed.error;
      } catch {
        // Ignore parse failure.
      }
      this.responseMetrics.push({ tool: name, ms, deadlineMs, ok: false, webhookId });
      throw new ToolCallError(code, `Harness returned HTTP ${response.status}`);
    }

    const envelope = parseMcpResponse(response.text, response.contentType, requestId);
    const text = extractToolResultText(envelope);
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch {
      this.contractValidationFailures.push(`${name} output is not valid JSON.`);
      throw new ToolCallError("contract_output_mismatch", `${name} output is not valid JSON.`);
    }

    if (options.validateOutput !== false) {
      const outputSchema = OUTPUT_SCHEMAS[name];
      if (outputSchema) {
        const parsed = outputSchema.safeParse(data);
        if (!parsed.success) {
          const message = `${name} output failed contract schema: ${parsed.error.issues
            .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
            .join("; ")}`;
          this.contractValidationFailures.push(message);
          throw new ToolCallError("contract_output_mismatch", message);
        }
      }
    }

    this.responseMetrics.push({ tool: name, ms, deadlineMs, ok: true, webhookId });
    return {
      data: data as T,
      ms,
      status: response.status,
      text,
      webhookId,
      deadlineMs,
    };
  }
}

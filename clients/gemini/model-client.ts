import { z } from "zod";
import { HarnessMcpAdapter, type McpTool, type ToolResult } from "./mcp-client.js";

export type GeminiStep = {
  call: { name: string; args: unknown };
  result: ToolResult;
};

export type GeminiReport = {
  client: "gemini-external-test-client";
  model: string;
  enabled: true;
  requests: number;
  maxRequests: number;
  discoveredTools: string[];
  completed: boolean;
  quotaExceeded: boolean;
  finalText?: string;
  errors: string[];
  steps: GeminiStep[];
  usage: unknown[];
};

const endpoint = "https://generativelanguage.googleapis.com/v1beta/models/";
const system = [
  "You are an external consumer test client for a delivery harness.",
  "Use only the provided function calls with fictional test data.",
  "You have no credentials and no privileged host operations. Never ask for secrets or attempt to publish, package, examine or deploy.",
  "After the requested sequence is done, reply with a short plain-text test summary.",
].join(" ");

const functionCallSchema = z.object({ name: z.string(), args: z.unknown().optional() });
const partSchema = z.object({
  text: z.string().optional(),
  functionCall: functionCallSchema.optional(),
  // Gemini requires this opaque value to be echoed with the model turn that
  // contains a function call. Preserve it when replaying the turn.
  thoughtSignature: z.string().optional(),
});
const responseSchema = z.object({
  candidates: z
    .array(z.object({ content: z.object({ role: z.string().optional(), parts: z.array(partSchema) }) }))
    .optional(),
  usageMetadata: z.unknown().optional(),
});

function sanitizeSchema(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sanitizeSchema);
  if (!value || typeof value !== "object") return value;
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    if (["$schema", "additionalProperties", "default"].includes(key)) continue;
    if (key === "type" && typeof item === "string") {
      out[key] = item.toUpperCase();
      continue;
    }
    out[key] = sanitizeSchema(item);
  }
  return out;
}

function declaration(tool: McpTool) {
  if (tool.name === "submit_order")
    return {
      name: tool.name,
      description: "Submit the one pre-bound fictional Factory-style new_product order. No arguments are accepted; the trusted adapter supplies all order fields.",
      parameters: {
        type: "OBJECT",
        properties: {},
      },
    };
  if (tool.name === "deliver")
    return {
      name: tool.name,
      description:
        "Send a fictional Cedar Library copy.request delivery. Use only the documented library fields.",
      parameters: {
        type: "OBJECT",
        properties: {
          product_id: { type: "STRING" },
          request_id: { type: "STRING" },
          kind: { type: "STRING", enum: ["copy.request"] },
          virtual_now: { type: "STRING" },
          payload: {
            type: "OBJECT",
            properties: {
              isbn: { type: "STRING" },
              reservation: { type: "STRING" },
              stock: { type: "INTEGER" },
            },
            required: ["isbn", "reservation", "stock"],
          },
        },
        required: ["product_id", "request_id", "kind", "virtual_now", "payload"],
      },
    };
  return {
    name: tool.name,
    description: tool.description ?? tool.name,
    parameters: sanitizeSchema(tool.inputSchema ?? { type: "object", properties: {} }),
  };
}

export class GeminiClient {
  #requestsUsed = 0;
  constructor(
    private settings: { apiKey: string; model: string; maxRequests: number },
    private adapter: HarnessMcpAdapter,
    private send: typeof fetch = fetch,
  ) {
    if (!settings.apiKey.trim() || /\s/.test(settings.apiKey))
      throw new Error("Gemini API key unavailable");
    if (!settings.model.trim()) throw new Error("Gemini model unavailable");
    if (
      !Number.isSafeInteger(settings.maxRequests) ||
      settings.maxRequests < 1 ||
      settings.maxRequests > 50
    )
      throw new Error("Gemini request limit unavailable");
  }

  async run(instruction: string): Promise<GeminiReport> {
    const report: GeminiReport = {
      client: "gemini-external-test-client",
      model: this.settings.model,
      enabled: true,
      requests: 0,
      maxRequests: this.settings.maxRequests,
      discoveredTools: [],
      completed: false,
      quotaExceeded: false,
      errors: [],
      steps: [],
      usage: [],
    };
    let contents: { role: string; parts: unknown[] }[] = [
      { role: "user", parts: [{ text: instruction }] },
    ];
    try {
      await this.adapter.initialize();
    } catch {
      report.errors.push("MCP initialization failed");
      return report;
    }
    let tools: McpTool[];
    try {
      tools = await this.adapter.listTools();
    } catch {
      report.errors.push("MCP tool discovery failed");
      return report;
    }
    report.discoveredTools = tools.map((tool) => tool.name);
    if (!tools.length) {
      report.errors.push("No permitted MCP tools discovered");
      return report;
    }
    const functionDeclarations = tools.map(declaration);
    const url =
      endpoint + encodeURIComponent(this.settings.model) + ":generateContent";
    while (this.#requestsUsed < this.settings.maxRequests) {
      this.#requestsUsed++;
      report.requests++;
      let response: Response;
      try {
        response = await this.send(url, {
          method: "POST",
          redirect: "error",
          signal: AbortSignal.timeout(30000),
          headers: {
            "content-type": "application/json",
            "x-goog-api-key": this.settings.apiKey,
          },
          body: JSON.stringify({
            contents,
            systemInstruction: { parts: [{ text: system }] },
            tools: [{ functionDeclarations }],
            generationConfig: { temperature: 0, maxOutputTokens: 1024 },
          }),
        });
      } catch {
        report.errors.push("Gemini transport request failed");
        break;
      }
      if (!response.ok) {
        if (response.status === 429) report.quotaExceeded = true;
        let diagnostic = "";
        try {
          const body = await response.json();
          const message = (body as { error?: { message?: unknown; status?: unknown } })?.error;
          const raw = typeof message?.message === "string" ? message.message : "";
          const status = typeof message?.status === "string" ? message.status : "";
          diagnostic = [status, raw]
            .filter(Boolean)
            .join(": ")
            .replaceAll(this.settings.apiKey, "[redacted]")
            .replace(/\b(?:AIza[0-9A-Za-z_-]{16,}|sk-ant-[A-Za-z0-9_-]{16,}|github_pat_[A-Za-z0-9_]{16,}|gh[pousr]_[A-Za-z0-9]{16,})\b/g, "[redacted]")
            .slice(0, 300);
        } catch {
          /* retain only the HTTP status */
        }
        report.errors.push(
          response.status === 429
            ? "Gemini quota or rate limit reached; no paid fallback attempted (HTTP 429)" +
                (diagnostic ? ": " + diagnostic : "")
            : "Gemini API request failed (HTTP " + response.status + ")" +
                (diagnostic ? ": " + diagnostic : ""),
        );
        break;
      }
      let parsed: z.infer<typeof responseSchema>;
      try {
        parsed = responseSchema.parse(await response.json());
      } catch {
        report.errors.push("Invalid Gemini API response");
        break;
      }
      if (parsed.usageMetadata !== undefined) report.usage.push(parsed.usageMetadata);
      const candidate = parsed.candidates?.[0];
      if (!candidate) {
        report.errors.push("Gemini returned no candidate");
        break;
      }
      const calls = candidate.content.parts.flatMap((part) =>
        part.functionCall ? [part.functionCall] : [],
      );
      const text = candidate.content.parts
        .map((part) => part.text ?? "")
        .join("")
        .trim();
      if (!calls.length) {
        report.finalText = text;
        report.completed = true;
        break;
      }
      contents.push({ role: "model", parts: candidate.content.parts });
      const responses: unknown[] = [];
      for (const call of calls) {
        const args = call.args ?? {};
        const result = await this.adapter.callTool(call.name, args);
        report.steps.push({ call: { name: call.name, args }, result });
        responses.push({
          functionResponse: {
            name: call.name,
            response: result.ok
              ? typeof result.result === "object" && result.result !== null
                ? { result: result.result }
                : { result: { value: result.result } }
              : { error: result.error },
          },
        });
      }
      contents.push({ role: "user", parts: responses });
    }
    if (!report.completed && report.errors.length === 0)
      report.errors.push("Gemini request limit reached");
    return report;
  }
}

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
    out[key] = sanitizeSchema(item);
  }
  return out;
}

function declaration(tool: McpTool) {
  if (tool.name === "submit_order")
    return {
      name: tool.name,
      description: "Submit a fictional Factory-style new_product order. The trusted local adapter supplies the fictional world binding.",
      parameters: {
        type: "object",
        properties: {
          order_id: { type: "string" },
          request_text: { type: "string" },
        },
      },
    };
  return {
    name: tool.name,
    description: tool.description ?? tool.name,
    parameters: sanitizeSchema(tool.inputSchema ?? { type: "object", properties: {} }),
  };
}

export class GeminiClient {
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
    while (report.requests < this.settings.maxRequests) {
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
        report.errors.push(
          response.status === 429
            ? "Gemini quota or rate limit reached; no paid fallback attempted"
            : "Gemini API request failed",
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

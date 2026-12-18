import { z } from "zod";
import { HarnessMcpAdapter, type McpTool, type ToolResult } from "../gemini/mcp-client.js";

export type OpenRouterStep = { call: { name: string; args: unknown }; result: ToolResult };
export type OpenRouterReport = {
  client: "openrouter-external-test-client";
  model: string;
  enabled: true;
  requests: number;
  maxRequests: number;
  discoveredTools: string[];
  completed: boolean;
  quotaExceeded: boolean;
  finalText?: string;
  errors: string[];
  steps: OpenRouterStep[];
  usage: unknown[];
};

const endpoint = "https://openrouter.ai/api/v1/chat/completions";
const system = [
  "You are an external consumer test client for a delivery harness.",
  "Use only the provided function calls with fictional test data.",
  "You have no credentials and no privileged host operations. Never ask for secrets or attempt to publish, package, examine or deploy.",
  "After the requested sequence is done, reply with a short plain-text test summary.",
].join(" ");

const openAiType: Record<string, string> = {
  string: "string", number: "number", integer: "integer", boolean: "boolean", object: "object", array: "array",
};
function normalizeSchema(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(normalizeSchema);
  if (!value || typeof value !== "object") return value;
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    if (["$schema", "additionalProperties", "default"].includes(key)) continue;
    if (key === "type" && typeof item === "string") {
      out[key] = openAiType[item.toLowerCase()] ?? item.toLowerCase();
    } else if (key === "$ref" || key === "definitions" || key === "$defs") {
      // Do not silently strip references. An unsupported schema is not safe to expose.
      throw new Error("Unsupported MCP tool schema for external client");
    } else out[key] = normalizeSchema(item);
  }
  return out;
}

function declaration(tool: McpTool) {
  if (tool.name === "submit_order")
    return {
      type: "function",
      function: {
        name: tool.name,
        description: "Submit the one pre-bound fictional Factory-style order. No arguments are accepted; the trusted adapter supplies the fields.",
        parameters: { type: "object", properties: {}, additionalProperties: false },
      },
    };
  if (tool.name === "deliver")
    return {
      type: "function",
      function: {
        name: tool.name,
        description: "Send a fictional Cedar Library copy.request delivery using the documented fields.",
        parameters: {
          type: "object",
          properties: {
            product_id: { type: "string" }, request_id: { type: "string" },
            kind: { type: "string", enum: ["copy.request"] }, virtual_now: { type: "string" },
            payload: { type: "object", properties: { isbn: { type: "string" }, reservation: { type: "string" }, stock: { type: "integer" } }, required: ["isbn", "reservation", "stock"], additionalProperties: false },
          },
          required: ["product_id", "request_id", "kind", "virtual_now", "payload"],
          additionalProperties: false,
        },
      },
    };
  return {
    type: "function",
    function: {
      name: tool.name,
      description: tool.description ?? tool.name,
      parameters: normalizeSchema(tool.inputSchema ?? { type: "object", properties: {} }),
    },
  };
}

const responseSchema = z.object({
  choices: z.array(z.object({ message: z.object({ content: z.union([z.string(), z.null()]).optional(), tool_calls: z.array(z.object({ id: z.string(), type: z.literal("function"), function: z.object({ name: z.string(), arguments: z.string() }) })).optional() }), finish_reason: z.string().nullable().optional() })).optional(),
  usage: z.unknown().optional(),
});

export class OpenRouterClient {
  #requestsUsed = 0;
  constructor(
    private settings: { apiKey: string; model: string; maxRequests: number },
    private adapter: HarnessMcpAdapter,
    private send: typeof fetch = fetch,
  ) {
    if (!settings.apiKey.trim() || /\s/.test(settings.apiKey)) throw new Error("OpenRouter API key unavailable");
    if (!settings.model.trim()) throw new Error("OpenRouter model unavailable");
    if (!Number.isSafeInteger(settings.maxRequests) || settings.maxRequests < 1 || settings.maxRequests > 50)
      throw new Error("OpenRouter request limit unavailable");
  }

  async run(instruction: string): Promise<OpenRouterReport> {
    const report: OpenRouterReport = { client: "openrouter-external-test-client", model: this.settings.model, enabled: true, requests: 0, maxRequests: this.settings.maxRequests, discoveredTools: [], completed: false, quotaExceeded: false, errors: [], steps: [], usage: [] };
    const messages: Record<string, unknown>[] = [{ role: "system", content: system }, { role: "user", content: instruction }];
    try { await this.adapter.initialize(); } catch { report.errors.push("MCP initialization failed"); return report; }
    let tools: McpTool[];
    try { tools = await this.adapter.listTools(); } catch { report.errors.push("MCP tool discovery failed"); return report; }
    report.discoveredTools = tools.map((tool) => tool.name);
    if (!tools.length) { report.errors.push("No permitted MCP tools discovered"); return report; }
    let declarations: unknown[];
    try { declarations = tools.map(declaration); } catch { report.errors.push("Unsupported MCP tool schema"); return report; }

    while (this.#requestsUsed < this.settings.maxRequests) {
      this.#requestsUsed++;
      report.requests++;
      let response: Response;
      try {
        response = await this.send(endpoint, {
          method: "POST", redirect: "error", signal: AbortSignal.timeout(30000),
          headers: { "content-type": "application/json", authorization: `Bearer ${this.settings.apiKey}` },
          body: JSON.stringify({ model: this.settings.model, messages, tools: declarations, tool_choice: "auto", parallel_tool_calls: false, max_tokens: 1024, temperature: 0 }),
        });
      } catch { report.errors.push("OpenRouter transport request failed"); break; }
      if (!response.ok) {
        if (response.status === 429) report.quotaExceeded = true;
        report.errors.push(response.status === 429
          ? "OpenRouter quota or rate limit reached; no fallback attempted (HTTP 429)"
          : `OpenRouter API request failed (HTTP ${response.status})`);
        break;
      }
      let parsed: z.infer<typeof responseSchema>;
      try { parsed = responseSchema.parse(await response.json()); } catch { report.errors.push("Invalid OpenRouter API response"); break; }
      if (parsed.usage !== undefined) report.usage.push(parsed.usage);
      const message = parsed.choices?.[0]?.message;
      if (!message) { report.errors.push("OpenRouter returned no candidate"); break; }
      const calls = message.tool_calls ?? [];
      if (!calls.length) { report.finalText = message.content?.trim() ?? ""; report.completed = true; break; }
      messages.push({ role: "assistant", content: message.content ?? null, tool_calls: calls });
      for (const call of calls) {
        let args: unknown;
        try { args = JSON.parse(call.function.arguments); } catch { args = null; }
        const result = await this.adapter.callTool(call.function.name, args);
        report.steps.push({ call: { name: call.function.name, args }, result });
        messages.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify(result.ok ? { result: result.result } : { error: result.error }) });
      }
    }
    if (!report.completed && report.errors.length === 0) report.errors.push("OpenRouter request limit reached");
    return report;
  }
}

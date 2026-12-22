import { z } from "zod";
import { ModelFailure, type Provider, type Request } from "./provider.js";

const endpoint = "https://api.anthropic.com/v1/messages";
const apiVersion = "2023-06-01";
const maxInputBytes = 256 * 1024;
const maxResponseBytes = 512 * 1024;
// Large enough to avoid the previously observed 4k-token structured mold
// truncation while remaining below Anthropic's currently documented limit.
const maxOutputTokenLimit = 32768;

// Keep a safe, short reason so a network failure is diagnosable later.
export function networkDiagnostic(error: unknown): string {
  if (!(error instanceof Error)) return "network request failed";
  const cause = (error as { cause?: { code?: unknown; message?: unknown } }).cause;
  const code = typeof cause?.code === "string" ? cause.code : undefined;
  const detail = typeof cause?.message === "string" ? cause.message : error.message;
  const name = error.name || "Error";
  const text = [name, code, detail].filter((part) => typeof part === "string" && part).join(": ");
  return text.slice(0, 160);
}

const responseSchema = z.object({
  id: z.string().optional(),
  type: z.literal("message").optional(),
  role: z.literal("assistant").optional(),
  stop_reason: z.string().optional(),
  content: z.array(
    z.object({
      type: z.string(),
      text: z.string().optional(),
    }),
  ),
  usage: z
    .object({
      input_tokens: z.number().int().nonnegative().optional(),
      output_tokens: z.number().int().nonnegative().optional(),
    })
    .optional(),
});

export class Anthropic implements Provider {
  readonly metered = true;
  #key: string;
  constructor(
    apiKey: string,
    readonly model: string,
    readonly maxOutputTokens: number,
    private send: typeof fetch = fetch,
  ) {
    if (
      !apiKey.trim() ||
      /\s/.test(apiKey) ||
      !model.trim() ||
      !Number.isInteger(maxOutputTokens) ||
      maxOutputTokens < 1 ||
      maxOutputTokens > maxOutputTokenLimit
    )
      throw new ModelFailure("configuration");
    this.#key = apiKey;
  }

  scanSecrets() {
    return [this.#key];
  }

  async generate({ system, input, signal, timeoutMs }: Request) {
    let payload: string;
    try {
      payload = JSON.stringify(input);
    } catch {
      throw new ModelFailure("invalid");
    }
    if (Buffer.byteLength(payload) > maxInputBytes) throw new ModelFailure("invalid");
    const requestBody = JSON.stringify({
      model: this.model,
      max_tokens: this.maxOutputTokens,
      system: system + " Return one JSON object only. Do not include markdown fences or extra text.",
      messages: [{ role: "user", content: payload }],
    });
    if (Buffer.byteLength(requestBody) > maxInputBytes) throw new ModelFailure("invalid", "request payload exceeds pricing bound");
    let res: Response;
    try {
      res = await this.send(endpoint, {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.any([signal, AbortSignal.timeout(Math.ceil(timeoutMs))]),
        headers: {
          "x-api-key": this.#key,
          "anthropic-version": apiVersion,
          "content-type": "application/json",
        },
        body: requestBody,
      });
    } catch (error) {
      if (signal.aborted) throw new ModelFailure("cancelled");
      throw new ModelFailure("transport", networkDiagnostic(error));
    }
    if (!res.ok) {
      const diagnostic = "HTTP " + res.status;
      if (res.status === 401 || res.status === 403)
        throw new ModelFailure("configuration", diagnostic);
      throw new ModelFailure("transport", diagnostic);
    }
    let text: string;
    try {
      text = await res.text();
    } catch {
      if (signal.aborted) throw new ModelFailure("cancelled");
      throw new ModelFailure("transport", "response body read failed");
    }
    if (Buffer.byteLength(text) > maxResponseBytes) throw new ModelFailure("invalid");
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      throw new ModelFailure("invalid");
    }
    const body = responseSchema.safeParse(raw);
    if (!body.success) throw new ModelFailure("invalid");
    const content = body.data.content
      .filter((block) => block.type === "text" && typeof block.text === "string")
      .map((block) => block.text!)
      .join("");
    // Preserve provider usage even when the generated JSON needs the bounded repair.
    let output: unknown;
    let outputParse: "json" | "invalid_json" | "truncated" = "json";
    try {
      output = JSON.parse(content);
    } catch {
      output = null;
      outputParse = body.data.stop_reason === "max_tokens" ? "truncated" : "invalid_json";
    }
    return {
      output,
      meta: {
        requestId: body.data.id,
        inputTokens: body.data.usage?.input_tokens,
        outputTokens: body.data.usage?.output_tokens,
        ...(body.data.stop_reason ? { stopReason: body.data.stop_reason } : {}),
        ...(outputParse !== "json" ? { outputParse } : {}),
        ...(outputParse !== "json" ? { outputPreview: content.slice(0, 8000) } : {}),
      },
    };
  }
}

export type AnthropicSettings = {
  apiKey: string;
  model: string;
  maxOutputTokens: number;
};

export function anthropicSettings(env: NodeJS.ProcessEnv): AnthropicSettings {
  const apiKey = env.ANTHROPIC_API_KEY?.trim();
  const model = env.MODEL_ID?.trim();
  const rawTokens = env.MODEL_MAX_OUTPUT_TOKENS?.trim();
  if (!apiKey || /\s/.test(apiKey) || !model || !rawTokens || !/^\d+$/.test(rawTokens))
    throw new ModelFailure("configuration");
  const maxOutputTokens = Number(rawTokens);
  if (
    !Number.isSafeInteger(maxOutputTokens) ||
    maxOutputTokens < 1 ||
    maxOutputTokens > maxOutputTokenLimit
  )
    throw new ModelFailure("configuration");
  return { apiKey, model, maxOutputTokens };
}

export function configuredAnthropic(env: NodeJS.ProcessEnv, send: typeof fetch = fetch) {
  const { apiKey, model, maxOutputTokens } = anthropicSettings(env);
  return new Anthropic(apiKey, model, maxOutputTokens, send);
}

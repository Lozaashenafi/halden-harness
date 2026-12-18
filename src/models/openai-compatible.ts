import { z } from "zod";
import { ModelFailure, type Provider, type Request } from "./provider.js";

export class OpenAICompatible implements Provider {
  readonly metered = true;
  private endpoint: URL;
  #key: string;
  constructor(
    base: string,
    key: string,
    readonly model: string,
    private send: typeof fetch = fetch,
  ) {
    this.#key = key;
    try {
      this.endpoint = new URL(base.replace(/\/+$/, "") + "/chat/completions");
    } catch {
      throw new ModelFailure("configuration");
    }
    const u = this.endpoint;
    if (
      !key ||
      !model ||
      u.username ||
      u.password ||
      u.search ||
      u.hash ||
      !(
        u.protocol === "https:" ||
        (u.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname))
      )
    )
      throw new ModelFailure("configuration");
  }
  async generate({ input, system, signal, timeoutMs }: Request) {
    const res = await this.send(this.endpoint, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(Math.ceil(timeoutMs))]),
      headers: { Authorization: "Bearer " + this.#key, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: this.model,
        messages: [
          { role: "system", content: system },
          { role: "user", content: JSON.stringify(input) },
        ],
        response_format: { type: "json_object" },
        max_tokens: 4096,
      }),
    });
    if (!res.ok) throw new ModelFailure("transport");
    try {
      const body = z
        .object({
          id: z.string().optional(),
          choices: z.array(z.object({ message: z.object({ content: z.string() }) })).min(1),
          usage: z
            .object({
              prompt_tokens: z.number().optional(),
              completion_tokens: z.number().optional(),
              cost_usd: z.number().optional(),
            })
            .nullish(),
        })
        .parse(await res.json());
      // Preserve usage even if the generated JSON needs repair.
      let output: unknown;
      try {
        output = JSON.parse(body.choices[0]!.message.content);
      } catch {
        output = null;
      }
      return {
        output,
        meta: {
          requestId: body.id,
          inputTokens: body.usage?.prompt_tokens,
          outputTokens: body.usage?.completion_tokens,
          costUsd: body.usage?.cost_usd,
        },
      };
    } catch {
      throw new ModelFailure("invalid");
    }
  }
}

export function providerSettings(env: NodeJS.ProcessEnv) {
  const sandbox =
    env.SIMHOURS_BUDGET_USD !== undefined ||
    env.SIMHOURS_MODEL_OPENAI_BASE_URL !== undefined ||
    env.SIMHOURS_MODEL_API_KEY !== undefined;
  const base = sandbox ? env.SIMHOURS_MODEL_OPENAI_BASE_URL : env.MODEL_BASE_URL;
  const key = sandbox ? env.SIMHOURS_MODEL_API_KEY : env.MODEL_API_KEY;
  if (
    !base?.trim() ||
    !key?.trim() ||
    !env.MODEL_ID?.trim() ||
    (sandbox && !env.SIMHOURS_BUDGET_USD?.trim())
  )
    throw new ModelFailure("configuration");
  return { base, key, model: env.MODEL_ID };
}
export function configuredProvider(env = process.env) {
  if (process.env.NODE_TEST_CONTEXT) throw new ModelFailure("configuration");
  const { base, key, model } = providerSettings(env);
  return new OpenAICompatible(base, key, model);
}

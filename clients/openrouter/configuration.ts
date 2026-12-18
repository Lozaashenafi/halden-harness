import { z } from "zod";

export type OpenRouterSettings = {
  enabled: boolean;
  apiKey: string;
  model: string;
  maxRequests: number;
  requestCeilingUsd: string;
};

const maxRequestsLimit = 50;

// OPENROUTER_CLIENT_ENABLED must be exactly true before any request is made.
// The model is intentionally required: account access and pricing vary.
export function openRouterSettings(env: NodeJS.ProcessEnv = process.env): OpenRouterSettings {
  const enabled = env.OPENROUTER_CLIENT_ENABLED === "true";
  const apiKey = env.OPENROUTER_API_KEY?.trim() ?? "";
  const model = env.OPENROUTER_MODEL?.trim() ?? "";
  const raw = env.OPENROUTER_MAX_REQUESTS?.trim() ?? "";
  const requestCeilingUsd = env.OPENROUTER_MAX_REQUEST_USD?.trim() ?? "";
  let maxRequests = 0;
  if (raw) {
    if (!/^\d+$/.test(raw)) throw new Error("Invalid OpenRouter request limit");
    maxRequests = Number(raw);
    if (!Number.isSafeInteger(maxRequests) || maxRequests < 1 || maxRequests > maxRequestsLimit)
      throw new Error("Invalid OpenRouter request limit");
  }
  if (enabled) {
    if (!apiKey || /\s/.test(apiKey)) throw new Error("OpenRouter API key unavailable");
    if (!model || /\s/.test(model)) throw new Error("OpenRouter model unavailable");
    if (!maxRequests) throw new Error("OpenRouter request limit unavailable");
    if (!/^\d{1,6}(?:\.\d{1,6})?$/.test(requestCeilingUsd) || Number(requestCeilingUsd) <= 0)
      throw new Error("OpenRouter request ceiling unavailable");
  }
  return { enabled, apiKey, model, maxRequests, requestCeilingUsd };
}

export const openRouterEnvSchema = z.object({
  OPENROUTER_CLIENT_ENABLED: z.enum(["true", "false"]).optional(),
});

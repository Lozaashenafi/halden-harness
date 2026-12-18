import { z } from "zod";

export type GeminiSettings = {
  enabled: boolean;
  apiKey: string;
  model: string;
  maxRequests: number;
};

const maxRequestsLimit = 50;

// GEMINI_CLIENT_ENABLED must be exactly true before any request is made.
export function geminiSettings(env: NodeJS.ProcessEnv = process.env): GeminiSettings {
  const enabled = env.GEMINI_CLIENT_ENABLED === "true";
  const apiKey = env.GEMINI_API_KEY?.trim() ?? "";
  const model = env.GEMINI_MODEL?.trim() ?? "";
  const raw = env.GEMINI_MAX_REQUESTS?.trim() ?? "";
  let maxRequests = 0;
  if (raw) {
    if (!/^\d+$/.test(raw)) throw new Error("Invalid Gemini request limit");
    maxRequests = Number(raw);
    if (!Number.isSafeInteger(maxRequests) || maxRequests < 1 || maxRequests > maxRequestsLimit)
      throw new Error("Invalid Gemini request limit");
  }
  if (enabled) {
    if (!apiKey || /\s/.test(apiKey)) throw new Error("Gemini API key unavailable");
    if (!model) throw new Error("Gemini model unavailable");
    if (!maxRequests) throw new Error("Gemini request limit unavailable");
  }
  return { enabled, apiKey, model, maxRequests };
}

export const geminiEnvSchema = z.object({
  GEMINI_CLIENT_ENABLED: z.enum(["true", "false"]).optional(),
});

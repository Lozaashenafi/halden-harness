import { ModelFailure, type Provider } from "./provider.js";
import { OpenAICompatible, providerSettings } from "./openai-compatible.js";
import { configuredAnthropic } from "./anthropic.js";
import { budgetSettings } from "./budget.js";

function sandboxActive(env: NodeJS.ProcessEnv) {
  return (
    env.SIMHOURS_BUDGET_USD !== undefined ||
    env.SIMHOURS_MODEL_OPENAI_BASE_URL !== undefined ||
    env.SIMHOURS_MODEL_API_KEY !== undefined
  );
}

// Select exactly one provider. There is no automatic fallback between paid
// providers, and sandbox mode never reads personal provider credentials.
export function configuredProvider(
  env: NodeJS.ProcessEnv = process.env,
  send: typeof fetch = fetch,
): Provider {
  if (env === process.env && process.env.NODE_TEST_CONTEXT)
    throw new ModelFailure("configuration");
  const mode = env.MODEL_PROVIDER?.trim();
  if (mode !== undefined && !["anthropic", "openai"].includes(mode))
    throw new ModelFailure("configuration");
  if (sandboxActive(env)) {
    if (mode === "anthropic") throw new ModelFailure("configuration");
    const { base, key, model } = providerSettings(env);
    return new OpenAICompatible(base, key, model, send);
  }
  if (mode === "anthropic") {
    if (env.MODEL_BASE_URL?.trim() || env.MODEL_API_KEY?.trim())
      throw new ModelFailure("configuration");
    const budget = budgetSettings(env);
    if (
      !budget ||
      budget.kind !== "local" ||
      !budget.ceiling ||
      !/^\d{1,12}(\.\d{1,6})?$/.test(budget.ceiling)
    )
      throw new ModelFailure("configuration");
    return configuredAnthropic(env, send);
  }
  if (mode === undefined && (env.ANTHROPIC_API_KEY !== undefined || env.MODEL_BASE_URL !== undefined)) {
    // An Anthropic key without MODEL_PROVIDER=anthropic is ambiguous.
    if (env.ANTHROPIC_API_KEY !== undefined) throw new ModelFailure("configuration");
    const { base, key, model } = providerSettings(env);
    return new OpenAICompatible(base, key, model, send);
  }
  if (mode === "openai" || env.MODEL_BASE_URL !== undefined) {
    const { base, key, model } = providerSettings(env);
    return new OpenAICompatible(base, key, model, send);
  }
  throw new ModelFailure("configuration");
}

export { budgetSettings };

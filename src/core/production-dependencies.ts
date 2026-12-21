import { configuredProvider } from "../models/configured.js";
import type { Provider } from "../models/provider.js";
import { loadTrustedProductionProfile } from "./trusted-profile.js";

/**
 * Resolve host-only production dependencies before the HTTP/relay listener
 * starts. The provider is created only when an operator profile is present;
 * provider construction validates credentials, model selection and budget
 * settings but performs no network request.
 */
export async function loadProductionDependencies(
  env: NodeJS.ProcessEnv = process.env,
  providerFactory: (env: NodeJS.ProcessEnv) => Provider = configuredProvider,
) {
  const discoveryOnly = env.SIMHOURS_DISCOVERY_ONLY === "true";
  if (
    env.SIMHOURS_DISCOVERY_ONLY !== undefined &&
    env.SIMHOURS_DISCOVERY_ONLY !== "true" &&
    env.SIMHOURS_DISCOVERY_ONLY !== "false"
  )
    throw new Error("SIMHOURS_DISCOVERY_ONLY must be true or false.");
  const trusted = await loadTrustedProductionProfile(env);
  if (!trusted && !discoveryOnly)
    return { trusted: undefined, discovery: undefined, discoveryOnly: false } as const;
  const provider = providerFactory(env);
  return { trusted, discovery: { provider }, discoveryOnly: !trusted && discoveryOnly } as const;
}

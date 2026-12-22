import { configuredProvider } from "../models/configured.js";
import type { Provider } from "../models/provider.js";
import { loadTrustedProductionProfile } from "./trusted-profile.js";

/**
 * Resolve host-only production dependencies before the HTTP/relay listener
 * starts.
 *
 * An operator profile keeps precedence. Without one, an unknown client is
 * built autonomously: the configured provider is selected and the executable
 * contracts come from the discovered mold. Explicit discovery-only mode still
 * stops after evidence and mold capture. Provider construction validates
 * credentials, model selection and budget settings but sends no request.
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
  const provider = providerFactory(env);
  return {
    trusted,
    discovery: { provider },
    discoveryOnly: !trusted && discoveryOnly,
    autonomous: !trusted && !discoveryOnly,
  } as const;
}

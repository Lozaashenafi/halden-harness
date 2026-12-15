import type { RelayConfig } from "./types.js";

const DEFAULT_RELAY_URL = "https://simhours.10academy.org/api/mcp/relay";
const DEFAULT_WAIT_SECONDS = 20;
const MIN_WAIT_SECONDS = 0;
const MAX_WAIT_SECONDS = 25;

export function readRelayConfig(
  env: NodeJS.ProcessEnv = process.env,
): RelayConfig {
  const relayKey = (env.SIMHOURS_RELAY_KEY ?? "").trim();

  if (relayKey.length === 0) {
    throw new Error("SIMHOURS_RELAY_KEY must be set.");
  }

  const relayUrl = (env.SIMHOURS_RELAY_URL ?? "").trim() || DEFAULT_RELAY_URL;

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(relayUrl);
  } catch {
    throw new Error("SIMHOURS_RELAY_URL must be a valid URL.");
  }

  if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
    throw new Error("SIMHOURS_RELAY_URL must use http or https.");
  }

  const waitText = (env.SIMHOURS_RELAY_WAIT_S ?? "").trim() || String(DEFAULT_WAIT_SECONDS);
  const waitSeconds = Number(waitText);

  if (!Number.isFinite(waitSeconds) || !Number.isInteger(waitSeconds)) {
    throw new Error("SIMHOURS_RELAY_WAIT_S must be an integer from 0 to 25.");
  }

  if (waitSeconds < MIN_WAIT_SECONDS || waitSeconds > MAX_WAIT_SECONDS) {
    throw new Error("SIMHOURS_RELAY_WAIT_S must be an integer from 0 to 25.");
  }

  return {
    relayKey,
    key: relayKey,
    relayUrl,
    url: relayUrl,
    waitSeconds,
    waitS: waitSeconds,
    wait_s: waitSeconds,
  };
}

export { DEFAULT_RELAY_URL, DEFAULT_WAIT_SECONDS };
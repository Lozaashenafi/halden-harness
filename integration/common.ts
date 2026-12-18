import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import { fixture } from "../simulator/products.js";
import { holdouts } from "../simulator/holdouts.js";
import { createProductionRuntime } from "../src/core/production-runtime.js";
import { ConversationStore, write } from "../src/discovery/conversation-store.js";
import { MoldStore } from "../src/mold/store.js";
import type { OrderInput } from "../src/types/order.js";
import type { Provider } from "../src/models/provider.js";

export const expectedOwner = "Lozaashenafi";
export const initialBudgetUsd = "3.00";

export function integrationDirs(env: NodeJS.ProcessEnv = process.env) {
  const dataDir = path.resolve(env.INTEGRATION_DATA_DIR || "data/integration");
  return {
    dataDir,
    runsDir: path.join(dataDir, "runs"),
    reportsDir: path.join(dataDir, "reports"),
    latestFile: path.resolve(env.INTEGRATION_LATEST_FILE || path.join(dataDir, "latest.json")),
  };
}

export function worldPort(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.INTEGRATION_WORLD_PORT?.trim() || "47901";
  if (!/^\d+$/.test(raw)) throw Error("Invalid integration world port");
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw Error("Invalid integration world port");
  return port;
}

export function sanitize(value: unknown, env: NodeJS.ProcessEnv = process.env): unknown {
  const secrets = [
    env.ANTHROPIC_API_KEY,
    env.GEMINI_API_KEY,
    env.OPENROUTER_API_KEY,
    env.GITHUB_TOKEN,
    env.GH_TOKEN,
    env.REGISTRATION_SECRET,
    env.SIMHOURS_RELAY_KEY,
    env.SIMHOURS_MODEL_API_KEY,
    env.MODEL_API_KEY,
    env.PUBLISH_PRIVATE_KEY,
    env.PUBLISH_PRIVATE_KEY_FILE,
  ].filter((v): v is string => !!v && v.length > 0);
  const clean = (v: unknown): unknown => {
    if (typeof v === "string") {
      let out = v;
      for (const secret of secrets) out = out.replaceAll(secret, "[redacted]");
      return out.replace(
        /\b(?:sk-ant-[A-Za-z0-9_-]{16,}|sk-or-v1-[a-f0-9]{32,}|AIza[0-9A-Za-z_-]{16,}|gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{16,}|whsec_[A-Za-z0-9+/=_-]{12,})\b/g,
        "[redacted]",
      );
    }
    if (Array.isArray(v)) return v.map(clean);
    if (v && typeof v === "object")
      return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, clean(x)]));
    return v;
  };
  return clean(value);
}

export function saveReport(name: string, value: unknown, env = process.env) {
  const { reportsDir } = integrationDirs(env);
  const file = path.join(reportsDir, name + ".json");
  write(file, sanitize(value, env));
  return file;
}

export async function libraryFixture(env: NodeJS.ProcessEnv = process.env) {
  return fixture("library", 14, worldPort(env));
}

export function openLibraryRuntime(
  storageDir: string,
  options: {
    local: Awaited<ReturnType<typeof libraryFixture>>["local"];
    provider?: Provider;
  },
) {
  return createProductionRuntime({
    storageDir,
    local: options.local,
    discovery: options.provider ? { provider: options.provider } : undefined,
    examination: holdouts("library"),
  });
}

export function reportRunEvidence(storageDir: string, order: OrderInput) {
  const log = new ConversationStore(storageDir, order);
  const history = new MoldStore(storageDir, order).history();
  const ledgerFile = path.join(log.root, "reservations.json");
  const reservation = fs.existsSync(ledgerFile)
    ? JSON.parse(fs.readFileSync(ledgerFile, "utf8"))
    : undefined;
  return {
    questions: log.data.records,
    usage: log.data.calls,
    reservation,
    molds: history,
  };
}

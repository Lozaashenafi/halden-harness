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
import type { Options } from "../src/discovery/engine.js";
import { IntegrationBudget } from "../src/models/integration-budget.js";

export const expectedOwner = "Lozaashenafi";
export const initialBudgetUsd = "3.00";
export const combinedBudgetLimits = { totalUsd: "50.00", internalUsd: "40.00", externalUsd: "10.00" };

function legacyReservations() {
  // Spend accounting is deliberately pinned to the repository's stable ledger
  // root; changing an evidence/report directory must not reset the allowance.
  const dataDir = path.resolve("data/integration");
  const runsDir = path.join(dataDir, "runs");
  const reportsDir = path.join(dataDir, "reports");
  let internalMicros = 0n;
  const visit = (dir: string) => {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) visit(file);
      else if (entry.name === "reservations.json") {
        try {
          const row = JSON.parse(fs.readFileSync(file, "utf8"));
          if (row.mode === "local" && /^\d+$/.test(String(row.reserved))) internalMicros += BigInt(row.reserved);
        } catch { throw Error("Unable to account for an existing local model reservation"); }
      }
    }
  };
  visit(runsDir);
  // Older external-client runs predate a shared dollar ledger. Count each prior
  // request at the new enforced ceiling; this is conservative and is explicitly
  // a reservation, not a claim about historical actual spend.
  let externalMicros = 0n;
  const countUnknown = (file: string, value: any) => {
    const sessions = file.includes("e2e-")
      ? [value?.externalOrderSession, value?.externalDeliverySession]
      : [value];
    for (const session of sessions) {
      if (!session || (session.client !== "openrouter-external-test-client" && !file.includes("e2e-"))) continue;
      const usage = Array.isArray(session.usage) ? session.usage : [];
      if (usage.length) {
        for (const item of usage) {
          const cost = item && typeof item === "object" ? (item as any).cost : undefined;
          if (typeof cost === "number" && Number.isFinite(cost) && cost >= 0) externalMicros += BigInt(Math.ceil(cost * 1_000_000));
          else externalMicros += 130_000n;
        }
      } else if (Number.isSafeInteger(session.requests) && session.requests > 0) {
        externalMicros += BigInt(session.requests) * 130_000n;
      }
    }
  };
  if (fs.existsSync(reportsDir)) for (const name of fs.readdirSync(reportsDir)) {
    if (!/^e2e-|^openrouter-/.test(name)) continue;
    const file = path.join(reportsDir, name);
    try { countUnknown(file, JSON.parse(fs.readFileSync(file, "utf8"))); }
    catch { throw Error("Unable to account for a prior external model request"); }
  }
  const usd = (v: bigint) => `${v / 1_000_000n}.${String(v % 1_000_000n).padStart(6, "0")}`;
  return { internal: usd(internalMicros), external: usd(externalMicros), source: dataDir };
}

export function integrationBudget(env: NodeJS.ProcessEnv = process.env) {
  const stableDataDir = path.resolve("data/integration");
  const legacy = legacyReservations();
  return new IntegrationBudget(path.join(stableDataDir, "combined-model-budget.json"), combinedBudgetLimits, legacy);
}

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
    discovery?: Options;
  },
) {
  return createProductionRuntime({
    storageDir,
    local: options.local,
    discovery: options.discovery ?? (options.provider ? { provider: options.provider } : undefined),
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
    proposals: log.data.proposals,
    usage: log.data.calls,
    reservation,
    molds: history,
  };
}

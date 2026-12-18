import { ModelFailure } from "./provider.js";

export type BudgetSettings = {
  kind: "sandbox" | "local";
  budget: string;
  ceiling: string;
};

// Sim Hours sandbox settings always win. A sandbox run never reads local
// personal-provider budget or credentials. Local testing requires both the
// explicit enable flag and a configured budget plus per-request ceiling.
export function budgetSettings(env: NodeJS.ProcessEnv = process.env): BudgetSettings | undefined {
  if (env.SIMHOURS_BUDGET_USD !== undefined) {
    if (!env.SIMHOURS_BUDGET_USD.trim()) throw new ModelFailure("budget");
    return {
      kind: "sandbox",
      budget: env.SIMHOURS_BUDGET_USD.trim(),
      ceiling: env.MODEL_MAX_REQUEST_USD?.trim() ?? "",
    };
  }
  if (env.LOCAL_MODEL_BUDGET_USD !== undefined || env.LOCAL_MODEL_ENABLED === "true") {
    if (env.LOCAL_MODEL_ENABLED !== "true") throw new ModelFailure("budget");
    const budget = env.LOCAL_MODEL_BUDGET_USD?.trim();
    if (!budget) throw new ModelFailure("budget");
    return {
      kind: "local",
      budget,
      ceiling: env.MODEL_MAX_REQUEST_USD?.trim() ?? "",
    };
  }
  return undefined;
}

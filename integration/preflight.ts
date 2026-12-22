import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { anthropicSettings } from "../src/models/anthropic.js";
import { requestTimeoutMs } from "../src/models/provider.js";
import { budgetSettings } from "../src/models/budget.js";
import { geminiSettings } from "../clients/gemini/configuration.js";
import { openRouterSettings } from "../clients/openrouter/configuration.js";
import {
  realPublishingSettings,
  validateRealPublishingSettings,
} from "../src/publishing/real-github.js";
import { expectedOwner, initialBudgetUsd } from "./common.js";

function sandboxActive(env: NodeJS.ProcessEnv) {
  return (
    env.SIMHOURS_BUDGET_USD !== undefined ||
    env.SIMHOURS_MODEL_OPENAI_BASE_URL !== undefined ||
    env.SIMHOURS_MODEL_API_KEY !== undefined
  );
}

export function preflight(env: NodeJS.ProcessEnv = process.env) {
  const errors: string[] = [];
  const warnings: string[] = [];
  const report: Record<string, unknown> = {};

  const trustedProfile = env.SIMHOURS_TRUSTED_PROFILE?.trim() ?? "";
  const discoveryOnly = env.SIMHOURS_DISCOVERY_ONLY === "true";
  if (
    env.SIMHOURS_DISCOVERY_ONLY !== undefined &&
    env.SIMHOURS_DISCOVERY_ONLY !== "true" &&
    env.SIMHOURS_DISCOVERY_ONLY !== "false"
  ) errors.push("SIMHOURS_DISCOVERY_ONLY must be true or false.");
  report.trustedProfile = {
    configured: Boolean(trustedProfile),
    filePresent: trustedProfile ? fs.existsSync(path.resolve(trustedProfile)) : false,
  };
  report.discoveryOnly = discoveryOnly;
  if (!trustedProfile) {
    if (!discoveryOnly)
      warnings.push(
        "No trusted profile: an unknown client is built autonomously from its discovered mold. Halden compatibility stays available.",
      );
    else
      warnings.push("Discovery-only mode: evidence and molds may be saved; executable planning, build, examination, activation, and release are blocked.");
  } else {
    try {
      if (!fs.statSync(path.resolve(trustedProfile)).isFile())
        errors.push("SIMHOURS_TRUSTED_PROFILE must point to a file.");
    } catch {
      errors.push("SIMHOURS_TRUSTED_PROFILE does not point to an existing file.");
    }
  }

  const mode = env.MODEL_PROVIDER?.trim() || "";
  const sandbox = sandboxActive(env);
  const provider: Record<string, unknown> = { mode: mode || "(unset)", sandbox };
  if (sandbox) {
    if (mode === "anthropic") {
      errors.push("Ambiguous provider: Sim Hours sandbox settings conflict with personal Anthropic selection.");
    } else {
      warnings.push("Sim Hours sandbox mode is selected; personal Anthropic configuration is not used.");
    }
  } else if (mode === "anthropic") {
    try {
      const settings = anthropicSettings(env);
      if (!env.ANTHROPIC_API_KEY?.trim()) errors.push("ANTHROPIC_API_KEY is missing.");
      provider["modelId"] = settings.model;
      provider["maxOutputTokens"] = settings.maxOutputTokens;
      provider["apiKeyPresent"] = Boolean(env.ANTHROPIC_API_KEY?.trim());
    } catch {
      errors.push("Anthropic provider configuration is incomplete.");
    }
  } else if (mode === "openai" || env.MODEL_BASE_URL?.trim()) {
    if (!env.MODEL_BASE_URL?.trim() || !env.MODEL_API_KEY?.trim() || !env.MODEL_ID?.trim())
      errors.push("OpenAI-compatible provider configuration is incomplete.");
  } else {
    warnings.push("No local model provider is selected.");
  }
  report.provider = provider;
  if (discoveryOnly && !trustedProfile) {
    if (!sandbox && !["anthropic", "openai"].includes(mode))
      errors.push("Discovery-only mode requires one explicitly selected model provider.");
    if (!sandbox && env.LOCAL_MODEL_ENABLED !== "true")
      errors.push("Discovery-only model dispatch requires LOCAL_MODEL_ENABLED=true.");
  }
  try {
    report.requestTimeoutMs = requestTimeoutMs(env);
  } catch {
    errors.push("MODEL_REQUEST_TIMEOUT_MS is invalid.");
  }

  const budgetInfo: Record<string, unknown> = {
    enabled: env.LOCAL_MODEL_ENABLED === "true",
  };
  if (env.LOCAL_MODEL_ENABLED === "true") {
    try {
      const budget = budgetSettings(env);
      if (!budget || budget.kind !== "local") errors.push("Local model budget is not configured.");
      else {
        const amount = Number(budget.budget);
        budgetInfo.budgetUsd = budget.budget;
        budgetInfo.maxRequestUsdPresent = Boolean(budget.ceiling);
        if (!/^\d{1,12}(\.\d{1,6})?$/.test(budget.ceiling))
          errors.push("MODEL_MAX_REQUEST_USD is required for metered dispatch.");
        if (!Number.isFinite(amount) || amount <= 0)
          errors.push("LOCAL_MODEL_BUDGET_USD must be a positive amount.");
        if (
          amount > Number(initialBudgetUsd) &&
          env.LOCAL_MODEL_ALLOW_HIGHER_BUDGET !== "true"
        )
          errors.push(
            "LOCAL_MODEL_BUDGET_USD exceeds the initial " +
              initialBudgetUsd +
              " budget without LOCAL_MODEL_ALLOW_HIGHER_BUDGET=true.",
          );
      }
    } catch {
      errors.push("Local model budget configuration is invalid.");
    }
  } else warnings.push("Local model dispatch is disabled (set LOCAL_MODEL_ENABLED=true to enable).");
  report.budget = budgetInfo;

  try {
    const gemini = geminiSettings(env);
    report.gemini = {
      enabled: gemini.enabled,
      model: gemini.model || undefined,
      maxRequests: gemini.maxRequests || undefined,
      apiKeyPresent: Boolean(gemini.apiKey),
    };
    if (!gemini.enabled) warnings.push("Gemini external client is disabled.");
  } catch (error) {
    errors.push(
      error instanceof Error && /^(Gemini API key unavailable|Gemini model unavailable|Invalid Gemini request limit|Gemini request limit unavailable)$/.test(error.message)
        ? error.message
        : "Gemini client configuration is invalid.",
    );
    report.gemini = { enabled: env.GEMINI_CLIENT_ENABLED === "true" };
  }

  try {
    const openrouter = openRouterSettings(env);
    report.openrouter = {
      enabled: openrouter.enabled,
      model: openrouter.model || undefined,
      maxRequests: openrouter.maxRequests || undefined,
      requestCeilingUsd: openrouter.requestCeilingUsd || undefined,
      apiKeyPresent: Boolean(openrouter.apiKey),
    };
    if (!openrouter.enabled) warnings.push("OpenRouter external client is disabled.");
    if (openrouter.enabled && env.GEMINI_CLIENT_ENABLED === "true")
      errors.push("Enable only one external MCP model client at a time.");
  } catch (error) {
    errors.push(
      error instanceof Error && /^(OpenRouter API key unavailable|OpenRouter model unavailable|Invalid OpenRouter request limit|OpenRouter request limit unavailable|OpenRouter request ceiling unavailable)$/.test(error.message)
        ? error.message
        : "OpenRouter client configuration is invalid.",
    );
    report.openrouter = {
      enabled: env.OPENROUTER_CLIENT_ENABLED === "true",
      apiKeyPresent: Boolean(env.OPENROUTER_API_KEY?.trim()),
    };
  }

  try {
    const github = realPublishingSettings(env);
    report.github = {
      enabled: github.enabled,
      owner: github.owner || undefined,
      repository: github.repository || undefined,
      visibility: github.visibility,
      branch: github.branch,
      ownerType: github.ownerType,
      credentialSource: github.credentialSource,
    };
    if (github.enabled) {
      validateRealPublishingSettings(github);
      if (github.owner !== expectedOwner)
        errors.push("GITHUB_OWNER does not match the expected approved owner " + expectedOwner + ".");
      if (github.visibility !== "private")
        errors.push("The first real publication must be private.");
      if (!env.PUBLISH_ISSUER?.trim()) errors.push("PUBLISH_ISSUER is required for signing.");
      const keyFile = env.PUBLISH_PRIVATE_KEY_FILE?.trim();
      if (!keyFile || !fs.existsSync(keyFile))
        errors.push("PUBLISH_PRIVATE_KEY_FILE is missing or unreadable.");
    } else warnings.push("Real GitHub publishing is disabled by default.");
  } catch {
    errors.push("Real GitHub publishing configuration is invalid.");
    report.github = { enabled: env.GITHUB_PUBLISH_ENABLED === "true" };
  }

  return { ok: errors.length === 0, errors, warnings, report };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const result = preflight();
  console.log(JSON.stringify(result, null, 2));
  process.exitCode = result.ok ? 0 : 1;
}

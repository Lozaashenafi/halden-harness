import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import { once } from "node:events";
import { configuredProvider } from "../src/models/configured.js";
import { anthropicSettings } from "../src/models/anthropic.js";
import { BudgetedProvider, IntegrationBudget } from "../src/models/integration-budget.js";
import { budgetSettings } from "../src/models/budget.js";
import { geminiSettings } from "../clients/gemini/configuration.js";
import { openRouterSettings } from "../clients/openrouter/configuration.js";
import { OpenRouterClient } from "../clients/openrouter/model-client.js";
import { HarnessMcpAdapter } from "../clients/gemini/mcp-client.js";
import { GeminiClient } from "../clients/gemini/model-client.js";
import {
  discoveryInstruction,
  deliveryInstruction,
  fictionalLibraryOrder,
} from "../clients/gemini/scenarios.js";
import { createHttpServer } from "../src/server.js";
import { randomBytes } from "node:crypto";
import readline from "node:readline/promises";
import { stdin, stdout } from "node:process";
import {
  integrationDirs,
  libraryFixture,
  openLibraryRuntime,
  reportRunEvidence,
  saveReport,
  integrationBudget,
} from "./common.js";

function reading(storageDir: string, relative: string) {
  const file = path.join(storageDir, relative);
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : undefined;
}

async function runClaude(env: NodeJS.ProcessEnv, reportsDir: string, sharedBudget: IntegrationBudget) {
  const { runsDir, latestFile } = integrationDirs(env);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const storageDir = path.join(runsDir, "claude-" + stamp);
  fs.mkdirSync(storageDir, { recursive: true, mode: 0o700 });
  const rawProvider = configuredProvider(env);
  const limits = budgetSettings(env);
  if (!limits?.ceiling) throw Error("A supported Claude request ceiling is required");
  if (rawProvider.metered === false) throw Error("Expected a metered Claude provider");
  if (!rawProvider.model) throw Error("Claude model is unavailable");
  const provider = new BudgetedProvider(rawProvider, sharedBudget, limits.ceiling, anthropicSettings(env).maxOutputTokens);
  const p = await libraryFixture(env);
  const runtime = openLibraryRuntime(storageDir, { local: p.local, provider });
  const report: Record<string, unknown> = {
    kind: "claude-real-model-candidate",
    startedAt: new Date().toISOString(),
    model: provider.model,
    requirementsNote:
      "No scripted executable-plan proposal was used for discovery or implementation planning. Personas and service fixtures are deterministic.",
    domain: "library",
    status: "failed",
  };
  try {
    const ack = runtime.orderManager.submitOrder(p.order);
    report["acknowledgment"] = ack;
    if (!ack.accepted) throw Error("Order was not accepted");
    await runtime.active()!.orders.waitForIdle();
    const status = runtime.orderManager.getOrderStatus(p.order.order_id);
    report["orderStatus"] = status;
    const runDir = runtime.active()!.dir;
    const evidence = reportRunEvidence(runDir, p.order);
    report["questions"] = evidence.questions;
    report["sanitizedModelProposals"] = evidence.proposals;
    report["usage"] = evidence.usage;
    report["reservedBudget"] = evidence.reservation;
    report["molds"] = evidence.molds;
    report["discoveryEvidence"] = evidence.molds.flatMap((m) => m.evidence);
    report["validationOutcome"] = {
      status,
      blocked: reading(runDir, path.join("builds", "1.0.0", "blocked.json")),
    };
    const history = evidence.molds;
    const version = history[0]?.version;
    if (!version) throw Error("Claude did not compile a mold");
    report["compiledMoldVersion"] = version;
    report["compiledMoldDisposition"] = history[0]?.disposition;
    if (!/Locally verified candidate/.test(status?.note ?? ""))
      throw Error("Claude candidate failed before verification: " + (status?.note ?? "unknown"));

    const artifacts = runtime.active()!.implementation().artifacts;
    const loaded = artifacts.load(version);
    report["executablePlan"] = loaded.plan;
    report["developmentVerification"] = reading(
      runDir,
      path.join(artifacts.root, "implementations", version, "verification-report.json"),
    );
    const examination = await runtime.examineLocal(version);
    report["holdoutExamination"] = examination;
    if (!examination.assessment.passed)
      throw Error("Local holdout examination did not pass");
    runtime.qualifyLocal(version);
    const pkg = await runtime.packageProduct(version);
    report["packageFingerprint"] = pkg.manifest.fingerprint;
    report["status"] = "candidate_packaged";
    report["completedAt"] = new Date().toISOString();
    const reportFile = saveReport("claude-" + stamp, report, env);
    fs.mkdirSync(path.dirname(latestFile), { recursive: true, mode: 0o700 });
    fs.writeFileSync(
      latestFile,
      JSON.stringify(
        {
          storageDir,
          runId: p.order.run_id,
          product: p.order.product_id ?? p.order.order_id,
          version,
          packageFingerprint: pkg.manifest.fingerprint,
          reportFile,
        },
        null,
        2,
      ) + "\n",
      { mode: 0o600 },
    );
    return { report, reportFile };
  } catch (error) {
    report["failureDiagnostics"] = error instanceof Error ? error.message : "Unknown failure";
    report["orderStatus"] = runtime.orderManager.getOrderStatus(p.order.order_id);
    try {
      const runDir = runtime.active()?.dir ?? storageDir;
      const evidence = reportRunEvidence(runDir, p.order);
      report["questions"] = evidence.questions;
      report["sanitizedModelProposals"] = evidence.proposals;
      report["usage"] = evidence.usage;
      report["reservedBudget"] = evidence.reservation;
      report["molds"] = evidence.molds;
      report["discoveryEvidence"] = evidence.molds.flatMap((m) => m.evidence);
    } catch {
      /* keep the original failure */
    }
    report["completedAt"] = new Date().toISOString();
    const reportFile = saveReport("claude-" + stamp, report, env);
    return { report, reportFile };
  } finally {
    await runtime.shutdown();
    p.close();
  }
}

async function runGemini(env: NodeJS.ProcessEnv) {
  const settings = geminiSettings(env);
  const { runsDir, reportsDir } = integrationDirs(env);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const storageDir = path.join(runsDir, "gemini-" + stamp);
  fs.mkdirSync(storageDir, { recursive: true, mode: 0o700 });
  const p = await libraryFixture(env);
  const runtime = openLibraryRuntime(storageDir, { local: p.local, provider: p.provider });
  const signingSecret = "whsec_" + randomBytes(32).toString("base64");
  const server = createHttpServer({
    host: "127.0.0.1",
    port: 0,
    mcpPath: "/mcp",
    signingSecret,
    maxSignatureAgeSeconds: 300,
    runtime,
  });
  const report: Record<string, unknown> & { sessions: Record<string, unknown> } = {
    kind: "gemini-external-mcp-client",
    startedAt: new Date().toISOString(),
    sessions: {},
  };
  let mcpUrl = "";
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw Error("MCP server did not bind");
    mcpUrl = "http://127.0.0.1:" + address.port + "/mcp";
    const fictional = fictionalLibraryOrder(p.order.world);
    const adapter = new HarnessMcpAdapter(
      { url: mcpUrl, signingSecret, maxSignatureAgeSeconds: 300 },
      fictional,
    );
    const client = new GeminiClient(
      { apiKey: settings.apiKey, model: settings.model, maxRequests: settings.maxRequests },
      adapter,
    );
    const first = await client.run(discoveryInstruction);
    report.sessions["discovery"] = first;
    await runtime.active()?.orders.waitForIdle();
    const status = runtime.orderManager.getOrderStatus(fictional.order_id);
    report["orderStatus"] = status;
    if (status && /Locally verified candidate/.test(status.note ?? "")) {
      const version = "1.0.0";
      await runtime.examineLocal(version);
      runtime.qualifyLocal(version);
      runtime.activateExaminedLocal(version, null);
      const second = await client.run(
        deliveryInstruction +
          ' Use product_id "' +
          fictional.order_id +
          '" with fictional copy.request payloads {"isbn":"Fictional Title","reservation":"gemini-hold-1","stock":2} and {"isbn":"Fictional Title","reservation":"gemini-hold-2","stock":1}.',
      );
      report.sessions["deliveries"] = second;
    } else {
      report["failureDiagnostics"] =
        "Gemini order did not reach a locally verified candidate; delivery phase skipped.";
    }
    report["completedAt"] = new Date().toISOString();
    const reportFile = saveReport("gemini-" + stamp, report, env);
    return { report, reportFile };
  } catch (error) {
    report["failureDiagnostics"] = error instanceof Error ? error.message : "Unknown failure";
    const reportFile = saveReport("gemini-" + stamp, report, env);
    return { report, reportFile };
  } finally {
    server.close();
    await runtime.shutdown();
    p.close();
  }
}

async function runOpenRouter(env: NodeJS.ProcessEnv, sharedBudget: IntegrationBudget) {
  const settings = openRouterSettings(env);
  const { runsDir } = integrationDirs(env);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const storageDir = path.join(runsDir, "openrouter-" + stamp);
  fs.mkdirSync(storageDir, { recursive: true, mode: 0o700 });
  const p = await libraryFixture(env);
  const runtime = openLibraryRuntime(storageDir, { local: p.local, provider: p.provider });
  const signingSecret = "whsec_" + randomBytes(32).toString("base64");
  const server = createHttpServer({
    host: "127.0.0.1", port: 0, mcpPath: "/mcp", signingSecret,
    maxSignatureAgeSeconds: 300, runtime,
  });
  const report: Record<string, unknown> & { sessions: Record<string, unknown> } = {
    kind: "openrouter-external-mcp-client", startedAt: new Date().toISOString(), sessions: {}, model: settings.model,
  };
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw Error("MCP server did not bind");
    const adapter = new HarnessMcpAdapter(
      { url: "http://127.0.0.1:" + address.port + "/mcp", signingSecret, maxSignatureAgeSeconds: 300 },
      fictionalLibraryOrder(p.order.world),
    );
    const client = new OpenRouterClient(
      { apiKey: settings.apiKey, model: settings.model, maxRequests: settings.maxRequests, requestCeilingUsd: settings.requestCeilingUsd }, adapter,
      fetch,
      sharedBudget,
    );
    const first = await client.run(discoveryInstruction);
    report.sessions["discovery"] = first;
    await runtime.active()?.orders.waitForIdle();
    const fictional = fictionalLibraryOrder(p.order.world);
    const status = runtime.orderManager.getOrderStatus(fictional.order_id);
    report["orderStatus"] = status;
    if (status && /Locally verified candidate/.test(status.note ?? "")) {
      const version = "1.0.0";
      await runtime.examineLocal(version);
      runtime.qualifyLocal(version);
      runtime.activateExaminedLocal(version, null);
      report.sessions["deliveries"] = await client.run(
        deliveryInstruction + ' Use product_id "' + fictional.order_id + '" with fictional copy.request payloads {"isbn":"Fictional Title","reservation":"openrouter-hold-1","stock":2} and {"isbn":"Fictional Title","reservation":"openrouter-hold-2","stock":1}.',
      );
    } else {
      report["failureDiagnostics"] = "OpenRouter order did not reach a locally verified candidate; delivery phase skipped.";
    }
  } catch (error) {
    report["failureDiagnostics"] = error instanceof Error ? error.message : "Unknown failure";
  } finally {
    report["completedAt"] = new Date().toISOString();
    const reportFile = saveReport("openrouter-" + stamp, report, env);
    (report as Record<string, unknown>)["reportFile"] = reportFile;
    server.close();
    await runtime.shutdown();
    p.close();
  }
  return report;
}

async function main() {
  const env = process.env;
  const claudeEnabled = env.LOCAL_MODEL_ENABLED === "true";
  const geminiEnabled = env.GEMINI_CLIENT_ENABLED === "true";
  const openrouterEnabled = env.OPENROUTER_CLIENT_ENABLED === "true";
  if (geminiEnabled && openrouterEnabled) throw Error("Enable only one external MCP model client at a time");
  if (geminiEnabled) throw Error("Gemini calls are not enabled in the shared USD 50 integration ledger; use the configured OpenRouter external client");
  if (!claudeEnabled && !geminiEnabled && !openrouterEnabled) {
    console.log(
      JSON.stringify({
        skipped: true,
        reason:
          "Local model dispatch is disabled. Set LOCAL_MODEL_ENABLED=true, GEMINI_CLIENT_ENABLED=true, or OPENROUTER_CLIENT_ENABLED=true with explicit limits.",
        externalOperations: 0,
      }),
    );
    return;
  }
  const output: Record<string, unknown> = {
    skipped: false,
    startedAt: new Date().toISOString(),
    claude: { enabled: claudeEnabled },
    gemini: { enabled: geminiEnabled },
    openrouter: { enabled: openrouterEnabled },
  };
  const sharedBudget = integrationBudget(env);
  if (!stdin.isTTY || !stdout.isTTY) throw Error("Paid provider smoke tests require an interactive confirmation; use integration:end-to-end for the complete run");
  const rl = readline.createInterface({ input: stdin, output: stdout });
  let answer = "";
  try { answer = await rl.question(`This smoke test uses the persistent shared model ledger, with a hard combined USD 50 maximum. Current reservations: ${JSON.stringify(sharedBudget.snapshot().reservedUsd)}. Type exactly RUN MODEL SMOKE USD 50 to continue:\n> `); }
  finally { rl.close(); }
  if (answer.trim() !== "RUN MODEL SMOKE USD 50") throw Error("Paid smoke-test confirmation did not match; no request dispatched");
  output["budget"] = { initial: sharedBudget.snapshot() };
  if (claudeEnabled) {
    if (env.MODEL_PROVIDER?.trim() !== "anthropic")
      throw Error("MODEL_PROVIDER=anthropic is required for the Claude integration run");
    const budget = budgetSettings(env);
    output["budget"] = budget;
    const { report, reportFile } = await runClaude(env, integrationDirs(env).reportsDir, sharedBudget);
    output.claude = { enabled: true, status: report.status, reportFile, diagnostics: report.failureDiagnostics };
  }
  if (geminiEnabled) {
    const { report, reportFile } = await runGemini(env);
    output.gemini = {
      enabled: true,
      reportFile,
      completed: Object.values(
        report.sessions as Record<string, { completed?: boolean }>,
      ).every((session) => session.completed),
      diagnostics: report.failureDiagnostics,
    };
  }
  if (openrouterEnabled) {
    const report = await runOpenRouter(env, sharedBudget);
    const sessions = report.sessions as Record<string, { completed?: boolean }>;
    output.openrouter = {
      enabled: true,
      reportFile: report.reportFile,
      completed: Object.values(sessions).length > 0 && Object.values(sessions).every((session) => session.completed),
      diagnostics: report.failureDiagnostics,
    };
  }
  output["completedAt"] = new Date().toISOString();
  output["budget"] = { initial: (output.budget as Record<string, unknown>).initial, final: sharedBudget.snapshot() };
  console.log(JSON.stringify(output, null, 2));
}

if (process.argv[1]?.endsWith("models.ts")) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : "Integration run failed");
    process.exitCode = 1;
  });
}

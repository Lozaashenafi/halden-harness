import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import { once } from "node:events";
import { randomBytes, randomUUID } from "node:crypto";
import readline from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { configuredProvider } from "../src/models/configured.js";
import { anthropicSettings } from "../src/models/anthropic.js";
import { budgetSettings } from "../src/models/budget.js";
import { BudgetedProvider, IntegrationBudget } from "../src/models/integration-budget.js";
import { openRouterSettings } from "../clients/openrouter/configuration.js";
import { OpenRouterClient, type OpenRouterStep } from "../clients/openrouter/model-client.js";
import { HarnessMcpAdapter } from "../clients/gemini/mcp-client.js";
import { createHttpServer } from "../src/server.js";
import { MoldStore } from "../src/mold/store.js";
import { build as buildExecutable } from "../src/implementation/builder.js";
import { ConversationStore, hash } from "../src/discovery/conversation-store.js";
import { authorizePublication } from "./authorize.js";
import { publishIntegration } from "./publish.js";
import { verifyPublishingAccount } from "./publish.js";
import { preflight } from "./preflight.js";
import {
  integrationDirs,
  libraryFixture,
  openLibraryRuntime,
  reportRunEvidence,
  saveReport,
  integrationBudget,
} from "./common.js";

type Obj = Record<string, unknown>;
function obj(value: unknown): Obj | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Obj)
    : undefined;
}
function equal(a: unknown, b: unknown) {
  return JSON.stringify(a) === JSON.stringify(b);
}
function stepResult(step: OpenRouterStep): Obj | undefined {
  const root = step.result.ok ? obj(step.result.result) : undefined;
  return obj(root?.result) ?? root;
}
function safeError(error: unknown) {
  return error instanceof Error ? error.message.replace(/\s+/g, " ").slice(0, 400) : "Unknown failure";
}

function assertRequiredConfiguration(
  env: NodeJS.ProcessEnv,
  expectedDestination = "Lozaashenafi/harness-library-e2e-test",
) {
  const checked = preflight(env);
  if (!checked.ok) throw Error("Integration preflight failed: " + checked.errors.join("; "));
  if (env.LOCAL_MODEL_ENABLED !== "true") throw Error("Set LOCAL_MODEL_ENABLED=true explicitly");
  if (env.MODEL_PROVIDER?.trim() !== "anthropic")
    throw Error("The combined workflow requires MODEL_PROVIDER=anthropic");
  if (env.GEMINI_CLIENT_ENABLED === "true")
    throw Error("Disable Gemini; this workflow uses OpenRouter as its sole external MCP client");
  const budget = budgetSettings(env);
  if (!budget || budget.kind !== "local" || !budget.ceiling)
    throw Error("A bounded local model budget and maximum request ceiling are required");
  const provider = configuredProvider(env);
  if (!provider.metered || !provider.model) throw Error("A metered Anthropic provider is required");
  if (provider.model !== "claude-sonnet-5-5" || anthropicSettings(env).maxOutputTokens < 32768)
    throw Error("This run requires verified Claude Sonnet 5.5 pricing and MODEL_MAX_OUTPUT_TOKENS=32768");
  if (Number(budget.budget) > 40 || Number(budget.ceiling) < 0.95 || Number(budget.ceiling) > 1)
    throw Error("Internal run budget must be at most USD 40 and request ceiling must be USD 0.95–1.00");
  const client = openRouterSettings(env);
  if (!client.enabled) throw Error("Set OPENROUTER_CLIENT_ENABLED=true explicitly");
  if (client.model !== "deepseek/deepseek-v4.1-flash-1214" || client.maxRequests > 12 || Number(client.requestCeilingUsd) < 0.13)
    throw Error("External test requires the reviewed OpenRouter model, at most 12 requests, and a USD 0.13 request ceiling");
  if (client.maxRequests < 8)
    throw Error("The combined order and delivery sequence needs at least eight total OpenRouter requests");
  if (env.GITHUB_PUBLISH_ENABLED !== "true") throw Error("Set GITHUB_PUBLISH_ENABLED=true explicitly for the gated publication stage");
  const destination = `${env.GITHUB_OWNER?.trim() ?? ""}/${env.GITHUB_REPOSITORY?.trim() ?? ""}`;
  if (destination !== expectedDestination)
    throw Error("The end-to-end destination must be " + expectedDestination);
  if (env.GITHUB_VISIBILITY !== "private") throw Error("The end-to-end repository must be private");
  if (env.PUBLISH_APPROVE_DESTINATION !== destination)
    throw Error("PUBLISH_APPROVE_DESTINATION must match the exact end-to-end destination");
  return { budget, provider, client };
}

async function confirmPaidRun(destination: string, budget: IntegrationBudget) {
  if (!stdin.isTTY || !stdout.isTTY) throw Error("Paid end-to-end run requires an interactive terminal confirmation");
  const current = budget.snapshot();
  const confirmation = `RUN E2E USD 50 ${destination}`;
  const rl = readline.createInterface({ input: stdin, output: stdout });
  let answer = "";
  try {
    answer = await rl.question(
      `\nThis starts real Claude and OpenRouter API requests, within a combined USD 50 maximum (internal USD 40, external USD 10). This is a ceiling, not a target. It also checks the authenticated GitHub account read-only; it will not create a repository. Reservations already recorded: ${JSON.stringify(current.reservedUsd)}.\nDestination, if later separately approved: ${destination} (private).\nType exactly:\n${confirmation}\n> `,
    );
  } finally { rl.close(); }
  if (answer.trim() !== confirmation) throw Error("Paid-run confirmation did not match; no external request was made");
}

export function priorAcceptedMoldFailure(
  env: NodeJS.ProcessEnv = process.env,
  authorizedRecovery = false,
) {
  const { reportsDir, runsDir } = integrationDirs(env);
  if (!fs.existsSync(reportsDir)) throw Error("No failed integration report is available to resume");
  const candidates = fs.readdirSync(reportsDir)
    .filter((name) => /^e2e-.*\.json$/.test(name))
    .map((name) => {
      const file = path.join(reportsDir, name);
      try { return { file, report: JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, any> }; }
      catch { return undefined; }
    })
    .filter((item): item is { file: string; report: Record<string, any> } => !!item)
    .filter(({ report }) =>
      report.kind === "claude-openrouter-shared-run-e2e" &&
      report.status === "failed_closed" &&
      report.orderStatus?.state === "failed" &&
      report.orderStatus?.stage === "implement" &&
      report.identities?.runId &&
      report.identities?.productId &&
      report.identities?.executableVersion === null &&
      (authorizedRecovery ? report.continuation?.acceptedMoldReused === true : !report.continuation) &&
      report.discoveryDiagnostics?.molds?.some((m: any) =>
        m.orderId === report.identities.productId && m.disposition === "accepted" && m.completeness?.ready === true,
      ),
    )
    .sort((a, b) => Date.parse(b.report.startedAt ?? "") - Date.parse(a.report.startedAt ?? ""));
  const selected = candidates[0];
  if (!selected) throw Error("No resumable failed implementation with an accepted mold was found");
  const runId = String(selected.report.identities.runId);
  if (fs.readdirSync(reportsDir).some((name) => {
    if (!/^e2e-.*\.json$/.test(name)) return false;
    try {
      const saved = JSON.parse(fs.readFileSync(path.join(reportsDir, name), "utf8"));
      return saved.identities?.runId === runId && saved.continuation?.acceptedMoldReused === true;
    } catch { return false; }
  }) && !authorizedRecovery) throw Error("The accepted mold already received its one bounded planning continuation");
  const roots = fs.existsSync(runsDir)
    ? fs.readdirSync(runsDir, { withFileTypes: true }).filter((entry) => entry.isDirectory())
    : [];
  const matches = roots.filter((entry) => {
    const file = path.join(runsDir, entry.name, "runtime-v1", "runs.json");
    try { return JSON.parse(fs.readFileSync(file, "utf8")).active?.run === runId; }
    catch { return false; }
  });
  if (matches.length !== 1) throw Error("Persisted run identity is missing or ambiguous; refusing to resume");
  return {
    report: selected.report,
    reportFile: selected.file,
    storageDir: path.join(runsDir, matches[0]!.name),
    runId,
    productId: String(selected.report.identities.productId),
    priorOpenRouterRequests: Number(selected.report.externalOperations?.openRouterDispatches ?? 0),
  };
}

async function waitForExplicitPublicationApproval(
  env: NodeJS.ProcessEnv,
  packageFingerprint: string,
) {
  const githubOperations: string[] = [];
  const owner = env.GITHUB_OWNER?.trim() ?? "";
  const repository = env.GITHUB_REPOSITORY?.trim() ?? "";
  const destination = `${owner}/${repository}`;
  if (!owner || !repository || env.PUBLISH_APPROVE_DESTINATION !== destination)
    return { status: "blocked" as const, diagnostic: "Exact approved destination is not configured" };
  try {
    const authorization = await authorizePublication(env);
    if (!authorization.packageFingerprint || authorization.packageFingerprint !== packageFingerprint)
      throw Error("Signed authorization is not bound to this package");
    if (env.GITHUB_PUBLISH_ENABLED !== "true")
      return {
        status: "awaiting_operator_approval" as const,
        authorization,
        diagnostic: "Publishing is disabled. Set GITHUB_PUBLISH_ENABLED=true and run integration:end-to-end:resume interactively after reviewing the exact destination and fingerprint.",
      };
    if (!stdin.isTTY || !stdout.isTTY)
      return {
        status: "awaiting_operator_approval" as const,
        authorization,
        diagnostic: "No interactive terminal is available; no GitHub request was made. Resume interactively to confirm the exact destination and package fingerprint.",
      };
    const confirmation = `PUBLISH ${destination} ${packageFingerprint}`;
    const rl = readline.createInterface({ input: stdin, output: stdout });
    let answer = "";
    try {
      answer = await rl.question(
        `\nCandidate is verified. This will create/push a PRIVATE GitHub repository.\nDestination: ${destination}\nBranch: ${env.GITHUB_BRANCH?.trim() || "main"}\nPackage SHA-256: ${packageFingerprint}\nType exactly:\n${confirmation}\n> `,
      );
    } finally {
      rl.close();
    }
    if (answer.trim() !== confirmation)
      return { status: "cancelled" as const, authorization, diagnostic: "Operator confirmation did not match; no GitHub request was made" };
    const publication = await publishIntegration(
      { ...env, PUBLISH_APPROVE_PACKAGE: packageFingerprint },
      { onGitHubRequest: (method, route) => githubOperations.push(`${method} ${route}`) },
    );
    const job = obj(publication.publication);
    if (job?.state !== "remote_verified")
      return {
        status: "blocked" as const,
        authorization,
        publication,
        githubOperations,
        githubApiRequests: githubOperations.length,
        diagnostic: "Publisher did not verify the exact remote commit",
      };
    const repository = obj(job.repository);
    if (typeof repository?.html_url !== "string" || typeof job.remoteCommit !== "string")
      throw Error("Remote verification omitted repository URL or commit SHA");
    return {
      status: "published" as const,
      authorization,
      publication,
      repositoryUrl: repository.html_url,
      commitSHA: job.remoteCommit,
      githubOperations,
      githubApiRequests: githubOperations.length,
      githubMutations: ["repository creation", "Git push"],
    };
  } catch (error) {
    return {
      status: "blocked" as const,
      githubOperations,
      githubApiRequests: githubOperations.length,
      diagnostic: safeError(error),
    };
  }
}

async function resumePublication(env: NodeJS.ProcessEnv) {
  const dirs = integrationDirs(env);
  const scopedEnv = { ...env, INTEGRATION_LATEST_FILE: path.join(dirs.dataDir, "end-to-end-latest.json") };
  const { latestFile } = integrationDirs(scopedEnv);
  if (!fs.existsSync(latestFile)) throw Error("No completed candidate package is available to resume");
  const latest = JSON.parse(fs.readFileSync(latestFile, "utf8")) as {
    packageFingerprint?: string;
    runId?: string;
    product?: string;
    version?: string;
    status?: string;
  };
  if (latest.status !== "candidate_packaged" || !latest.packageFingerprint || !latest.runId || !latest.product || !latest.version)
    throw Error("Latest package record is incomplete");
  const approval = await waitForExplicitPublicationApproval(scopedEnv, latest.packageFingerprint);
  console.log(JSON.stringify({ mode: "publication-resume", candidate: latest, publication: approval }, null, 2));
  return approval.status === "published" ? 0 : approval.status === "awaiting_operator_approval" ? 0 : 1;
}

function acquireRunLock(env: NodeJS.ProcessEnv) {
  const lockFile = path.join(integrationDirs(env).dataDir, "end-to-end.lock");
  fs.mkdirSync(path.dirname(lockFile), { recursive: true, mode: 0o700 });
  let fd: number;
  try { fd = fs.openSync(lockFile, "wx", 0o600); }
  catch { throw Error("Another end-to-end run or an unresolved prior run is present; inspect data/integration/end-to-end.lock before retrying"); }
  fs.writeSync(fd, JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }) + "\n");
  fs.closeSync(fd);
  return () => fs.unlinkSync(lockFile);
}

export async function runEndToEnd(env: NodeJS.ProcessEnv = process.env) {
  if (process.argv.includes("--resume-publish")) return resumePublication(env);
  const releaseLock = acquireRunLock(env);
  try { return await runFreshEndToEnd(env); }
  finally { releaseLock(); }
}

async function runFreshEndToEnd(env: NodeJS.ProcessEnv) {
  const recovery = process.argv.includes("--resume-authorized-planning");
  const replayRecordedPlan = process.argv.includes("--replay-recorded-plan");
  if (replayRecordedPlan && !recovery) throw Error("Recorded-plan replay requires the authorized accepted-mold continuation");
  const { budget, provider, client: settings } = assertRequiredConfiguration(
    env,
    recovery ? "Lozaashenafi/harness-claude-e2e-test" : undefined,
  );
  const resume = process.argv.includes("--resume-accepted-mold") || recovery;
  const continuation = resume ? priorAcceptedMoldFailure(env, recovery) : undefined;
  const combinedBudget = integrationBudget(env);
  if (!recovery) await confirmPaidRun("Lozaashenafi/harness-library-e2e-test", combinedBudget);
  const baseDirs = integrationDirs(env);
  const integrationEnv = {
    ...env,
    INTEGRATION_LATEST_FILE: path.join(baseDirs.dataDir, "end-to-end-latest.json"),
  };
  const { runsDir, latestFile } = integrationDirs(integrationEnv);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const identity = randomUUID();
  const runId = continuation?.runId ?? `e2e-run-${identity}`;
  const orderId = continuation?.productId ?? `e2e-order-${identity}`;
  const productId = continuation?.productId ?? orderId;
  const storageDir = continuation?.storageDir ?? path.join(runsDir, `claude-openrouter-${stamp}`);
  fs.mkdirSync(storageDir, { recursive: true, mode: 0o700 });
  fs.mkdirSync(path.dirname(latestFile), { recursive: true, mode: 0o700 });
  fs.writeFileSync(latestFile, JSON.stringify({ status: "in_progress", runId, product: productId }, null, 2) + "\n", { mode: 0o600 });
  const p = await libraryFixture(env);
  const proposedOrder = {
    ...p.order,
    run_id: runId,
    order_id: orderId,
    product_id: productId,
    client_name: "Cedar Library",
    request_text: "Fulfil fictional book reservations with safe inventory and duplicate handling.",
  } as const;
  const budgetedProvider = new BudgetedProvider(provider, combinedBudget, budget.ceiling, anthropicSettings(env).maxOutputTokens);
  const runtime = openLibraryRuntime(storageDir, { local: p.local, provider: budgetedProvider });
  const order = continuation
    ? runtime.active()?.orders.originalOrder(productId)
    : proposedOrder;
  if (!order) {
    await runtime.shutdown();
    p.close();
    throw Error("The original persisted order is unavailable; refusing to synthesize a replacement");
  }
  const availableClientRequests = settings.maxRequests - (continuation?.priorOpenRouterRequests ?? 0);
  if (availableClientRequests < (continuation ? 5 : 1)) {
    await runtime.shutdown();
    p.close();
    throw Error("The remaining OpenRouter request allowance cannot complete the delivery suite; no dispatch made");
  }
  const signingSecret = "whsec_" + randomBytes(32).toString("base64");
  const server = createHttpServer({
    host: "127.0.0.1",
    port: 0,
    mcpPath: "/mcp",
    signingSecret,
    maxSignatureAgeSeconds: 300,
    runtime,
  });
  const report: Record<string, unknown> = {
    kind: "claude-openrouter-shared-run-e2e",
    startedAt: new Date().toISOString(),
    status: "running",
    identities: { runId, productId, executableVersion: null },
    models: { internal: provider.model, externalClient: settings.model },
    budget: {
      combined: { totalUsd: "50.00", internalUsd: "40.00", externalUsd: "10.00" },
      perRequestCeilingsUsd: { internal: budget.ceiling, external: settings.requestCeilingUsd },
      initialLedger: combinedBudget.snapshot(),
    },
    requirements: "Claude performs discovery and executable planning. No scripted plan fallback is configured. OpenRouter only calls the loopback MCP adapter.",
    continuation: continuation ? {
      resumedReport: path.basename(continuation.reportFile),
      acceptedMoldReused: true,
      discoveryRepeated: false,
      previousOpenRouterRequests: continuation.priorOpenRouterRequests,
      authorizedPlanningRecovery: recovery,
    } : undefined,
    externalOperations: { anthropicDispatchReservations: 0, anthropicResponsesWithRequestId: 0, openRouterDispatches: 0, githubRequests: 0, githubMutations: 0 },
  };
  let serverListening = false;
  let fixtureClosed = false;
  let runtimeStopped = false;
  let githubApiRequests = 0;
  let firstRequests = 0;
  try {
    const githubAuth = await verifyPublishingAccount(
      env,
      recovery ? "Lozaashenafi/harness-claude-e2e-test" : "Lozaashenafi/harness-library-e2e-test",
    );
    if (githubAuth.login !== "Lozaashenafi") throw Error("Authenticated GitHub account does not match the approved owner");
    githubApiRequests = githubAuth.requests;
    report["githubAuthentication"] = { authenticatedAccount: githubAuth.login, destination: githubAuth.destination, visibility: githubAuth.visibility, readOnlyRequests: githubAuth.requests };
    (report["externalOperations"] as Record<string, unknown>).githubRequests = githubAuth.requests;
    console.log(recovery
      ? "[PASS] Preflight, authorized planning recovery and read-only GitHub account check"
      : "[PASS] Preflight, paid-run confirmation and read-only GitHub account check");
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    serverListening = true;
    const address = server.address();
    if (!address || typeof address === "string") throw Error("Local MCP server did not bind");
    const adapter = new HarnessMcpAdapter(
      {
        url: `http://127.0.0.1:${address.port}/mcp`,
        signingSecret,
        maxSignatureAgeSeconds: 300,
      },
      order,
    );
    // Before the candidate exists, the external model can only inspect, submit
    // this pre-bound order, and inspect its status.
    adapter.restrictTools(["describe", "submit_order", "order_status"]);
    const external = new OpenRouterClient(
      { apiKey: settings.apiKey, model: settings.model, maxRequests: availableClientRequests, requestCeilingUsd: settings.requestCeilingUsd },
      adapter,
      fetch,
      combinedBudget,
    );
    if (continuation) {
      report["externalOrderSession"] = { reused: true, priorOrderAndStatusRequests: continuation.priorOpenRouterRequests };
      console.log("[PASS] Reusing the previously submitted order and poll; no repeated client mutation");
    } else {
      const first = await external.run(
        `The permitted MCP tool list is already discovered. Do not call describe. Submit the one pre-bound fictional order; do not invent or alter fields. Poll order_status once for order_id ${orderId}, then stop while the host completes discovery and build. Do not attempt delivery before the order is locally verified. Shared run_id: ${runId}.`,
      );
      firstRequests = first.requests;
      report["externalOrderSession"] = first;
      const submitted = first.steps.find((s) => s.call.name === "submit_order");
      const ack = submitted?.result.ok ? obj(submitted.result.result) : undefined;
      if (!submitted?.result.ok || ack?.accepted !== true || ack.product_id !== productId)
        throw Error("OpenRouter did not submit the exact pre-bound order successfully");
      const clientPoll = first.steps.find(
        (s) => s.call.name === "order_status" && obj(s.call.args)?.order_id === orderId,
      );
      if (!clientPoll?.result.ok) throw Error("OpenRouter did not poll the submitted order status");
      console.log("[PASS] External client submitted order and polled status");
    }
    await runtime.active()?.orders.waitForIdle();
    const status = runtime.orderManager.getOrderStatus(orderId);
    report["orderStatus"] = status;
    const active = runtime.active();
    if (!active) throw Error("Shared run expired before candidate verification");
    const moldHistory = new MoldStore(active.dir, order).history();
    const mold = moldHistory.find((entry) => entry.orderId === orderId);
    if (!mold) throw Error("Claude did not compile and persist a mold");
    console.log("[PASS] Claude discovery and mold compilation");
    report["mold"] = mold;
    let resumedBuild = false;
    if (!/Locally verified candidate/.test(status?.note ?? "")) {
      if (
        !continuation || status?.state !== "failed" || status.stage !== "implement" ||
        mold.disposition !== "accepted" || !mold.completeness.ready
      )
        throw Error("Claude candidate did not pass build and development verification: " + (status?.note ?? status?.state ?? "unknown"));
      let recoveryLog: ConversationStore | undefined;
      if (recovery) {
        const activeContext = runtime.active();
        if (!activeContext || activeContext.b.run !== runId || activeContext.b.product !== productId || activeContext.b.expires <= Date.now())
          throw Error("Planning recovery blocked: original run is inactive, mismatched or expired");
        recoveryLog = new ConversationStore(activeContext.dir, order);
        const prior = recoveryLog.planningRecoveryStatus();
        if (!prior) {
          const ledger = combinedBudget.snapshot();
          const internalUsed = Number(ledger.reservedUsd.internal);
          const internalLimit = Number(ledger.limitsUsd.internal);
          const requestCap = Number(budget.ceiling);
          if (ledger.blocked || internalUsed + 2 * requestCap > internalLimit || Number(ledger.reservedUsd.total) + 2 * requestCap > Number(ledger.limitsUsd.total))
            throw Error("Planning recovery blocked: combined budget cannot reserve one request and one repair");
          const grant = recoveryLog.grantPlanningRecovery({
            operator: "Loza operator authorization",
            reason: "User-approved single Claude planning recovery; maximum one proposal and one repair",
            expiresAt: new Date(activeContext.b.expires).toISOString(),
          });
          report["planningRecovery"] = { grantId: grant.grantId, maxAdditionalRequests: grant.additionalPlanningRequests, used: 0, expiresAt: grant.expiresAt };
        } else {
          if (prior.grant.expiresAt <= new Date().toISOString() || (replayRecordedPlan ? prior.usage.used !== 2 : prior.usage.used >= 2))
            throw Error(replayRecordedPlan ? "Recorded-plan replay requires the completed two-request recovery grant" : "Planning recovery allowance is exhausted or expired");
          report["planningRecovery"] = { grantId: prior.grant.grantId, maxAdditionalRequests: prior.grant.additionalPlanningRequests, used: prior.usage.used, expiresAt: prior.grant.expiresAt };
        }
      }
      let replayProposalIndex: number | undefined;
      if (replayRecordedPlan) {
        if (!recoveryLog) throw Error("Recorded-plan replay has no bound recovery conversation");
        let savedIndex = -1;
        recoveryLog.data.proposals.forEach((proposal, index) => {
          if (proposal.stage === "planning" && proposal.model === provider.model) savedIndex = index;
        });
        if (savedIndex < 0) throw Error("No saved Claude planning proposal is available for replay");
        replayProposalIndex = savedIndex;
        report["planningProposalReplay"] = { proposalIndex: replayProposalIndex, model: provider.model, dispatches: 0 };
      }
      await buildExecutable(active.dir, order, mold, p.local, { provider: budgetedProvider, replayProposalIndex });
      resumedBuild = true;
      const recovered = recoveryLog?.planningRecoveryStatus();
      if (recovered) report["planningRecovery"] = { grantId: recovered.grant.grantId, maxAdditionalRequests: recovered.grant.additionalPlanningRequests, used: recovered.usage.used, expiresAt: recovered.grant.expiresAt };
    }
    console.log(resumedBuild
      ? "[PASS] Claude executable planning and development verification (accepted mold resumed)"
      : "[PASS] Claude executable planning and development verification");
    const version = mold.version;
    report["identities"] = { runId, productId, executableVersion: version };
    const { artifacts, engine } = active.implementation();
    const executable = artifacts.load(version);
    report["executableFingerprint"] = executable.manifest.executableFingerprint;
    const evidence = reportRunEvidence(active.dir, order);
    report["discovery"] = {
      questions: evidence.questions,
      sanitizedModelProposals: evidence.proposals,
      providerUsage: evidence.usage,
      reservations: evidence.reservation,
      moldFingerprint: executable.manifest.moldFingerprint,
      validation: { state: status?.state, stage: status?.stage, note: status?.note },
      resumedBuild,
    };
    if (executable.m.productId !== productId || executable.m.runId !== runId || executable.m.version !== version)
      throw Error("Candidate run/product/version binding mismatch");

    const examination = await runtime.examineLocal(version);
    report["holdoutExamination"] = examination;
    if (!examination.assessment.passed) throw Error("Separate local holdout examination failed");
    console.log("[PASS] Separate holdout examination");
    runtime.qualifyLocal(version);
    runtime.activateExaminedLocal(version, null);
    const nowActive = artifacts.active();
    if (nowActive !== version) throw Error("The examined version did not become locally active");
    report["localActivation"] = { status: "locally_active", version: nowActive };

    adapter.restrictTools(["describe", "order_status", "deliver"]);
    const expectedArgs = [
      { product_id: productId, kind: "copy.request", virtual_now: "2026-01-02T12:00:00Z", request_id: "e2e-delivery-1", payload: { isbn: "Fictional Title", reservation: "e2e-hold-1", stock: 2 } },
      { product_id: productId, kind: "copy.request", virtual_now: "2026-01-02T12:00:00Z", request_id: "e2e-delivery-zero", payload: { isbn: "Fictional Title", reservation: "e2e-hold-zero", stock: 0 } },
      { product_id: productId, kind: "copy.request", virtual_now: "2026-01-02T12:00:00Z", request_id: "e2e-delivery-negative", payload: { isbn: "Fictional Title", reservation: "e2e-hold-negative", stock: -1 } },
      { product_id: productId, kind: "copy.request", virtual_now: "2026-01-02T12:00:00Z", request_id: "e2e-delivery-business-replay", payload: { isbn: "Fictional Title", reservation: "e2e-hold-1", stock: 2 } },
    ];
    const deliverySession = await external.run(
      `Use only product_id ${productId} and the active examined version ${version}. Send exactly these four delivery tool calls in order, using virtual_now 2026-01-02T12:00:00Z: (1) request_id e2e-delivery-1, ISBN Fictional Title, reservation e2e-hold-1, stock 2; (2) e2e-delivery-zero, reservation e2e-hold-zero, stock 0; (3) e2e-delivery-negative, reservation e2e-hold-negative, stock -1; (4) use a different request_id e2e-delivery-business-replay with exactly the same ISBN, reservation e2e-hold-1 and stock 2 as call 1. Use kind copy.request in all calls. Stop after these tool calls and summarize results. Do not call submit_order.`
    );
    report["externalDeliverySession"] = deliverySession;
    const deliveries = deliverySession.steps.filter((s) => s.call.name === "deliver");
    const deliveryArgs = deliveries.map((s) => obj(s.call.args)).filter((v): v is Obj => !!v);
    if (deliveries.length !== expectedArgs.length || !equal(deliveryArgs, expectedArgs))
      throw Error("OpenRouter did not send the four exact positive, zero, negative and business-duplicate deliveries");
    const responseAt = (index: number) => stepResult(deliveries[index]!);
    const positive1 = responseAt(0), zero = responseAt(1), negative = responseAt(2), replay = responseAt(3);
    for (const result of [positive1, zero, replay])
      if (!result || result.served_by_version !== version || result.status !== "handled")
        throw Error("A valid or identical replay delivery did not return handled from the examined version");
    if (equal(negative, positive1) || negative?.status === "handled")
      throw Error("Negative stock was incorrectly accepted");
    if (!positive1 || !replay || positive1.status !== replay.status || positive1.summary !== replay.summary || positive1.served_by_version !== replay.served_by_version)
      throw Error("Business duplicate under a different request ID did not replay its original outcome");

    const conflictArgs = {
      product_id: productId,
      kind: "copy.request",
      virtual_now: "2026-01-02T12:00:00Z",
      request_id: "e2e-delivery-1",
      payload: { isbn: "Fictional Title", reservation: "e2e-conflicting-hold", stock: 1 },
    };
    const conflictToolResult = await adapter.callTool("deliver", conflictArgs);
    const conflictResult = conflictToolResult.ok
      ? stepResult({ call: { name: "deliver", args: conflictArgs }, result: conflictToolResult })
      : undefined;
    if (!conflictToolResult.ok || conflictResult?.status === "handled")
      throw Error("Conflicting request ID reuse was incorrectly accepted");

    // Inject a malformed fictional service response for one final unique request.
    p.faults.invalid = true;
    let failureToolResult;
    try {
      failureToolResult = await adapter.callTool("deliver", {
        product_id: productId,
        kind: "copy.request",
        virtual_now: "2026-01-02T12:00:00Z",
        request_id: "e2e-service-failure",
        payload: { isbn: "Fictional Title", reservation: "e2e-hold-failure", stock: 1 },
      });
    } finally { p.faults.invalid = false; }
    report["externalServiceFailureCheck"] = { adapter: "authenticated loopback MCP", requests: 0, result: failureToolResult };
    const failureResult = failureToolResult.ok
      ? stepResult({ call: { name: "deliver", args: {} }, result: failureToolResult })
      : undefined;
    if (!failureToolResult.ok || (failureResult?.status === "handled" && failureResult.served_by_version === version))
      throw Error("Invalid service response produced a false successful delivery");
    report["externalOperations"] = {
      anthropicDispatchReservations: evidence.usage.length,
      anthropicResponsesWithRequestId: evidence.usage.filter((row: any) => typeof row.requestId === "string").length,
      openRouterDispatches: (continuation?.priorOpenRouterRequests ?? 0) + firstRequests + deliverySession.requests,
      githubRequests: githubApiRequests,
      githubMutations: 0,
    };

    const actualCalls = p.effects.slice();
    const actualPairs = actualCalls.map(([name, args]) => [name, { isbn: args.isbn, reservation: args.reservation }]);
    const expectedPairs = [
      ["book_hold", { isbn: "Fictional Title", reservation: "e2e-hold-1" }],
      ["queue_join", { isbn: "Fictional Title", reservation: "e2e-hold-zero" }],
      ["book_hold", { isbn: "Fictional Title", reservation: "e2e-hold-failure" }],
    ];
    if (!equal(actualPairs, expectedPairs)) throw Error("Observed fictional service calls or arguments differ from expected order, including the no-call rejection cases");
    const stateFile = path.join(artifacts.root, "private-state.json");
    const state = engine.db.subjects[hash("Fictional Title")];
    if (!state || state.remaining !== 1 || !fs.existsSync(stateFile))
      throw Error("Expected durable library state transition was not observed");
    report["deliveryVerification"] = {
      responses: [
        ...deliveries.map((s) => ({ request_id: obj(s.call.args)?.request_id, result: stepResult(s) })),
        { request_id: "e2e-delivery-1-conflict", result: conflictResult },
        { request_id: "e2e-service-failure", result: failureResult },
      ],
      serviceCalls: actualPairs,
      persistentState: { subject: "Fictional Title", remaining: state.remaining, stateFilePresent: true },
      duplicateSuppressed: Boolean(positive1 && replay && positive1.status === replay.status && positive1.summary === replay.summary && positive1.served_by_version === replay.served_by_version),
      conflictingIdRejected: conflictResult?.status !== "handled",
      negativeInventoryRejected: negative?.status !== "handled",
      zeroInventoryQueued: zero?.status === "handled",
      invalidServiceResponseNotReportedAsSuccess: failureResult?.status !== "handled",
      executableVersion: version,
    };
    console.log("[PASS] OpenRouter delivery behavior and persistent state verified");

    const pkg = await runtime.packageProduct(version);
    const verifiedPackage = runtime.verifyPackage(version);
    if (verifiedPackage.manifest.fingerprint !== pkg.manifest.fingerprint)
      throw Error("Package verification fingerprint mismatch");
    report["package"] = {
      fingerprint: pkg.manifest.fingerprint,
      location: pkg.dir,
      verification: verifiedPackage.manifest.verification,
      secretScan: "passed by trusted package verifier",
    };
    console.log("[PASS] Standalone package verification and secret scan");
    // Publication reopens the fictional service fixture to revalidate package
    // evidence. Release this fixture's fixed local port before those checks.
    if (serverListening) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      serverListening = false;
    }
    await runtime.shutdown();
    runtimeStopped = true;
    p.close();
    fixtureClosed = true;
    fs.writeFileSync(
      latestFile,
      JSON.stringify({ status: "candidate_packaged", storageDir, runId, product: productId, version, packageFingerprint: pkg.manifest.fingerprint }, null, 2) + "\n",
      { mode: 0o600 },
    );
    console.log("[WAITING] Exact package and private GitHub destination confirmation");
    report["publication"] = await waitForExplicitPublicationApproval(integrationEnv, pkg.manifest.fingerprint);
    const publicationStatus = obj(report["publication"])?.status;
    report["status"] = publicationStatus === "published" ? "remote_verified" : "candidate_packaged";
    const publication = obj(report["publication"]);
    report["externalOperations"] = {
      anthropicDispatchReservations: evidence.usage.length,
      anthropicResponsesWithRequestId: evidence.usage.filter((row: any) => typeof row.requestId === "string").length,
      openRouterDispatches: (continuation?.priorOpenRouterRequests ?? 0) + firstRequests + deliverySession.requests,
      githubRequests: githubApiRequests + (typeof publication?.githubApiRequests === "number" ? publication.githubApiRequests : 0),
      githubOperations: publication?.githubOperations ?? [],
      githubMutations: publication?.githubMutations ?? [],
    };
    if (publicationStatus === "published") {
      report["repositoryUrl"] = publication?.repositoryUrl;
      report["remoteCommitSHA"] = publication?.commitSHA;
    }
    report["completedAt"] = new Date().toISOString();
    (report["budget"] as Record<string, unknown>)["finalLedger"] = combinedBudget.snapshot();
    const reportFile = saveReport(`e2e-${stamp}`, report, env);
    report["reportFile"] = reportFile;
    console.log(JSON.stringify(report, null, 2));
    return publicationStatus === "blocked" ? 1 : 0;
  } catch (error) {
    report["status"] = "failed_closed";
    report["failureDiagnostics"] = safeError(error);
    const orderSession = obj(report["externalOrderSession"]);
    const deliverySession = obj(report["externalDeliverySession"]);
    let claudeReservations = 0;
    let claudeResponses = 0;
    const activeOnFailure = runtime.active();
    if (activeOnFailure) {
      try {
        const evidence = reportRunEvidence(activeOnFailure.dir, order);
        claudeReservations = evidence.usage.length;
        claudeResponses = evidence.usage.filter((row: any) => typeof row.requestId === "string").length;
        report["discoveryDiagnostics"] = {
          questions: evidence.questions,
          sanitizedModelProposals: evidence.proposals,
          providerUsage: evidence.usage,
          reservations: evidence.reservation,
          molds: evidence.molds,
        };
      } catch {
        /* Keep the original failure if recovery diagnostics are unavailable. */
      }
    }
    report["externalOperations"] = {
      anthropicDispatchReservations: claudeReservations,
      anthropicResponsesWithRequestId: claudeResponses,
      openRouterDispatches:
        (continuation?.priorOpenRouterRequests ?? 0) +
        firstRequests +
        (typeof deliverySession?.requests === "number" ? deliverySession.requests : 0),
      githubRequests: githubApiRequests,
      githubMutations: 0,
    };
    report["completedAt"] = new Date().toISOString();
    (report["budget"] as Record<string, unknown>)["finalLedger"] = combinedBudget.snapshot();
    const reportFile = saveReport(`e2e-${stamp}`, report, env);
    report["reportFile"] = reportFile;
    console.log(JSON.stringify(report, null, 2));
    return 1;
  } finally {
    if (serverListening) await new Promise<void>((resolve) => server.close(() => resolve()));
    if (!runtimeStopped) await runtime.shutdown();
    if (!fixtureClosed) p.close();
  }
}

if (process.argv[1]?.endsWith("end-to-end.ts")) {
  runEndToEnd()
    .then((code) => (process.exitCode = code))
    .catch((error) => {
      console.error(safeError(error));
      process.exitCode = 1;
    });
}

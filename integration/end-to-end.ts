import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import { once } from "node:events";
import { randomBytes, randomUUID } from "node:crypto";
import readline from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { configuredProvider } from "../src/models/configured.js";
import { budgetSettings } from "../src/models/budget.js";
import { openRouterSettings } from "../clients/openrouter/configuration.js";
import { OpenRouterClient, type OpenRouterStep } from "../clients/openrouter/model-client.js";
import { HarnessMcpAdapter } from "../clients/gemini/mcp-client.js";
import { createHttpServer } from "../src/server.js";
import { MoldStore } from "../src/mold/store.js";
import { hash } from "../src/discovery/conversation-store.js";
import { authorizePublication } from "./authorize.js";
import { publishIntegration } from "./publish.js";
import { preflight } from "./preflight.js";
import {
  integrationDirs,
  libraryFixture,
  openLibraryRuntime,
  reportRunEvidence,
  saveReport,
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

function assertRequiredConfiguration(env: NodeJS.ProcessEnv) {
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
  const client = openRouterSettings(env);
  if (!client.enabled) throw Error("Set OPENROUTER_CLIENT_ENABLED=true explicitly");
  return { budget, provider, client };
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

export async function runEndToEnd(env: NodeJS.ProcessEnv = process.env) {
  if (process.argv.includes("--resume-publish")) return resumePublication(env);
  const { budget, provider, client: settings } = assertRequiredConfiguration(env);
  const baseDirs = integrationDirs(env);
  const integrationEnv = {
    ...env,
    INTEGRATION_LATEST_FILE: path.join(baseDirs.dataDir, "end-to-end-latest.json"),
  };
  const { runsDir, latestFile } = integrationDirs(integrationEnv);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const identity = randomUUID();
  const runId = `e2e-run-${identity}`;
  const orderId = `e2e-order-${identity}`;
  const productId = orderId;
  const storageDir = path.join(runsDir, `claude-openrouter-${stamp}`);
  fs.mkdirSync(storageDir, { recursive: true, mode: 0o700 });
  fs.mkdirSync(path.dirname(latestFile), { recursive: true, mode: 0o700 });
  fs.writeFileSync(latestFile, JSON.stringify({ status: "in_progress", runId, product: productId }, null, 2) + "\n", { mode: 0o600 });
  const p = await libraryFixture(env);
  const order = {
    ...p.order,
    run_id: runId,
    order_id: orderId,
    product_id: productId,
    client_name: "Cedar Library",
    request_text: "Fulfil fictional book reservations with safe inventory and duplicate handling.",
  } as const;
  const runtime = openLibraryRuntime(storageDir, { local: p.local, provider });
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
    budget: { kind: budget.kind, budgetUsd: budget.budget, requestCeilingUsd: budget.ceiling },
    requirements: "Claude performs discovery and executable planning. No scripted plan fallback is configured. OpenRouter only calls the loopback MCP adapter.",
    externalOperations: { anthropicRequests: 0, openRouterRequests: 0, githubRequests: 0, githubMutations: 0 },
  };
  let serverListening = false;
  let fixtureClosed = false;
  let runtimeStopped = false;
  try {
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
      { apiKey: settings.apiKey, model: settings.model, maxRequests: settings.maxRequests },
      adapter,
    );
    const first = await external.run(
      `The permitted MCP tool list is already discovered. Do not call describe. Submit the one pre-bound fictional order; do not invent or alter fields. Poll order_status once for order_id ${orderId}, then stop while the host completes discovery and build. Do not attempt delivery before the order is locally verified. Shared run_id: ${runId}.`,
    );
    report["externalOrderSession"] = first;
    const submitted = first.steps.find((s) => s.call.name === "submit_order");
    const ack = submitted?.result.ok ? obj(submitted.result.result) : undefined;
    if (!submitted?.result.ok || ack?.accepted !== true || ack.product_id !== productId)
      throw Error("OpenRouter did not submit the exact pre-bound order successfully");
    const clientPoll = first.steps.find(
      (s) => s.call.name === "order_status" && obj(s.call.args)?.order_id === orderId,
    );
    if (!clientPoll?.result.ok) throw Error("OpenRouter did not poll the submitted order status");
    await runtime.active()?.orders.waitForIdle();
    const status = runtime.orderManager.getOrderStatus(orderId);
    report["orderStatus"] = status;
    const active = runtime.active();
    if (!active) throw Error("Shared run expired before candidate verification");
    const moldHistory = new MoldStore(active.dir, order).history();
    const mold = moldHistory.find((entry) => entry.orderId === orderId);
    if (!mold) throw Error("Claude did not compile and persist a mold");
    report["mold"] = mold;
    if (!/Locally verified candidate/.test(status?.note ?? ""))
      throw Error("Claude candidate did not pass build and development verification: " + (status?.note ?? status?.state ?? "unknown"));
    const version = mold.version;
    report["identities"] = { runId, productId, executableVersion: version };
    const { artifacts, engine } = active.implementation();
    const executable = artifacts.load(version);
    report["executableFingerprint"] = executable.manifest.executableFingerprint;
    const evidence = reportRunEvidence(active.dir, order);
    report["discovery"] = {
      questions: evidence.questions,
      providerUsage: evidence.usage,
      reservations: evidence.reservation,
      moldFingerprint: executable.manifest.moldFingerprint,
      validation: { state: status?.state, stage: status?.stage, note: status?.note },
    };
    if (executable.m.productId !== productId || executable.m.runId !== runId || executable.m.version !== version)
      throw Error("Candidate run/product/version binding mismatch");

    const examination = await runtime.examineLocal(version);
    report["holdoutExamination"] = examination;
    if (!examination.assessment.passed) throw Error("Separate local holdout examination failed");
    runtime.qualifyLocal(version);
    runtime.activateExaminedLocal(version, null);
    const nowActive = artifacts.active();
    if (nowActive !== version) throw Error("The examined version did not become locally active");
    report["localActivation"] = { status: "locally_active", version: nowActive };

    adapter.restrictTools(["describe", "order_status", "deliver"]);
    const deliverySession = await external.run(
      `Use only product_id ${productId}, which is the locally examined and active version ${version}. Submit two distinct fictional copy.request deliveries for the same ISBN "Fictional Title": request_id e2e-delivery-1 with reservation e2e-hold-1 and stock 2; request_id e2e-delivery-2 with reservation e2e-hold-2 and stock 1. Then resend the first delivery with the exact same request_id and exact same input to test replay. Use virtual_now 2026-01-02T12:00:00Z. Report tool results. Do not call submit_order.`,
    );
    report["externalDeliverySession"] = deliverySession;
    report["externalOperations"] = {
      anthropicRequests: evidence.usage.length,
      openRouterRequests: first.requests + deliverySession.requests,
      githubRequests: 0,
      githubMutations: 0,
    };
    const deliveries = deliverySession.steps.filter((s) => s.call.name === "deliver");
    const deliveryArgs = deliveries.map((s) => obj(s.call.args)).filter((v): v is Obj => !!v);
    const deliveredIds = deliveryArgs.map((a) => a.request_id).filter((v): v is string => typeof v === "string");
    const expectedArgs = [
      { product_id: productId, kind: "copy.request", virtual_now: "2026-01-02T12:00:00Z", request_id: "e2e-delivery-1", payload: { isbn: "Fictional Title", reservation: "e2e-hold-1", stock: 2 } },
      { product_id: productId, kind: "copy.request", virtual_now: "2026-01-02T12:00:00Z", request_id: "e2e-delivery-2", payload: { isbn: "Fictional Title", reservation: "e2e-hold-2", stock: 1 } },
    ];
    if (deliveries.length < 3 || deliveries.length > 4) throw Error("OpenRouter did not perform two unique deliveries plus an identical replay");
    for (const args of deliveryArgs) {
      if (!expectedArgs.some((expected) => equal(args, expected)))
        throw Error("OpenRouter delivery arguments did not match the exact fictional verification inputs");
    }
    if (!deliveredIds.includes("e2e-delivery-1") || !deliveredIds.includes("e2e-delivery-2") || new Set(deliveredIds).size !== 2)
      throw Error("OpenRouter did not submit both expected request IDs and replay one duplicate");
    const perId = new Map<string, Obj>();
    for (const args of deliveryArgs) {
      const id = String(args.request_id);
      if (perId.has(id) && !equal(perId.get(id), args)) throw Error("Conflicting request ID reuse detected");
      perId.set(id, args);
    }
    for (const step of deliveries) {
      const result = stepResult(step);
      if (!step.result.ok || result?.status !== "handled" || result.served_by_version !== version)
        throw Error("Delivery response was not a handled response from the examined version");
    }
    const actualCalls = p.effects.slice();
    if (actualCalls.length !== 2 || actualCalls.some(([name]) => name !== "book_hold"))
      throw Error("Fictional service effects did not contain exactly one book_hold per unique delivery");
    const actualPairs = actualCalls.map(([name, args]) => [name, { isbn: args.isbn, reservation: args.reservation }]);
    const expectedPairs = [
      ["book_hold", { isbn: "Fictional Title", reservation: "e2e-hold-1" }],
      ["book_hold", { isbn: "Fictional Title", reservation: "e2e-hold-2" }],
    ];
    if (!equal(actualPairs, expectedPairs)) throw Error("Observed fictional service calls or arguments differ from expected calls");
    const stateFile = path.join(artifacts.root, "private-state.json");
    const state = engine.db.subjects[hash("Fictional Title")];
    if (!state || state.remaining !== 0 || !fs.existsSync(stateFile))
      throw Error("Expected durable library state transition was not observed");
    report["deliveryVerification"] = {
      responses: deliveries.map((s) => ({ request_id: obj(s.call.args)?.request_id, result: stepResult(s) })),
      serviceCalls: actualPairs,
      persistentState: { subject: "Fictional Title", remaining: state.remaining, stateFilePresent: true },
      duplicateSuppressed: deliveries.length - new Set(deliveredIds).size === 1,
      executableVersion: version,
    };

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
    report["publication"] = await waitForExplicitPublicationApproval(integrationEnv, pkg.manifest.fingerprint);
    const publicationStatus = obj(report["publication"])?.status;
    report["status"] = publicationStatus === "published" ? "remote_verified" : "candidate_packaged";
    const publication = obj(report["publication"]);
    report["externalOperations"] = {
      anthropicRequests: evidence.usage.length,
      openRouterRequests: first.requests + deliverySession.requests,
      githubRequests: typeof publication?.githubApiRequests === "number" ? publication.githubApiRequests : 0,
      githubOperations: publication?.githubOperations ?? [],
      githubMutations: publication?.githubMutations ?? [],
    };
    if (publicationStatus === "published") {
      report["repositoryUrl"] = publication?.repositoryUrl;
      report["remoteCommitSHA"] = publication?.commitSHA;
    }
    report["completedAt"] = new Date().toISOString();
    const reportFile = saveReport(`e2e-${stamp}`, report, env);
    report["reportFile"] = reportFile;
    console.log(JSON.stringify(report, null, 2));
    return publicationStatus === "blocked" ? 1 : 0;
  } catch (error) {
    report["status"] = "failed_closed";
    report["failureDiagnostics"] = safeError(error);
    const orderSession = obj(report["externalOrderSession"]);
    const deliverySession = obj(report["externalDeliverySession"]);
    let claudeRequests = 0;
    const activeOnFailure = runtime.active();
    if (activeOnFailure) {
      try {
        const evidence = reportRunEvidence(activeOnFailure.dir, order);
        claudeRequests = evidence.usage.length;
        report["discoveryDiagnostics"] = {
          questions: evidence.questions,
          providerUsage: evidence.usage,
          reservations: evidence.reservation,
          molds: evidence.molds,
        };
      } catch {
        /* Keep the original failure if recovery diagnostics are unavailable. */
      }
    }
    report["externalOperations"] = {
      anthropicRequests: claudeRequests,
      openRouterRequests:
        (typeof orderSession?.requests === "number" ? orderSession.requests : 0) +
        (typeof deliverySession?.requests === "number" ? deliverySession.requests : 0),
      githubRequests: 0,
      githubMutations: 0,
    };
    report["completedAt"] = new Date().toISOString();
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

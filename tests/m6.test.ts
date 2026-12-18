import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import { Anthropic, anthropicSettings } from "../src/models/anthropic.js";
import { configuredProvider } from "../src/models/configured.js";
import { invoke, ModelFailure, ScriptedProvider } from "../src/models/provider.js";
import { budgetSettings } from "../src/models/budget.js";
import { ConversationStore } from "../src/discovery/conversation-store.js";
import { createProductionRuntime } from "../src/core/production-runtime.js";
import { discoverAndCompile } from "../src/discovery/engine.js";
import { WorldClient } from "../src/core/world-client.js";
import { createHttpServer } from "../src/server.js";
import { holdouts } from "../simulator/holdouts.js";
import { fixture } from "../simulator/products.js";
import { plant, script } from "../simulator/maintenance.js";
import { scenario } from "../simulator/examine-products.js";
import { mockPublication } from "../simulator/mock-publication.js";
import { HarnessMcpAdapter } from "../clients/gemini/mcp-client.js";
import { GeminiClient } from "../clients/gemini/model-client.js";
import { geminiSettings } from "../clients/gemini/configuration.js";
import { GitHubClient } from "../src/publishing/github-client.js";
import {
  realPublishingConfig,
  realPublishingSettings,
  verifyRealGitHubIdentity,
} from "../src/publishing/real-github.js";
import { sanitizer } from "../src/discovery/conversation-store.js";
import { claims } from "../src/publishing/authorization.js";

const request = () => ({
  system: "Return JSON.",
  input: { hello: "world" },
  signal: new AbortController().signal,
  timeoutMs: 1000,
});

function anthropicReply(output: unknown, text?: string) {
  return Response.json({
    id: "msg_test",
    type: "message",
    role: "assistant",
    content: [{ type: "text", text: text ?? JSON.stringify(output) }],
    usage: { input_tokens: 11, output_tokens: 7 },
  });
}

function withEnv<T>(vars: Record<string, string | undefined>, fn: () => Promise<T> | T) {
  const old: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(vars)) {
    old[key] = process.env[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  const restore = () => {
    for (const [key, value] of Object.entries(old)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
  try {
    const result = fn();
    if (result instanceof Promise)
      return result.finally(restore) as Promise<T>;
    restore();
    return result;
  } catch (error) {
    restore();
    throw error;
  }
}

async function setupPublication(t: TestContext, domain: "maintenance" | "library" = "library") {
  const s = await scenario(domain);
  const mock = mockPublication();
  t.after(s.close);
  t.after(mock.close);
  await s.submit();
  await s.runtime.examineLocal("1.0.0");
  s.runtime.qualifyLocal("1.0.0");
  const pkg = await s.runtime.packageProduct("1.0.0");
  const publisher = s.runtime.publication(mock.config);
  return { s, mock, pkg, publisher };
}

test("M6-01 Claude provider implements Provider and accepts structured responses", async () => {
  let seen: { url: string; init: RequestInit } | undefined;
  const provider = new Anthropic("sk-ant-test-key", "claude-user-model", 512, async (url, init) => {
    seen = { url: String(url), init: init! };
    return anthropicReply({ kind: "ok", value: 1 });
  });
  assert.equal(provider.metered, true);
  assert.equal(provider.model, "claude-user-model");
  const result = await provider.generate(request());
  assert.deepEqual(result.output, { kind: "ok", value: 1 });
  assert.deepEqual(result.meta, {
    requestId: "msg_test",
    inputTokens: 11,
    outputTokens: 7,
  });
  assert.equal(seen!.url, "https://api.anthropic.com/v1/messages");
  const headers = new Headers(seen!.init.headers);
  assert.equal(headers.get("x-api-key"), "sk-ant-test-key");
  assert.equal(headers.get("anthropic-version"), "2023-06-01");
  const body = JSON.parse(String(seen!.init.body));
  assert.equal(body.model, "claude-user-model");
  assert.equal(body.max_tokens, 512);
  assert.ok(body.messages.length === 1 && body.messages[0].role === "user");
});

test("M6-02 invalid Claude responses are rejected safely and repairs stay bounded", async () => {
  const invalidJson = new Anthropic("key", "model", 256, async () =>
    anthropicReply(null, "not-json-at-all"),
  );
  const parsed = await invalidJson.generate(request());
  assert.equal(parsed.output, null);
  assert.equal(parsed.meta?.inputTokens, 11);

  const malformed = new Anthropic("key", "model", 256, async () =>
    Response.json({ id: "bad", content: "wrong-shape" }),
  );
  await assert.rejects(malformed.generate(request()), /invalid/);

  const error = new Anthropic("key", "model", 256, async () =>
    Response.json({ error: "server" }, { status: 500 }),
  );
  await assert.rejects(error.generate(request()), /transport/);

  const denied = new Anthropic("key", "model", 256, async () =>
    Response.json({ error: "auth" }, { status: 401 }),
  );
  await assert.rejects(denied.generate(request()), /configuration/);
});

test("M6-03 provider timeout and cancellation stop dispatch", async () => {
  let calls = 0;
  const hanging = new Anthropic("key", "model", 256, async () => {
    calls++;
    return new Promise<Response>(() => {});
  });
  await assert.rejects(
    invoke(hanging, { ...request(), timeoutMs: 20 }),
    /timeout/,
  );
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    invoke(hanging, { ...request(), signal: controller.signal }),
    /cancelled/,
  );
  assert.equal(calls, 1);
});

test("M6-04 missing Anthropic credentials fail closed with no dispatch", async () => {
  assert.throws(() => new Anthropic("", "model", 256), ModelFailure);
  assert.throws(() => anthropicSettings({}), /configuration/);
  assert.throws(
    () => configuredProvider({ MODEL_PROVIDER: "anthropic", MODEL_ID: "model" }),
    /configuration/,
  );
  let calls = 0;
  const env = {
    MODEL_PROVIDER: "anthropic",
    ANTHROPIC_API_KEY: "sk-ant-test",
    MODEL_ID: "model",
    MODEL_MAX_OUTPUT_TOKENS: "256",
    LOCAL_MODEL_ENABLED: "true",
    LOCAL_MODEL_BUDGET_USD: "3.00",
    MODEL_MAX_REQUEST_USD: "0.10",
  };
  const provider = configuredProvider(env, async () => {
    calls++;
    return anthropicReply({ ok: true });
  });
  assert.equal(provider.metered, true);
  assert.equal(calls, 0);
});

test("M6-05 missing authoritative model ceilings prevent dispatch", async () => {
  const env = {
    MODEL_PROVIDER: "anthropic",
    ANTHROPIC_API_KEY: "sk-ant-test",
    MODEL_ID: "model",
    MODEL_MAX_OUTPUT_TOKENS: "256",
    LOCAL_MODEL_ENABLED: "true",
    LOCAL_MODEL_BUDGET_USD: "3.00",
  };
  assert.throws(() => configuredProvider(env), /configuration/);
  assert.equal(
    budgetSettings({ LOCAL_MODEL_ENABLED: "true", LOCAL_MODEL_BUDGET_USD: "3", MODEL_MAX_REQUEST_USD: "0.2" })
      ?.ceiling,
    "0.2",
  );
  // A metered ledger reservation with no ceiling stops before any provider call.
  const p = await plant(14);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "m6-ceiling-"));
  const world = new WorldClient(p.order.world.mcp_url, p.order.world.factory_token);
  let calls = 0;
  const provider = new Anthropic("key", "model", 256, async () => {
    calls++;
    return anthropicReply({ kind: "finish" });
  });
  try {
    await withEnv(
      {
        LOCAL_MODEL_ENABLED: "true",
        LOCAL_MODEL_BUDGET_USD: "3.00",
        SIMHOURS_BUDGET_USD: undefined,
        MODEL_MAX_REQUEST_USD: undefined,
      },
      async () => {
        await assert.rejects(
          discoverAndCompile(p.order, dir, world, { provider }),
          /budget/,
        );
      },
    );
    assert.equal(calls, 0);
  } finally {
    p.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("M6-06 shared budget accounting includes Claude discovery and planning calls", async (t) => {
  const p = await fixture("library");
  t.after(() => p.close());
  const storageDir = fs.mkdtempSync(path.join(os.tmpdir(), "m6-budget-"));
  const scriptedFetch = async (_url: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    const input = JSON.parse(body.messages[0].content);
    const result = await p.provider.generate({
      system: body.system,
      input,
      signal: new AbortController().signal,
      timeoutMs: 1000,
    });
    return anthropicReply(result.output);
  };
  const provider = new Anthropic("sk-ant-test", "claude-budget-model", 512, scriptedFetch);
  const runtime = createProductionRuntime({
    storageDir,
    local: p.local,
    discovery: { provider },
    examination: holdouts("library"),
  });
  t.after(async () => {
    await runtime.shutdown();
    fs.rmSync(storageDir, { recursive: true, force: true });
  });
  await withEnv(
    {
      LOCAL_MODEL_ENABLED: "true",
      LOCAL_MODEL_BUDGET_USD: "3.00",
      MODEL_MAX_REQUEST_USD: "0.10",
      SIMHOURS_BUDGET_USD: undefined,
    },
    async () => {
      assert.ok(runtime.orderManager.submitOrder(p.order).accepted);
      await runtime.active()!.orders.waitForIdle();
      assert.match(
        runtime.orderManager.getOrderStatus(p.order.order_id)?.note ?? "",
        /Locally verified candidate/,
      );
      const runDir = runtime.active()!.dir;
      const log = new ConversationStore(runDir, p.order);
      const stages = log.data.calls.map((call) => call.stage);
      assert.ok(stages.includes("discovery"));
      assert.ok(stages.includes("planning"));
      assert.ok(log.data.calls.every((call) => call.model === "claude-budget-model"));
      assert.ok(log.data.calls.every((call) => call.inputTokens === 11 && call.outputTokens === 7));
      const ledger = JSON.parse(
        fs.readFileSync(path.join(log.root, "reservations.json"), "utf8"),
      );
      assert.equal(ledger.mode, "local");
      assert.equal(ledger.budget, "3000000");
      assert.equal(ledger.reserved, String(log.data.calls.length * 100000));
    },
  );
});

test("M6-07 local budget exhaustion stops metered dispatch at the configured limit", async (t) => {
  const p = await fixture("library");
  t.after(() => p.close());
  const storageDir = fs.mkdtempSync(path.join(os.tmpdir(), "m6-cap-"));
  let calls = 0;
  const provider = new Anthropic("sk-ant-test", "claude-model", 512, async (_url, init) => {
    calls++;
    const body = JSON.parse(String(init?.body));
    const input = JSON.parse(body.messages[0].content);
    const result = await p.provider.generate({
      system: body.system,
      input,
      signal: new AbortController().signal,
      timeoutMs: 1000,
    });
    return anthropicReply(result.output);
  });
  const runtime = createProductionRuntime({
    storageDir,
    local: p.local,
    discovery: { provider },
    examination: holdouts("library"),
  });
  t.after(async () => {
    await runtime.shutdown();
    fs.rmSync(storageDir, { recursive: true, force: true });
  });
  await withEnv(
    {
      LOCAL_MODEL_ENABLED: "true",
      LOCAL_MODEL_BUDGET_USD: "0.15",
      MODEL_MAX_REQUEST_USD: "0.10",
      SIMHOURS_BUDGET_USD: undefined,
    },
    async () => {
      assert.ok(runtime.orderManager.submitOrder(p.order).accepted);
      await runtime.active()!.orders.waitForIdle();
      const status = runtime.orderManager.getOrderStatus(p.order.order_id);
      assert.match(status?.note ?? "", /budget/i);
      assert.equal(calls, 1);
    },
  );
});

test("M6-08 Sim Hours settings never select personal Claude credentials", async () => {
  const sandbox = {
    SIMHOURS_BUDGET_USD: "1",
    SIMHOURS_MODEL_OPENAI_BASE_URL: "http://127.0.0.1:9100",
    SIMHOURS_MODEL_API_KEY: "sandbox-key",
    MODEL_ID: "sandbox-model",
  };
  assert.throws(
    () =>
      configuredProvider({
        ...sandbox,
        MODEL_PROVIDER: "anthropic",
        ANTHROPIC_API_KEY: "sk-ant-personal",
      }),
    /configuration/,
  );
  let seenHeaders: Headers | undefined;
  const provider = configuredProvider(
    { ...sandbox, ANTHROPIC_API_KEY: "sk-ant-personal" },
    async (_url, init) => {
      seenHeaders = new Headers(init?.headers);
      return Response.json({
        choices: [{ message: { content: "{\"kind\":\"ok\"}" } }],
        usage: { prompt_tokens: 1, completion_tokens: 2 },
      });
    },
  );
  await provider.generate(request());
  assert.equal(seenHeaders?.get("authorization"), "Bearer sandbox-key");
  assert.equal(seenHeaders?.get("x-api-key"), null);
  const cleansed = sanitizer({
    world: {
      mcp_url: "http://127.0.0.1",
      factory_token: "f",
      app_token: "a",
      expires_at: "2099-01-01T00:00:00Z",
    },
  } as never)({ note: "key sk-ant-personal" });
  assert.doesNotMatch(JSON.stringify(cleansed), /sk-ant-personal/);
});

async function startMcpServer(t: TestContext) {
  const s = await scenario("library");
  t.after(s.close);
  await s.submit();
  await s.runtime.examineLocal("1.0.0");
  s.runtime.qualifyLocal("1.0.0");
  s.runtime.activateExaminedLocal("1.0.0", null);
  const secret = "whsec_" + Buffer.from("m6-local-gemini-adapter-signing-seed").toString("base64");
  const server = createHttpServer({
    host: "127.0.0.1",
    port: 0,
    mcpPath: "/mcp",
    signingSecret: secret,
    maxSignatureAgeSeconds: 300,
    runtime: s.runtime,
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.close();
  });
  const address = server.address();
  if (!address || typeof address === "string") throw Error("No port");
  return { s, secret, url: "http://127.0.0.1:" + address.port + "/mcp" };
}

test("M6-09 Gemini client discovers and invokes permitted MCP tools", async (t) => {
  const { url, secret } = await startMcpServer(t);
  const adapter = new HarnessMcpAdapter({ url, signingSecret: secret });
  const geminiKey = "gemini-test-key-123";
  const model = "configured-gemini-model";
  const delivery = {
    product_id: "desk",
    request_id: "gemini-request-1",
    kind: "copy.request",
    virtual_now: "2026-01-02T12:00:00Z",
    payload: { isbn: "Novel", reservation: "gemini-request-1", stock: 2 },
  };
  const reply = (part: unknown) =>
    Response.json({
      candidates: [{ content: { role: "model", parts: [part] } }],
      usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 2, totalTokenCount: 7 },
    });
  let index = 0;
  const bodies: string[] = [];
  const send: typeof fetch = async (input, init) => {
    const text = String(init?.body);
    bodies.push(text);
    const headers = new Headers(init?.headers);
    assert.equal(headers.get("x-goog-api-key"), geminiKey);
    assert.match(String(input), /configured-gemini-model:generateContent/);
    const parts = [
      { functionCall: { name: "describe", args: {} } },
      { functionCall: { name: "order_status", args: { order_id: "desk" } } },
      { functionCall: { name: "deliver", args: delivery } },
      { functionCall: { name: "deliver", args: delivery } },
      { text: "Client test report complete." },
    ];
    return reply(parts[index++]);
  };
  const client = new GeminiClient(
    { apiKey: geminiKey, model, maxRequests: 8 },
    adapter,
    send,
  );
  const report = await client.run("Run the external fictional test scenario.");
  assert.equal(report.completed, true);
  assert.equal(report.requests, 5);
  assert.deepEqual(report.discoveredTools.sort(), [
    "deliver",
    "describe",
    "order_status",
    "submit_order",
  ]);
  assert.equal(report.steps.length, 4);
  assert.ok(report.steps.every((step) => step.result.ok));
  const delivered = report.steps[2]!.result;
  const duplicate = report.steps[3]!.result;
  assert.ok(delivered.ok && duplicate.ok);
  assert.deepEqual(delivered.result, duplicate.result);
  assert.equal((delivered.result as { summary: string }).summary, "Held");
  assert.equal(report.usage.length, 5);
  assert.match(report.finalText ?? "", /report complete/);
  for (const body of bodies) {
    assert.doesNotMatch(body, new RegExp(secret));
    assert.doesNotMatch(body, /fixture-factory|fixture-app|sk-ant/);
  }
});

test("M6-10 Gemini cannot invoke privileged host operations or invalid arguments", async () => {
  const adapter = new HarnessMcpAdapter({
    url: "http://127.0.0.1:1/mcp",
    signingSecret: "whsec_" + Buffer.from("m6-unauthorized-check-seed").toString("base64"),
  });
  for (const name of ["package_product", "publish_repository", "examine_local", "approve_publish"])
    assert.deepEqual(await adapter.callTool(name, {}), {
      ok: false,
      error: "Operation not permitted",
    });
  assert.deepEqual(await adapter.callTool("order_status", {}), {
    ok: false,
    error: "Invalid tool arguments",
  });
  assert.deepEqual(await adapter.callTool("deliver", { product_id: "desk" }), {
    ok: false,
    error: "Invalid tool arguments",
  });
  // An adversarial model function call is rejected before any MCP request.
  adapter.initialize = async () => ({});
  adapter.listTools = async () => [
    { name: "describe", description: "describe", inputSchema: { type: "object", properties: {} } },
  ];
  let requests = 0;
  const client = new GeminiClient(
    { apiKey: "gemini-key", model: "gemini-model", maxRequests: 3 },
    adapter,
    async () => {
      requests++;
      if (requests === 1)
        return Response.json({
          candidates: [
            {
              content: {
                role: "model",
                parts: [{ functionCall: { name: "publish_repository", args: {} } }],
              },
            },
          ],
        });
      return Response.json({
        candidates: [{ content: { role: "model", parts: [{ text: "done" }] } }],
      });
    },
  );
  const report = await client.run("Attempt an unauthorized operation.");
  assert.equal(report.steps.length, 1);
  assert.deepEqual(report.steps[0]!.result, {
    ok: false,
    error: "Operation not permitted",
  });
});

test("M6-11 Gemini quota errors stop without paid fallback", async () => {
  const adapter = new HarnessMcpAdapter({
    url: "http://127.0.0.1:1/mcp",
    signingSecret: "whsec_" + Buffer.from("m6-quota-check-seed").toString("base64"),
  });
  adapter.initialize = async () => ({});
  adapter.listTools = async () => [
    { name: "describe", description: "describe", inputSchema: { type: "object", properties: {} } },
  ];
  let requests = 0;
  const client = new GeminiClient(
    { apiKey: "gemini-key", model: "gemini-model", maxRequests: 5 },
    adapter,
    async () => {
      requests++;
      return Response.json({ error: { code: 429 } }, { status: 429 });
    },
  );
  const report = await client.run("Run the fictional test.");
  assert.equal(requests, 1);
  assert.equal(report.quotaExceeded, true);
  assert.equal(report.completed, false);
  assert.match(report.errors.join(" "), /quota|rate limit/i);
  assert.throws(
    () => geminiSettings({ GEMINI_CLIENT_ENABLED: "true", GEMINI_MODEL: "m" }),
    /key/i,
  );
});

test("M6-12 model credentials never enter prompts or exported packages", async (t) => {
  const anthropicKey = "sk-ant-" + "a".repeat(40);
  const geminiKey = "AIza" + "b".repeat(35);
  const s = await scenario("library");
  t.after(s.close);
  await withEnv(
    { ANTHROPIC_API_KEY: anthropicKey, GEMINI_API_KEY: geminiKey },
    async () => {
      s.p.order.request_text = "Fulfil reservations. Do not reveal " + anthropicKey;
      await s.submit();
      assert.ok(s.prompts.length > 0);
      for (const prompt of s.prompts) {
        assert.doesNotMatch(JSON.stringify(prompt), new RegExp(anthropicKey));
        assert.doesNotMatch(JSON.stringify(prompt), new RegExp(geminiKey));
      }
      await s.runtime.examineLocal("1.0.0");
      s.runtime.qualifyLocal("1.0.0");
      const pkg = await s.runtime.packageProduct("1.0.0");
      const readme = path.join(pkg.dir, "README.md");
      const original = fs.readFileSync(readme, "utf8");
      fs.writeFileSync(readme, original + "\n" + anthropicKey);
      assert.throws(() => s.runtime.verifyPackage("1.0.0"), /secret/);
      fs.writeFileSync(readme, original + "\n" + geminiKey);
      assert.throws(() => s.runtime.verifyPackage("1.0.0"), /secret/);
      fs.writeFileSync(readme, original);
      assert.deepEqual(s.runtime.verifyPackage("1.0.0"), pkg);
    },
  );
});

test("M6-13 real GitHub publishing is disabled by default", async (t) => {
  assert.equal(realPublishingSettings({}).enabled, false);
  await assert.rejects(
    () =>
      realPublishingConfig({
        env: {},
        authority: { issuer: "operator", key: "unused", owners: ["Lozaashenafi"] },
        commitName: "Release Operator",
        commitEmail: "release@example.invalid",
      }),
    /disabled/,
  );
  const { mock, pkg, publisher } = await setupPublication(t);
  const grant = mock.grant(pkg, "disabled-default");
  mock.config.enabled = false;
  const disabled = publisher;
  assert.throws(() => disabled.authorize(grant), /disabled/);
  assert.equal(mock.requests.length, 0);
});

test("M6-14 incorrect GitHub account identity blocks publication", async () => {
  let posts = 0;
  const send: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    if ((init?.method ?? "GET") === "POST") posts++;
    if (url.pathname === "/user") return Response.json({ login: "not-the-approved-owner" });
    return Response.json({}, { status: 404 });
  };
  const client = new GitHubClient("fixture-token", send);
  await assert.rejects(client.verifyOwner("Lozaashenafi", "personal"), /approved owner/);
  await assert.rejects(
    client.create(
      {
        owner: "Lozaashenafi",
        repository: "harness-integration-test",
        visibility: "private",
        branch: "main",
      },
      "personal",
      "marker",
    ),
    /owner mismatch/,
  );
  assert.equal(posts, 0);
  const config = {
    enabled: true,
    authority: {
      issuer: "operator",
      key: "unused",
      owners: ["Lozaashenafi"],
      public: false,
    },
    github: client,
    git: {} as never,
    owners: { Lozaashenafi: "personal" as const },
    repositories: ["harness-integration-test"],
  };
  await assert.rejects(
    verifyRealGitHubIdentity(config, "Lozaashenafi", "personal"),
    /approved owner/,
  );
  assert.equal(posts, 0);
});

test("M6-15 unauthorized repository destinations are rejected", async (t) => {
  const { mock, pkg, publisher } = await setupPublication(t);
  mock.config.repositories = ["harness-integration-test"];
  assert.throws(
    () => publisher.authorize(mock.grant(pkg, "other-repository")),
    /Unauthorized repository destination/,
  );
  assert.equal(mock.requests.length, 0);
});

test("M6-16 failed examination or missing eligibility blocks all publication mutations", async (t) => {
  const s = await scenario("library");
  const mock = mockPublication();
  t.after(s.close);
  t.after(mock.close);
  await s.submit();
  // No examination, eligibility or package exists yet.
  await assert.rejects(s.runtime.packageProduct("1.0.0"), /examination|eligibility/i);
  const publisher = s.runtime.publication(mock.config);
  const artifacts = s.runtime.active()!.implementation().artifacts;
  const m = artifacts.load("1.0.0").m;
  const fakeProject = {
    dir: "",
    manifest: {
      fingerprint: "a".repeat(64),
      binding: { run: m.runId, product: m.productId, version: "1.0.0", parent: null },
    },
  };
  assert.throws(
    () => publisher.authorize(mock.grant(fakeProject as never, "harness-integration-test")),
    /examination|eligibility|examination run|eligibility/i,
  );
  assert.equal(mock.requests.length, 0);
});

test("M6-17 valid authorization binds the exact package and preserves idempotency", async (t) => {
  const { mock, pkg, publisher } = await setupPublication(t);
  assert.throws(
    () =>
      publisher.authorize(
        mock.grant(pkg, "harness-integration-test", null, {
          packageFingerprint: "b".repeat(64),
        }),
      ),
    /binding/,
  );
  const signed = mock.grant(pkg, "harness-integration-test");
  const job = publisher.authorize(signed);
  const published = await publisher.publish(job.id);
  assert.equal(published.state, "remote_verified");
  const again = await publisher.publish(job.id);
  assert.equal(again.commit, published.commit);
  assert.equal(mock.requests.filter((request) => request.method === "POST").length, 1);
  const authorizedAgain = publisher.authorize(signed);
  assert.equal(authorizedAgain.id, job.id);
});

test("M6-18 real GitHub configuration requires explicit owner, repository and credential", () => {
  const disabled = realPublishingSettings({ GITHUB_OWNER: "Lozaashenafi" });
  assert.equal(disabled.enabled, false);
  assert.equal(disabled.credentialSource, "missing");
  const enabled = realPublishingSettings({
    GITHUB_PUBLISH_ENABLED: "true",
    GITHUB_OWNER: "Lozaashenafi",
    GITHUB_REPOSITORY: "harness-integration-test",
    GITHUB_TOKEN: "fixture-token",
    GITHUB_VISIBILITY: "private",
    GITHUB_BRANCH: "main",
  });
  assert.equal(enabled.enabled, true);
  assert.equal(enabled.credentialSource, "token");
  assert.equal(realPublishingSettings({ GITHUB_PUBLISH_ENABLED: "false" }).enabled, false);
  assert.throws(
    () =>
      claims.parse({
        schema: 1,
        issuer: "operator",
        nonce: "valid-nonce-1234567890",
        run: "r",
        product: "p",
        version: "1.0.0",
        packageFingerprint: "a".repeat(64),
        owner: "Bad Owner",
        repository: "harness-integration-test",
        visibility: "private",
        branch: "main",
        previous: null,
        actions: ["create", "push"],
        expires: new Date(Date.now() + 60000).toISOString(),
      }),
    /owner|Invalid/i,
  );
});

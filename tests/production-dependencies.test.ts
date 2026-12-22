import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadProductionDependencies } from "../src/core/production-dependencies.js";
import { ScriptedProvider, ModelFailure } from "../src/models/provider.js";
import { createProductionRuntime } from "../src/core/production-runtime.js";
import { FakeWorld } from "../simulator/fake-world.js";
import type { NewProductOrderInput } from "../src/types/order.js";
import { preflight } from "../integration/preflight.js";

function writeProfile(dir: string) {
  const file = path.join(dir, `profile-${Date.now()}-${Math.random().toString(16).slice(2)}.mjs`);
  fs.writeFileSync(file, `export default {
    local: {
      endpoint: "http://127.0.0.1:3001/mcp",
      trustedWorldOrigins: ["https://profile.example.test"],
      policy: { guard: () => true },
      cases: () => [],
      fake: () => async () => ({ ok: true })
    },
    examination: { suite: () => ({ suite: {}, services: {} }) }
  };`);
  return file;
}

test("production startup resolves an explicit trusted profile and one provider without dispatch", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "production-dependencies-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let calls = 0;
  const provider = new ScriptedProvider(() => {
    calls++;
    return {};
  });
  const env = {
    SIMHOURS_TRUSTED_PROFILE: writeProfile(dir),
    MODEL_PROVIDER: "anthropic",
  } as NodeJS.ProcessEnv;
  const result = await loadProductionDependencies(env, () => provider);
  assert.ok(result.trusted?.local);
  assert.equal(result.discovery?.provider, provider);
  assert.equal(calls, 0);
});

test("startup without an operator profile selects the provider for an autonomous build", async () => {
  let providerSelections = 0;
  let calls = 0;
  const provider = new ScriptedProvider(() => {
    calls++;
    return {};
  });
  const result = await loadProductionDependencies({} as NodeJS.ProcessEnv, () => {
    providerSelections++;
    return provider;
  });
  assert.equal(result.trusted, undefined);
  assert.equal(result.discovery?.provider, provider);
  assert.equal(result.discoveryOnly, false);
  assert.equal(result.autonomous, true);
  assert.equal(providerSelections, 1);
  assert.equal(calls, 0);
});

test("explicit discovery-only startup selects the configured provider but does not dispatch", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "production-discovery-only-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let calls = 0;
  const provider = new ScriptedProvider(() => {
    calls++;
    return {};
  });
  const result = await loadProductionDependencies(
    { SIMHOURS_DISCOVERY_ONLY: "true" } as NodeJS.ProcessEnv,
    () => provider,
  );
  assert.equal(result.discoveryOnly, true);
  assert.equal(result.trusted, undefined);
  assert.equal(result.discovery?.provider, provider);
  assert.equal(calls, 0);
});

test("discovery-only configuration rejects misspelled boolean values", async () => {
  await assert.rejects(
    loadProductionDependencies(
      { SIMHOURS_DISCOVERY_ONLY: "tru" } as NodeJS.ProcessEnv,
      () => new ScriptedProvider(() => ({})),
    ),
    /SIMHOURS_DISCOVERY_ONLY must be true or false/,
  );
});

test("preflight permits explicitly budgeted discovery-only mode while keeping release profile absent", () => {
  const result = preflight({
    SIMHOURS_DISCOVERY_ONLY: "true",
    MODEL_PROVIDER: "anthropic",
    ANTHROPIC_API_KEY: "fixture-key-not-used",
    MODEL_ID: "fixture-model",
    MODEL_MAX_OUTPUT_TOKENS: "4096",
    MODEL_REQUEST_TIMEOUT_MS: "20000",
    LOCAL_MODEL_ENABLED: "true",
    LOCAL_MODEL_BUDGET_USD: "3.00",
    MODEL_MAX_REQUEST_USD: "0.25",
    GEMINI_CLIENT_ENABLED: "false",
    OPENROUTER_CLIENT_ENABLED: "false",
    GITHUB_PUBLISH_ENABLED: "false",
  } as NodeJS.ProcessEnv);
  assert.equal(result.ok, true, result.errors.join("; "));
  assert.deepEqual(result.report.trustedProfile, { configured: false, filePresent: false });
  assert.equal(result.report.discoveryOnly, true);
  assert.ok(result.warnings.some((warning) => warning.includes("executable planning")));
});

test("preflight rejects discovery-only mode without an explicit provider and budget", () => {
  const result = preflight({ SIMHOURS_DISCOVERY_ONLY: "true" } as NodeJS.ProcessEnv);
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((error) => error.includes("selected model provider")));
  assert.ok(result.errors.some((error) => error.includes("LOCAL_MODEL_ENABLED=true")));
});

test("preflight allows the no-profile autonomous build and does not fake a path error", () => {
  const result = preflight({} as NodeJS.ProcessEnv);
  // Without a profile an unknown client is built from its discovered mold, so
  // a missing profile is a warning, not an error.
  assert.equal(result.ok, true, result.errors.join("; "));
  assert.deepEqual(
    result.errors.filter((error) => error.includes("SIMHOURS_TRUSTED_PROFILE")),
    [],
  );
  assert.ok(
    result.warnings.some((warning) => warning.includes("built autonomously from its discovered mold")),
  );
  assert.deepEqual(result.report.trustedProfile, { configured: false, filePresent: false });
});

test("a configured profile with invalid model configuration fails startup without fallback", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "production-invalid-provider-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  await assert.rejects(
    loadProductionDependencies(
      { SIMHOURS_TRUSTED_PROFILE: writeProfile(dir) } as NodeJS.ProcessEnv,
      () => { throw new ModelFailure("configuration"); },
    ),
    /Model configuration/,
  );
});

test("production profile failure is sanitized and persists without dispatching a model", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "production-profile-required-"));
  const world = new FakeWorld();
  await world.start();
  let calls = 0;
  const provider = new ScriptedProvider(() => {
    calls++;
    return {};
  });
  let runtime = createProductionRuntime({
    storageDir: dir,
    discovery: { provider },
    requireTrustedProfile: true,
    allowInsecureLocalWorld: true,
  });
  t.after(async () => {
    await runtime.shutdown();
    await world.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const order: NewProductOrderInput = {
    order_id: "profile-required-order",
    run_id: "profile-required-run",
    kind: "new_product",
    client_name: "Unfamiliar Synthetic Client",
    request_text: "Apply the verified local service contract.",
    virtual_now: "2026-12-20T00:00:00Z",
    world: {
      mcp_url: `${world.url}/mcp`,
      factory_token: world.factoryToken,
      app_token: world.appToken,
      webhook_secret: world.webhookSecret,
      expires_at: "2099-01-01T00:00:00Z",
    },
  };
  assert.equal(runtime.orderManager.submitOrder(order).accepted, true);
  await runtime.active()?.orders.waitForIdle();
  const note = runtime.orderManager.getOrderStatus(order.order_id)?.note;
  assert.match(note ?? "", /Generic production build blocked: trusted implementation profile is required/);
  assert.doesNotMatch(note ?? "", /fixture-(?:factory|app)|world\.mcp_url|Authorization:/i);
  assert.equal(calls, 0);
  await runtime.shutdown();
  runtime = createProductionRuntime({ storageDir: dir, requireTrustedProfile: true });
  assert.equal(runtime.orderManager.getOrderStatus(order.order_id)?.note, note);
});

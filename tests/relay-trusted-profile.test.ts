import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadTrustedProductionProfile } from "../src/core/trusted-profile.js";

test("generic production profile is explicit, validated and operator supplied", async (t) => {
  assert.equal(await loadTrustedProductionProfile({} as NodeJS.ProcessEnv), undefined);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "trusted-relay-profile-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "profile.mjs");
  fs.writeFileSync(file, `export default {
    local: {
      endpoint: "http://127.0.0.1:3001/mcp",
      trustedWorldOrigins: ["https://simhours.example.test"],
      policy: { guard: () => true },
      cases: () => [],
      fake: () => async () => ({ ok: true })
    },
    examination: { suite: () => ({ suite: {}, services: {} }) }
  };`);
  const loaded = await loadTrustedProductionProfile({
    SIMHOURS_TRUSTED_PROFILE: file,
  } as NodeJS.ProcessEnv);
  assert.equal(loaded?.local.trustedWorldOrigins?.[0], "https://simhours.example.test");
  assert.equal(typeof loaded?.local.policy.guard, "function");
  assert.equal(typeof loaded?.examination.suite, "function");

  fs.writeFileSync(file, `export default {
    local: {
      endpoint: "http://127.0.0.1:3001/mcp",
      trustedWorldOrigins: ["http://simhours.example.test"],
      policy: { guard: () => true }, cases: () => [], fake: () => async () => ({})
    }, examination: { suite: () => ({}) }
  };`);
  const invalidFile = path.join(dir, "invalid-profile.mjs");
  fs.copyFileSync(file, invalidFile);
  const invalidSource = fs.readFileSync(invalidFile, "utf8").replace("https://simhours.example.test", "http://simhours.example.test");
  fs.writeFileSync(invalidFile, invalidSource);
  await assert.rejects(
    loadTrustedProductionProfile({ SIMHOURS_TRUSTED_PROFILE: invalidFile } as NodeJS.ProcessEnv),
    /exact HTTPS origins/,
  );
});

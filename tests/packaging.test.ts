import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { scenario, rejectUnknownAsset } from "../simulator/examine-products.js";
import { buildWebhookSignature } from "../src/auth.js";
import { loadApplication } from "../src/standalone/application.js";
import { scan } from "../src/packaging/files.js";

const root = "1.0.0";
const exec = promisify(execFile);
test("P1 trusted examination, eligibility, artifact integrity and policy are required", async (t) => {
  let now = Date.now();
  const s = await scenario("maintenance", { now: () => now, mutate: rejectUnknownAsset });
  t.after(s.close);
  await s.submit();
  await assert.rejects(s.runtime.packageProduct(root));
  await s.runtime.examineLocal(root);
  s.runtime.qualifyLocal(root);
  const { artifacts } = s.runtime.active()!.implementation();
  const plan = path.join(artifacts.folder(root), "executable-plan.json");
  const original = fs.readFileSync(plan, "utf8");
  fs.writeFileSync(plan, original.replace("Assigned", "Modified"));
  await assert.rejects(s.runtime.packageProduct(root), /Artifact/);
  fs.writeFileSync(plan, original);
  const guard = s.p.local.policy.guard;
  s.p.local.policy.guard = () => true;
  await assert.rejects(s.runtime.packageProduct(root), /Artifact/);
  s.p.local.policy.guard = guard;
  s.runtime.activateExaminedLocal(root, null);
  await s.submit(s.p.change);
  assert.equal((await s.runtime.examineLocal("2.0.0")).assessment.passed, false);
  await assert.rejects(s.runtime.packageProduct("2.0.0"));
  now = Date.parse(s.p.order.world.expires_at);
  assert.throws(() => s.runtime.packageProduct(root), /examination/);
});
test("P2 prevention-only library cases pass M4 and fail mandatory functional publication coverage", async (t) => {
  const s = await scenario("library");
  t.after(s.close);
  await s.submit();
  const provide = s.examination.suite;
  s.examination.suite = (binding) => {
    const { suite, services } = provide(binding);
    const cases: typeof suite.cases = [
      {
        id: "negative",
        category: "functional",
        severity: "mandatory",
        rules: ["B1"],
        weight: 1,
        calls: [],
        actions: [
          {
            type: "deliver",
            input: {
              product_id: binding.product,
              request_id: "negative",
              kind: "copy.request",
              virtual_now: "2026-05-11T00:00:00Z",
              payload: { isbn: "fake", reservation: "fake", stock: -1 },
            },
            expect: { status: "rejected" },
            prevents: ["B1"],
          },
        ],
      },
    ];
    return {
      suite: {
        ...suite,
        cases,
        publication: [{ rule: "B1", mode: "prevent", cases: ["negative"] }],
      },
      services,
    };
  };
  const report = await s.runtime.examineLocal(root);
  assert.equal(report.assessment.passed, true);
  assert.equal(report.assessment.observedCoverage, 0);
  s.runtime.qualifyLocal(root);
  await assert.rejects(s.runtime.packageProduct(root), /coverage obligations/);
});
test("P3 a validated guard with unsupported captured dependencies blocks packaging", async (t) => {
  const s = await scenario("library");
  t.after(s.close);
  const guard = s.p.local.policy.guard;
  s.p.local.policy.guard = (...args) => guard(...args);
  await s.submit();
  await s.runtime.examineLocal(root);
  s.runtime.qualifyLocal(root);
  await assert.rejects(s.runtime.packageProduct(root), /Unsupported runtime guard/);
});
test("P4 immutable package excludes private evidence, rejects changes, secrets and unsafe entries", async (t) => {
  const s = await scenario("library");
  t.after(s.close);
  await s.submit();
  await s.runtime.examineLocal(root);
  s.runtime.qualifyLocal(root);
  const p = await s.runtime.packageProduct(root);
  assert.deepEqual(s.runtime.verifyPackage(root), p);
  const all = Object.keys(scan(p.dir, []))
    .map((file) => fs.readFileSync(path.join(p.dir, file), "utf8"))
    .join("\n");
  assert.doesNotMatch(
    all,
    /cedar-holdout|examiner-permit|fixture-factory|fixture-app|GITHUB_TOKEN|publication_authorized/,
  );
  assert.equal(loadApplication(p.dir).binding.product, "desk");
  const docs = path.join(p.dir, "README.md"),
    readme = fs.readFileSync(docs, "utf8");
  fs.appendFileSync(docs, "modified");
  assert.throws(() => s.runtime.verifyPackage(root), /fingerprint mismatch/);
  fs.writeFileSync(docs, readme + "\nghp_" + "x".repeat(36));
  assert.throws(() => s.runtime.verifyPackage(root), /secret/);
  fs.writeFileSync(docs, readme + "\n" + s.p.order.world.app_token);
  assert.throws(() => s.runtime.verifyPackage(root), /secret/);
  fs.writeFileSync(docs, readme);
  fs.symlinkSync("/etc/passwd", path.join(p.dir, "untrusted"));
  assert.throws(() => s.runtime.verifyPackage(root), /unsafe/);
  fs.unlinkSync(path.join(p.dir, "untrusted"));
  assert.deepEqual(s.runtime.verifyPackage(root), p);
});
test("P5 standalone CLI builds and serves signed local requests from a clean checkout", async (t) => {
  const s = await scenario("library");
  t.after(s.close);
  await s.submit();
  await s.runtime.examineLocal(root);
  s.runtime.qualifyLocal(root);
  const p = await s.runtime.packageProduct(root);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "independent-cli-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.cpSync(p.dir, dir, { recursive: true });
  for (const name of [
    "zod",
    "typescript",
    "@types/node",
    "undici-types",
    ...fs.readdirSync("node_modules/@typescript").map((n) => "@typescript/" + n),
  ]) {
    const target = path.join(dir, "node_modules", name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.cpSync(path.resolve("node_modules", name), target, { recursive: true, dereference: true });
  }
  const env = { PATH: process.env.PATH ?? "/usr/bin:/bin" };
  await exec(process.execPath, ["node_modules/typescript/bin/tsc"], { cwd: dir, env });
  await exec(process.execPath, ["--test", "dist/standalone/smoke.js"], { cwd: dir, env });
  const secret = "whsec_" + Buffer.from("fictional standalone signing seed").toString("base64");
  const app = spawn(process.execPath, ["dist/standalone/main.js"], {
    cwd: dir,
    env: {
      ...env,
      PRODUCT_SERVICE_URL: s.p.order.world.mcp_url,
      PRODUCT_APP_TOKEN: s.p.order.world.app_token,
      PRODUCT_CALLBACK_SECRET: secret,
      PRODUCT_EXPIRES_AT: s.p.order.world.expires_at,
      PRODUCT_STATE_DIR: path.join(dir, "state"),
      PRODUCT_PORT: "0",
    },
  });
  t.after(() => {
    app.kill();
  });
  const [data] = await Promise.race([
    once(app.stdout, "data"),
    once(app, "exit").then(() => {
      throw Error("Standalone CLI exited");
    }),
  ]);
  const url = "http://127.0.0.1:" + JSON.parse(String(data)).port;
  assert.equal((await (await fetch(url + "/health")).json()).version, root);
  const body = JSON.stringify({
    product_id: "desk",
    request_id: "standalone-reservation",
    virtual_now: "2026-05-01T00:00:00Z",
    kind: "copy.request",
    payload: { isbn: "local-book", reservation: "local-copy", stock: 1 },
  });
  const ts = String(Math.floor(Date.now() / 1000)),
    id = "cli-delivery";
  const headers = {
    "content-type": "application/json",
    "webhook-id": id,
    "webhook-timestamp": ts,
    "webhook-signature": "v1," + buildWebhookSignature(secret, id, ts, Buffer.from(body)),
  };
  assert.equal((await fetch(url + "/deliver", { method: "POST", body })).status, 401);
  const response = await fetch(url + "/deliver", { method: "POST", body, headers });
  assert.equal((await response.json()).summary, "Held");
  assert.equal(s.p.effects.filter((e) => e[0] === "book_hold").length, 1);
  app.kill();
  await once(app, "exit");
});

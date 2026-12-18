import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { isDeepStrictEqual as equal } from "node:util";
import { hash, write } from "../discovery/conversation-store.js";
import type { Artifacts } from "../implementation/builder.js";
import type { ReleaseGate } from "../examination/gate.js";
import { reviewedGuards } from "../standalone/guards.js";
import { packageManifest } from "../standalone/application.js";
import { scan, manifestFile, sources } from "./files.js";

const exec = promisify(execFile);
const root = fileURLToPath(new URL("../../", import.meta.url));
const digest = (value: unknown) => hash(JSON.stringify(value));
const json = (file: string) => JSON.parse(fs.readFileSync(file, "utf8"));
const sourceRoot = path.join(root, "src");
const env = () => ({ PATH: process.env.PATH ?? "/usr/bin:/bin", LANG: "C", NODE_ENV: "test" });
type Manifest = ReturnType<typeof packageManifest.parse>;
export type Project = { dir: string; manifest: Manifest };

export class Packager {
  constructor(
    private artifacts: Artifacts,
    private gate: ReleaseGate,
    private secrets: readonly string[] = [],
  ) {}
  private known() {
    const { world } = this.artifacts.order;
    return [
      ...this.secrets,
      ...[
        world.factory_token,
        world.app_token,
        world.webhook_secret,
        world.inbound_secret,
        process.env.MODEL_API_KEY,
        process.env.SIMHOURS_MODEL_API_KEY,
        process.env.ANTHROPIC_API_KEY,
        process.env.GEMINI_API_KEY,
        process.env.GITHUB_TOKEN,
        process.env.GH_TOKEN,
      ].filter((v): v is string => !!v),
    ];
  }
  private binding(version: string) {
    const { receipt, code, report } = this.gate.readPublishable(version);
    const { guard, guardId } = this.artifacts.profile.policy;
    if (
      !Object.hasOwn(reviewedGuards, guardId) ||
      reviewedGuards[guardId as keyof typeof reviewedGuards] !== guard
    )
      throw Error("Unsupported runtime guard dependency");
    const runtimeFiles = Object.fromEntries(
      sources.map((file) => [file, hash(fs.readFileSync(path.join(sourceRoot, file), "utf8"))]),
    );
    return {
      code,
      report,
      binding: {
        ...report.artifact,
        parent: code.m.parent,
        packagedRuntime: digest(runtimeFiles),
        report: receipt.value.reportFingerprint,
        eligibility: receipt.fingerprint,
        expires: receipt.value.expires,
      },
    };
  }
  private publicBinding(version: string) {
    const {
      binding: { manifest: _manifest, ...binding },
      code,
      report,
    } = this.binding(version);
    return { binding, code, report };
  }
  private location(version: string) {
    return path.join(this.artifacts.root, "packages", version);
  }
  verify(version: string): Project {
    const current = this.publicBinding(version);
    const dir = this.location(version);
    const inventory = scan(dir, this.known());
    const { fingerprint, ...body } = packageManifest.parse(json(path.join(dir, manifestFile)));
    const receipt = json(dir + ".receipt.json");
    if (receipt.fingerprint !== fingerprint || receipt.eligibility !== current.binding.eligibility)
      throw Error("Private package receipt mismatch");
    delete inventory[manifestFile];
    if (
      !equal(current.binding, body.binding) ||
      !equal(inventory, body.inventory) ||
      digest(body) !== fingerprint
    )
      throw Error("Package fingerprint mismatch");
    if (
      digest(json(path.join(dir, "application/executable-plan.json"))) !==
        current.binding.executable ||
      digest(json(path.join(dir, "application/service-contracts.json"))) !==
        current.binding.policy ||
      digest(Object.fromEntries(sources.map((file) => [file, inventory["src/" + file]]))) !==
        current.binding.packagedRuntime
    )
      throw Error("Package executable or runtime mismatch");
    return { dir, manifest: { ...body, fingerprint } };
  }
  async packageProduct(version: string): Promise<Project> {
    const { binding, code, report } = this.publicBinding(version);
    const dest = this.location(version);
    if (fs.existsSync(dest)) return this.verify(version);
    const stage = fs.mkdtempSync(path.join(os.tmpdir(), "verified-project-"));
    const smoke = fs.mkdtempSync(path.join(os.tmpdir(), "project-build-"));
    try {
      for (const file of sources) {
        const target = path.join(stage, "src", file);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.copyFileSync(path.join(sourceRoot, file), target);
      }
      const lock = json(path.join(root, "package-lock.json"));
      const tools = ["zod", "typescript", "@types/node", "undici-types"];
      const dependencies = { zod: lock.packages["node_modules/zod"].version };
      const devDependencies = Object.fromEntries(
        ["typescript", "@types/node"].map((name) => [
          name,
          lock.packages["node_modules/" + name].version,
        ]),
      );
      const pkg = {
        name: "verified-product",
        version,
        type: "module",
        private: true,
        dependencies,
        devDependencies,
        scripts: {
          build: "tsc",
          test: "node --test dist/standalone/smoke.js",
          start: "node dist/standalone/main.js",
        },
      };
      const entries = Object.fromEntries(
        Object.entries(lock.packages).filter(
          ([name]) =>
            tools.some((tool) => name === "node_modules/" + tool) ||
            name.startsWith("node_modules/@typescript/typescript-"),
        ),
      );
      write(path.join(stage, "package.json"), pkg);
      write(path.join(stage, "package-lock.json"), {
        name: pkg.name,
        version,
        lockfileVersion: 3,
        requires: true,
        packages: { "": { name: pkg.name, version, dependencies, devDependencies }, ...entries },
      });
      write(path.join(stage, "tsconfig.json"), {
        compilerOptions: {
          target: "ES2022",
          module: "NodeNext",
          types: ["node"],
          rootDir: "src",
          outDir: "dist",
          strict: true,
          skipLibCheck: true,
        },
        include: ["src/**/*.ts"],
      });
      fs.writeFileSync(path.join(stage, ".gitignore"), "node_modules/\ndist/\n.env\nstate/\n");
      fs.writeFileSync(
        path.join(stage, ".env.example"),
        "PRODUCT_ENV=local\nPRODUCT_SERVICE_URL=http://127.0.0.1:9001\nPRODUCT_APP_TOKEN=\nPRODUCT_CALLBACK_SECRET=\nPRODUCT_EXPIRES_AT=\nPRODUCT_STATE_DIR=./state\nPRODUCT_ID=\nPRODUCT_HOST=127.0.0.1\nPRODUCT_PORT=8080\n",
      );
      fs.writeFileSync(
        path.join(stage, "README.md"),
        "# Verified application\n\nUse Node.js 22 or later. Install the pinned dependencies with `npm ci --ignore-scripts`, then run `npm run build` and `npm test`. Tests use fictional in-process services. Supply operator values from .env.example and start with `node --env-file=.env dist/standalone/main.js`. POST /deliver and /webhooks accept Standard Webhooks signed JSON. GET /health reports product and version. Use one runtime process per private state directory.\n",
      );
      write(path.join(stage, "application/binding.json"), binding);
      write(path.join(stage, "application/executable-plan.json"), code.plan);
      fs.copyFileSync(
        path.join(this.artifacts.folder(version), "service-contracts.json"),
        path.join(stage, "application/service-contracts.json"),
      );
      write(path.join(stage, "application/runtime.json"), {
        runId: code.m.runId,
        productId: code.m.productId,
        version,
        services: code.m.services.map(({ name, scope, behavior, inputSchema, outputSchema }) => ({
          name,
          scope,
          behavior,
          inputSchema,
          outputSchema,
        })),
        rules: code.m.rules.map(({ id, priority }) => ({ id, priority })),
        specification: {
          application: {
            deliveries: code.m.specification.application.deliveries.map(({ kind, payload }) => ({
              kind,
              payload,
              response: "Structured delivery result",
            })),
          },
        },
      });
      const days =
        this.artifacts.profile.policy.guardId === "plant-lockout-v1"
          ? Number(
              /^Inspect every (\d+) days\.$/.exec(
                code.m.rules.find((r) => r.id === "I1")?.action ?? "",
              )?.[1],
            )
          : undefined;
      if (
        this.artifacts.profile.policy.guardId === "plant-lockout-v1" &&
        !Number.isSafeInteger(days)
      )
        throw Error("Public interval verification unavailable");
      write(path.join(stage, "application/smoke.json"), { days });
      write(path.join(stage, "verification/public-evidence.json"), {
        kind: report.kind,
        passed: true,
        score: report.assessment.total,
        coverage: report.assessment.evidencedCoverage,
        cases: report.results.length,
      });
      const inventory = scan(stage, this.known(), false);
      fs.cpSync(stage, smoke, { recursive: true });
      for (const name of [
        ...tools,
        ...Object.keys(entries)
          .filter((name) => name.startsWith("node_modules/@typescript/"))
          .map((name) => name.slice(13)),
      ]) {
        const dep = path.join(root, "node_modules", name);
        if (!fs.existsSync(dep)) continue; // Optional compiler binaries for other platforms.
        const target = path.join(smoke, "node_modules", name);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.cpSync(dep, target, { recursive: true, dereference: true });
      }
      await exec(process.execPath, ["node_modules/typescript/bin/tsc"], {
        cwd: smoke,
        env: env(),
        timeout: 30000,
      });
      await exec(process.execPath, ["--test", "dist/standalone/smoke.js"], {
        cwd: smoke,
        env: { ...env(), PACKAGE_VERIFY_STAGING: "1" },
        timeout: 15000,
      });
      if (
        !equal(this.publicBinding(version).binding, binding) ||
        !equal(scan(stage, this.known(), false), inventory)
      )
        throw Error("Package changed during verification");
      const body = packageManifest
        .omit({ fingerprint: true })
        .parse({
          schema: 1,
          binding,
          inventory,
          verification: "standalone build and development smoke passed",
          created: new Date().toISOString(),
        });
      write(path.join(stage, manifestFile), { ...body, fingerprint: digest(body) });
      scan(stage, this.known());
      fs.mkdirSync(path.dirname(dest), { recursive: true, mode: 0o700 });
      const pending = fs.mkdtempSync(path.join(path.dirname(dest), ".verified-"));
      try {
        fs.cpSync(stage, pending, { recursive: true });
        if (fs.existsSync(dest)) return this.verify(version);
        fs.renameSync(pending, dest);
        write(
          dest + ".receipt.json",
          { fingerprint: digest(body), eligibility: binding.eligibility },
          true,
        );
      } finally {
        fs.rmSync(pending, { recursive: true, force: true });
      }
      return this.verify(version);
    } catch (e) {
      if (e instanceof Error && "stderr" in e)
        throw Error("Standalone build or smoke verification failed");
      throw e;
    } finally {
      fs.rmSync(stage, { recursive: true, force: true });
      fs.rmSync(smoke, { recursive: true, force: true });
    }
  }
}

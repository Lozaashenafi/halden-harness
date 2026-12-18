import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { Engine, type RuntimeMold, type Call } from "../execution/engine.js";
import { hash } from "../discovery/conversation-store.js";
import { authorize, plan, type Policy } from "../implementation/schema.js";
import { reviewedGuards } from "./guards.js";

const digest = (value: unknown) => hash(JSON.stringify(value));
const sha = z.string().regex(/^[a-f0-9]{64}$/);
export const packageBinding = z.strictObject({
  run: z.string().min(1),
  product: z.string().min(1),
  version: z.string().regex(/^[1-9]\d*\.0\.0$/),
  parent: z
    .string()
    .regex(/^[1-9]\d*\.0\.0$/)
    .nullable(),
  mold: sha,
  executable: sha,
  policy: sha,
  runtime: sha,
  packagedRuntime: sha,
  report: sha,
  eligibility: sha,
  expires: z.iso.datetime(),
});
export const packageManifest = z.strictObject({
  schema: z.literal(1),
  binding: packageBinding,
  inventory: z.record(z.string(), sha),
  verification: z.literal("standalone build and development smoke passed"),
  created: z.iso.datetime(),
  fingerprint: sha,
});

export function loadApplication(root: string, allowStaging = false) {
  const read = (name: string) => JSON.parse(fs.readFileSync(path.join(root, name), "utf8"));
  const runtime = read("application/runtime.json") as RuntimeMold;
  const executable = plan.parse(read("application/executable-plan.json"));
  const policyData = read("application/service-contracts.json");
  const binding = packageBinding.parse(read("application/binding.json"));
  if (!Object.hasOwn(reviewedGuards, policyData.guardId)) throw Error("Unsupported guard");
  const guard = reviewedGuards[policyData.guardId as keyof typeof reviewedGuards];
  const { guardFingerprint, ...definition } = policyData;
  sha.parse(guardFingerprint);
  const policy: Policy = { ...definition, guard };
  if (
    digest(policyData) !== binding.policy ||
    digest(executable) !== binding.executable ||
    runtime.runId !== binding.run ||
    runtime.productId !== binding.product ||
    runtime.version !== binding.version ||
    executable.moldVersion !== runtime.version
  )
    throw Error("Runtime binding mismatch");
  // The trusted packager verifies the original guard identity and hashes the exported source.
  for (const service of runtime.services) authorize(runtime, policy, service.name);
  if (!allowStaging) {
    const { fingerprint, ...body } = packageManifest.parse(read("application/manifest.json"));
    if (digest(body) !== fingerprint || digest(body.binding) !== digest(binding))
      throw Error("Package binding mismatch");
    for (const name of [
      "application/runtime.json",
      "application/executable-plan.json",
      "application/service-contracts.json",
      "application/binding.json",
    ]) {
      const filename = path.join(root, name);
      if (hash(fs.readFileSync(filename, "utf8")) !== body.inventory[name])
        throw Error("Package content mismatch");
    }
  }
  return {
    binding,
    policy,
    create(file: string, call: Call, valid: () => boolean) {
      return new Engine(
        file,
        policy,
        (version) => {
          if (version !== binding.version) throw Error("Version is unavailable in this package");
          return { m: runtime, plan: executable };
        },
        call,
        valid,
      );
    },
  };
}

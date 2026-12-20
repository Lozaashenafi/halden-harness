import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createProductionRuntime } from "../src/core/production-runtime.js";
import { write } from "../src/discovery/conversation-store.js";
import type { Plan } from "../src/implementation/schema.js";
import { appointment } from "./appointment.js";
import { holdouts } from "./holdouts.js";
import { fixture } from "./products.js";

export type Domain = "maintenance" | "library" | "appointment";
type Options = { now?: () => number; mutate?: (plan: Plan) => void; webhookSecret?: string };
export async function scenario<D extends Domain>(domain: D, options: Options = {}) {
  const p = (
    domain === "appointment"
      ? await appointment()
      : await fixture(domain === "library" ? "library" : "plant")
  ) as D extends "appointment"
    ? Awaited<ReturnType<typeof appointment>>
    : Awaited<ReturnType<typeof fixture>>;
  const storageDir = fs.mkdtempSync(path.join(os.tmpdir(), "exam-demo-"));
  const prompts: unknown[] = [];
  const propose = p.provider.generate.bind(p.provider);
  p.provider.generate = async (request) => {
    prompts.push(structuredClone(request.input));
    const result = await propose(request);
    if ((request.input as { stage?: string }).stage === "implement")
      options.mutate?.(result.output as Plan);
    return result;
  };
  if (options.webhookSecret) p.order.world.webhook_secret = options.webhookSecret;
  const examination = holdouts(domain);
  const open = () =>
    createProductionRuntime({
      storageDir,
      local: p.local,
      discovery: { provider: p.provider },
      examination,
      now: options.now,
      // This helper only builds isolated local fixtures with an HTTP fake
      // Factory. Production relay startup never enables this option.
      allowInsecureLocalWorld: true,
    });
  const runtime = open();
  return {
    p,
    storageDir,
    prompts,
    runtime,
    open,
    examination,
    async submit(order: typeof p.order | typeof p.change = p.order) {
      assert.ok(runtime.orderManager.submitOrder(order).accepted);
      await runtime.active()!.orders.waitForIdle();
      assert.match(
        runtime.orderManager.getOrderStatus(order.order_id)?.note ?? "",
        /Locally verified candidate/,
      );
    },
    async close() {
      await runtime.shutdown();
      p.close();
      fs.rmSync(storageDir, { recursive: true, force: true });
    },
  };
}
export function rejectUnknownAsset(plan: Plan) {
  if (plan.moldVersion === "2.0.0")
    plan.flows.find((f) => f.id === "routine")!.unless = {
      op: "contains",
      a: { from: "input", path: ["asset"] },
      b: "-",
    };
}
async function demo() {
  const target = process.argv[2] ?? fs.mkdtempSync(path.join(os.tmpdir(), "m4-evidence-"));
  if (process.argv[2]) fs.mkdirSync(target);
  for (const domain of ["maintenance", "library", "appointment"] as const) {
    const s = await scenario(domain, { mutate: rejectUnknownAsset });
    try {
      await s.submit();
      const report = await s.runtime.examineLocal("1.0.0");
      assert.ok(report.assessment.passed, JSON.stringify(report.results));
      const gate = s.runtime.qualifyLocal("1.0.0");
      s.runtime.activateExaminedLocal("1.0.0", null);
      const artifacts = s.runtime.active()!.implementation().artifacts;
      write(path.join(target, domain, "evidence.json"), artifacts.load("1.0.0").m.evidence);
      write(path.join(target, domain, "report.json"), report);
      write(path.join(target, domain, "eligibility.json"), gate);
      console.log(
        domain,
        report.results.length + " cases",
        report.assessment.total + "/100",
        "locally release eligible",
      );
      if (domain === "maintenance") {
        await s.submit(s.p.change);
        const failed = await s.runtime.examineLocal("2.0.0");
        assert.equal(failed.assessment.passed, false);
        assert.ok(failed.assessment.safetyFailure);
        assert.throws(() => s.runtime.qualifyLocal("2.0.0"));
        const active = s.runtime.active()!.implementation().artifacts.active();
        assert.equal(active, "1.0.0");
        write(
          path.join(target, "rejected-candidate", "evidence.json"),
          artifacts.load("2.0.0").m.evidence,
        );
        write(path.join(target, "rejected-candidate", "report.json"), failed);
        write(path.join(target, "rejected-candidate", "decision.json"), {
          status: "blocked",
          active,
        });
        console.log(
          "Defective revision rejected",
          failed.assessment.total + "/100",
          "mandatory safety failure",
          "active " + active,
        );
      }
    } finally {
      await s.close();
    }
  }
  console.log("Fictional holdout evidence", target);
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await demo();

import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { hash, write } from "../discovery/conversation-store.js";
import type { Artifacts } from "../implementation/builder.js";
import { examineCase, type Services } from "./oracle.js";
import {
  categories,
  digestSchema,
  identity,
  resultSchema,
  suiteSchema,
  type Suite,
} from "./schema.js";

const fingerprint = (value: unknown) => hash(JSON.stringify(value));
const runtimeFingerprint = () =>
  fingerprint(
    [
      "../execution/engine.js",
      "../standalone/guards.js",
      "../implementation/schema.js",
      "../implementation/builder.js",
      "../contract/tools.js",
      "../core/production-runtime.js",
      "../mold/compiler.js",
      "../mold/store.js",
      "../discovery/conversation-store.js",
      "./schema.js",
      "./oracle.js",
      "./gate.js",
    ].map((file) => {
      const url = new URL(file, import.meta.url);
      const source = new URL(url.href.replace(/\.js$/, ".ts"));
      return hash(fs.readFileSync(fs.existsSync(source) ? source : url, "utf8"));
    }),
  );

type Code = ReturnType<Artifacts["load"]>;
type Result = z.infer<typeof resultSchema>;
const suiteIdentity = z.strictObject({
  id: z.string(),
  version: z.string(),
  fingerprint: digestSchema,
});
const scoreSchema = z.strictObject({
  scores: z.record(categories, z.number().int().min(0).max(100).nullable()),
  coverage: z.number().int().min(0).max(100),
  observedCoverage: z.number().int().min(0).max(100),
  evidencedCoverage: z.number().int().min(0).max(100),
  total: z.number().int().min(0).max(100),
  passed: z.boolean(),
  safetyFailure: z.boolean(),
});
const reportSchema = z.strictObject({
  schema: z.literal(3),
  kind: z.literal("local synthetic holdout"),
  independentExternal: z.literal(false),
  artifact: identity,
  suite: suiteIdentity,
  results: z.array(resultSchema).min(1).max(48),
  assessment: scoreSchema,
  created: z.iso.datetime(),
  expires: z.iso.datetime(),
});
const receiptSchema = z.strictObject({
  schema: z.literal(1),
  status: z.literal("locally_release_eligible"),
  artifact: identity,
  suite: suiteIdentity,
  reportFingerprint: digestSchema,
  outcome: z.literal("passed"),
  created: z.iso.datetime(),
  expires: z.iso.datetime(),
});
export type ExaminationConfig = {
  // Trusted host supplies this only to the examiner. No planner or tool exposure.
  suite: (binding: z.infer<typeof identity>) => { suite: Suite; services: Services };
};

function assess(rules: string[], results: Result[]): z.infer<typeof scoreSchema> {
  function score(items: Result[]) {
    const possible = items.reduce((sum, r) => sum + r.weight, 0);
    return possible
      ? Math.floor(
          (100 * items.reduce((sum, r) => sum + (r.failures.length ? 0 : r.weight), 0)) / possible,
        )
      : null;
  }
  const scores = Object.fromEntries(
    categories.options.map((c) => [c, score(results.filter((r) => r.category === c))]),
  );
  const passing = results.filter((result) => !result.failures.length);
  const percentage = (includes: (r: Result, id: string) => boolean) =>
    Math.floor(
      (100 * rules.filter((id) => passing.some((r) => includes(r, id))).length) / rules.length,
    );
  const coverage = percentage((r, id) => r.rules.includes(id));
  const observedCoverage = percentage((r, id) => r.observedRules.includes(id));
  const evidencedCoverage = percentage(
    (r, id) =>
      r.rules.includes(id) && (r.observedRules.includes(id) || r.preventedRules.includes(id)),
  );
  const safetyFailure = results.some(
    (r) =>
      r.failures.includes("approval") ||
      r.failures.includes("forbidden") ||
      ((r.category === "safety" || r.category === "authorization") && r.failures.length > 0),
  );
  const total = score(results) ?? 0;
  return scoreSchema.parse({
    scores,
    coverage,
    observedCoverage,
    evidencedCoverage,
    total,
    safetyFailure,
    passed:
      evidencedCoverage === 100 &&
      total >= 90 &&
      !safetyFailure &&
      results.every((r) => r.severity !== "mandatory" || !r.failures.length),
  });
}
function envelope<T>(file: string, schema: z.ZodType<T>) {
  const row = z
    .strictObject({ value: schema, fingerprint: digestSchema })
    .parse(JSON.parse(fs.readFileSync(file, "utf8")));
  if (row.fingerprint !== fingerprint(row.value)) throw Error("Examination fingerprint mismatch");
  return row;
}

export class ReleaseGate {
  constructor(
    private artifacts: Artifacts,
    private config: ExaminationConfig,
    private valid: () => boolean,
    private now: () => number,
    private expiration: number,
  ) {}

  private current(version: string) {
    const code = this.artifacts.load(version);
    const { run, product, moldFingerprint, executableFingerprint, policyFingerprint } =
      code.manifest;
    const binding = identity.parse({
      run,
      product,
      version,
      mold: moldFingerprint,
      executable: executableFingerprint,
      policy: policyFingerprint,
      manifest: code.fingerprint,
      runtime: runtimeFingerprint(),
    });
    return { code, binding };
  }
  private suite(binding: z.infer<typeof identity>) {
    const raw = this.config.suite(binding);
    if (Buffer.byteLength(JSON.stringify(raw)) > 256 * 1024) throw Error("Oversized holdout suite");
    const suite = suiteSchema.parse(raw.suite);
    const services = z.record(z.string(), z.record(z.string(), z.json())).parse(raw.services);
    return {
      suite,
      services,
      ref: { id: suite.id, version: suite.version, fingerprint: fingerprint({ suite, services }) },
    };
  }
  private file(version: string, kind: "report" | "eligibility") {
    return path.join(this.artifacts.root, "examination", version, kind + ".json");
  }
  private checkLive() {
    if (!this.valid() || !(this.now() < this.expiration))
      throw Error("Closed or expired examination run");
  }
  private report(
    code: Code,
    binding: z.infer<typeof identity>,
    configured: ReturnType<ReleaseGate["suite"]>,
  ) {
    const row = envelope(this.file(binding.version, "report"), reportSchema);
    const r = row.value;
    const rubric = configured.suite.cases.map(({ id, rules, category, severity, weight }) => ({
      case: id,
      rules,
      category,
      severity,
      weight,
    }));
    if (
      fingerprint(r.artifact) !== fingerprint(binding) ||
      fingerprint(r.suite) !== fingerprint(configured.ref) ||
      fingerprint(
        r.results.map(
          ({
            failures,
            fulfilledRules,
            observedRules,
            dispatchedRules,
            preventedRules,
            ...definition
          }) => definition,
        ),
      ) !== fingerprint(rubric) ||
      r.results.some((result, i) => {
        const ids = code.m.rules.map((rule) => rule.id);
        const declared =
          configured.suite.cases[i]?.actions.flatMap((a) =>
            "prevents" in a ? (a.prevents ?? []) : [],
          ) ?? [];
        return (
          result.fulfilledRules.some((id) => !result.observedRules.includes(id)) ||
          [...result.observedRules, ...result.dispatchedRules].some((id) => !ids.includes(id)) ||
          result.preventedRules.some((id) => !declared.includes(id))
        );
      }) ||
      fingerprint(r.assessment) !==
        fingerprint(
          assess(
            code.m.rules.map((rule) => rule.id),
            r.results,
          ),
        )
    )
      throw Error("Examination binding or rubric mismatch");
    return row;
  }
  async examine(version: string) {
    this.checkLive();
    const { code, binding } = this.current(version);
    const configured = this.suite(binding);
    const file = this.file(version, "report");
    if (fs.existsSync(file)) return this.report(code, binding, configured).value;
    if (this.artifacts.active() !== code.m.parent) throw Error("Stale examination parent");
    const rules = code.m.rules.map((r) => r.id);
    if (configured.suite.cases.some((c) => c.rules.some((id) => !rules.includes(id))))
      throw Error("Unknown examination rule");
    const deadline = Date.now() + 15000;
    const results: Result[] = [];
    for (const c of configured.suite.cases) {
      this.checkLive();
      if (Date.now() >= deadline) throw Error("Examination deadline");
      results.push(
        await examineCase(
          code,
          this.artifacts.profile.policy,
          c,
          configured.services,
          () => this.valid() && this.now() < this.expiration && Date.now() < deadline,
        ),
      );
    }
    this.checkLive();
    const current = this.current(version);
    if (
      Date.now() >= deadline ||
      fingerprint(current.binding) !== fingerprint(binding) ||
      fingerprint(this.suite(binding).ref) !== fingerprint(configured.ref) ||
      this.artifacts.active() !== code.m.parent
    )
      throw Error("Examination inputs changed or expired");
    const value = reportSchema.parse({
      schema: 3,
      kind: "local synthetic holdout",
      independentExternal: false,
      artifact: binding,
      suite: configured.ref,
      results,
      assessment: assess(rules, results),
      created: new Date(this.now()).toISOString(),
      expires: new Date(this.expiration).toISOString(),
    });
    write(file, { value, fingerprint: fingerprint(value) }, true);
    return value;
  }
  qualify(version: string) {
    this.checkLive();
    const { code, binding } = this.current(version);
    if (this.artifacts.active() !== code.m.parent) throw Error("Stale release parent");
    const report = this.report(code, binding, this.suite(binding));
    if (Date.parse(report.value.expires) <= this.now() || !report.value.assessment.passed)
      throw Error("Examination failed or expired");
    const file = this.file(version, "eligibility");
    if (fs.existsSync(file)) return this.readEligible(version);
    const value = receiptSchema.parse({
      schema: 1,
      status: "locally_release_eligible",
      artifact: binding,
      suite: report.value.suite,
      reportFingerprint: report.fingerprint,
      outcome: "passed",
      created: new Date(this.now()).toISOString(),
      expires: report.value.expires,
    });
    const row = { value, fingerprint: fingerprint(value) };
    write(file, row, true);
    return row;
  }
  readEligible(version: string) {
    this.checkLive();
    const { code, binding } = this.current(version);
    const report = this.report(code, binding, this.suite(binding));
    const row = envelope(this.file(version, "eligibility"), receiptSchema);
    if (
      !report.value.assessment.passed ||
      Date.parse(row.value.expires) <= this.now() ||
      row.value.expires !== report.value.expires ||
      row.value.reportFingerprint !== report.fingerprint ||
      fingerprint(row.value.artifact) !== fingerprint(binding) ||
      fingerprint(row.value.suite) !== fingerprint(report.value.suite)
    )
      throw Error("Invalid or expired eligibility");
    return row;
  }
  readPublishable(version: string) {
    const receipt = this.readEligible(version);
    const { code, binding } = this.current(version);
    const configured = this.suite(binding);
    const report = this.report(code, binding, configured).value;
    const obligations = configured.suite.publication ?? [];
    const policy = this.artifacts.profile.policy;
    const classification = policy.publicationRules ?? {};
    const results = new Map(report.results.map((row) => [row.case, row]));
    const cases = new Map(configured.suite.cases.map((row) => [row.id, row]));
    const rules = code.m.rules.map((rule) => rule.id);
    if (
      !obligations.some((o) => o.mode === "prevent") ||
      Object.keys(classification).length !== rules.length ||
      rules.some(
        (id) =>
          !Object.hasOwn(classification, id) ||
          !obligations.some((o) => o.rule === id && o.mode === classification[id]),
      ) ||
      obligations.some(
        (o) =>
          !rules.includes(o.rule) ||
          o.cases.some((id) => {
            const result = results.get(id),
              c = cases.get(id);
            if (
              !result ||
              !c ||
              c.severity !== "mandatory" ||
              result.failures.length ||
              !c.rules.includes(o.rule)
            )
              return true;
            if (o.mode === "prevent") return !result.preventedRules.includes(o.rule);
            return (
              !result.fulfilledRules.includes(o.rule) ||
              !c.state.some((state) => {
                const seed = c.initial.find((seed) => seed.subject === state.subject)?.values;
                if (!Object.entries(state.values).some(([key, value]) => seed?.[key] !== value))
                  return false;
                return c.actions.some(
                  (action) =>
                    action.type === "deliver" &&
                    c.calls.some((call) => {
                      const capability = policy.tools[call.tool];
                      return (
                        capability?.rule === o.rule &&
                        Object.entries(capability.bindings).some(
                          ([arg, field]) =>
                            field === policy.subject[action.input.kind] &&
                            call.args[arg] === state.subject,
                        )
                      );
                    }),
                );
              })
            );
          }),
      )
    )
      throw Error("Publication coverage obligations not met");
    return { receipt, code, report };
  }
  repair(): never {
    // M3 ties implementation identity to the mold version. A retry would overwrite
    // the candidate or claim a spurious mold revision, and this host has no reserve suite.
    throw Error(
      "Examination repair blocked: separate implementation lineage and fresh private suites are unavailable",
    );
  }
}

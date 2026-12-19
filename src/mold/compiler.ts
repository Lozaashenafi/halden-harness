import type { OrderInput } from "../types/order.js";
import { scope, evidenceId, type Evidence } from "../discovery/conversation-store.js";
import { mold, type Mold, type Analysis } from "./schema.js";

export function high(s: string) {
  return /monetary|amount|money|price|currenc|fee\b|refund|payment|cost|credit|auth|access|approval|permission|safety|hazard|danger|injur|emergency|security|\$|usd/i.test(
    s,
  );
}
const unique = (values: string[], field = "identity") => {
  if (new Set(values).size !== values.length) throw Error(`Duplicate identity in ${field}`);
};
export function validate(value: unknown) {
  const m = mold.parse(value);
  unique(m.rules.map((r) => r.id), "rules[].id");
  unique(m.evidence.map((r) => r.id), "evidence[].id");
  unique(m.context.tools.map((t) => t.name), "context.tools[].name");
  unique(m.services.map((s) => s.name), "services[].name");
  unique(m.decisions.map((d) => d.id), "decisions[].id");
  for (const r of m.evidence)
    if (
      r.id !== evidenceId(r, r.sequence) ||
      r.sequence > 60 ||
      r.productId !== m.productId ||
      r.runId !== m.runId
    )
      throw Error(`Invalid evidence identity at evidence[${r.sequence}]`);
  const lookup = (id: string) => {
    if (id === "request:" + m.orderId && m.parent) return { answer: m.request, requirement: "" };
    const row = m.evidence.find((r) => r.id === id);
    if (
      !row ||
      row.runId !== m.runId ||
      row.productId !== m.productId ||
      row.outcome !== "answered"
    )
      throw Error(`Missing or unanswered evidence reference: ${id}`);
    return row;
  };
  for (const d of [...m.rules, ...m.decisions, ...m.changes, m.specification])
    d.evidence.forEach(lookup);
  for (const r of m.rules) {
    const sources = r.evidence.map(lookup);
    if (
      !sources.some(
        (s) =>
          s.requirement === r.requirement ||
          (s.answer === m.request && m.request.includes(r.requirement)),
      )
    )
      throw Error(
        `Unrelated evidence for rule ${r.id}: requirement must match a cited answered record`,
      );
    if (
      r.source === "confirmed" &&
      !sources.some(
        (s) =>
          (s.requirement === r.requirement || s.answer === m.request) &&
          s.answer?.includes(r.action) &&
          !/^\[(redacted|untrusted instruction removed)\]$/.test(r.action),
      )
    )
      throw Error(`Confirmation needs a verbatim action for rule ${r.id}`);
  }
  for (const e of m.specification.verification.examples)
    if (!lookup(e.evidence).answer?.includes(e.example))
      throw Error(`Unsupported verification example at specification.verification.examples`);
  for (const s of m.services) {
    const tool = m.context.tools.find((t) => t.name === s.name);
    if (
      !tool ||
      JSON.stringify(tool.inputSchema) !== JSON.stringify(s.inputSchema) ||
      JSON.stringify(tool.outputSchema) !== JSON.stringify(s.outputSchema)
    )
      throw Error(`Unknown or mismatched service contract: ${s.name}`);
  }
  if (
    m.completeness.defaults.some(
      (g) => (g.risk === "high" || high(g.requirement)) && !g.confirmationRequired,
    )
  )
    throw Error("Unsafe default");
  if (
    m.completeness.ready &&
    (m.completeness.defaults.some((g) => g.confirmationRequired) ||
      !m.rules.length ||
      m.completeness.unresolved.length ||
      m.completeness.unverifiedTools.length ||
      m.completeness.contradictions.length)
  )
    throw Error("Invalid readiness");
  if (m.disposition === "accepted" && (!m.completeness.ready || m.parent))
    throw Error("Invalid acceptance");
  return m;
}
export function compile(
  order: OrderInput,
  version: string,
  context: Mold["context"],
  records: Evidence[],
  a: Analysis,
  parent?: Mold,
) {
  if (!!parent !== (order.kind === "change") || !!parent === !!a.spec)
    throw Error("Expected initial specification or rule delta");
  const specification = parent?.specification ?? a.spec!;
  const evidence = [...(parent?.evidence ?? []), ...records];
  const rules = new Map(parent?.rules.map((r) => [r.id, r]));
  const changes: Mold["changes"] = [];
  unique([...a.rules, ...a.remove].map((r) => r.id), "proposal.rules[].id/remove[].id");
  const delta: Array<Analysis["rules"][number] | Analysis["remove"][number]> = [
    ...a.rules,
    ...a.remove,
  ];
  for (const item of delta) {
    const old = rules.get(item.id);
    if (parent) {
      if (
        old &&
        !order.request_text.toLowerCase().includes(old.requirement.toLowerCase()) &&
        !order.request_text.includes(old.id)
      )
        throw Error("Change must identify an affected requirement or ID");
      if (
        !item.evidence.some(
          (id) =>
            (id === "request:" + order.order_id &&
              order.request_text.includes(
                old?.requirement ?? ("requirement" in item ? item.requirement : item.id),
              )) ||
            records.some(
              (r) =>
                r.id === id &&
                r.requirement ===
                  (old?.requirement ?? ("requirement" in item ? item.requirement : "")),
            ),
        )
      )
        throw Error("Missing change evidence");
      if (old && "requirement" in item && old.requirement !== item.requirement)
        throw Error("Unrelated revision");
    }
    if ("action" in item) {
      if (!old && [...rules.values()].some((r) => r.requirement === item.requirement))
        throw Error("Reuse the stable rule ID");
      rules.set(item.id, item);
    } else if (!rules.delete(item.id)) throw Error("Unknown removal");
    changes.push({
      id: item.id,
      type: "action" in item ? (old ? "modified" : "added") : "removed",
      reason: item.reason,
      evidence: item.evidence,
    });
  }
  const gaps = structuredClone([...(parent?.completeness.defaults ?? []), ...a.gaps]);
  for (const requirement of specification.functional) {
    if (![...rules.values()].some((rule) => rule.requirement === requirement) &&
      !gaps.some((gap) => gap.requirement === requirement)) {
      gaps.push({
        requirement,
        selectedDefault: null,
        reason: "Functional requirement has no rule with the same stable identity.",
        risk: high(requirement) ? "high" : "low",
        confirmationRequired: true,
      });
    }
  }
  if (parent && !changes.length)
    gaps.push({
      requirement: "Change scope",
      selectedDefault: null,
      reason: "No supported rule delta",
      risk: "high",
      confirmationRequired: true,
    });
  for (const r of a.rules) {
    if (r.source === "derived" && high([r.requirement, r.condition, r.action].join(" ")))
      gaps.push({
        requirement: r.requirement,
        selectedDefault: null,
        reason: "High-risk interpretation needs confirmation",
        risk: "high",
        confirmationRequired: true,
      });
  }
  for (const row of records) {
    if (
      row.outcome === "answered" &&
      ![...a.rules, ...a.remove, a.spec].some((d) => d?.evidence.includes(row.id)) &&
      !gaps.some((g) => g.requirement === row.requirement)
    )
      gaps.push({
        requirement: row.requirement,
        selectedDefault: null,
        reason: "Answer not accounted for",
        risk: "high",
        confirmationRequired: true,
      });
  }

  for (const row of records) {
    if (
      !records.some(
        (r) =>
          r.requirement === row.requirement &&
          r.outcome === "answered" &&
          [...a.rules, a.spec, ...a.remove].some((d) => d?.evidence.includes(r.id)),
      ) &&
      !gaps.some((g) => g.requirement === row.requirement)
    ) {
      gaps.push({
        requirement: row.requirement,
        selectedDefault: null,
        reason: "No decision grounded in an answer",
        risk: row.priority === "high" ? "high" : "low",
        confirmationRequired: true,
      });
    }
  }
  for (const g of gaps) {
    if (
      high(g.requirement + " " + g.reason + " " + (g.selectedDefault ?? "")) ||
      records.some(
        (r) => r.requirement === g.requirement && (r.priority === "high" || high(r.question)),
      )
    )
      g.risk = "high";
    if (g.risk === "high" || !g.selectedDefault) g.confirmationRequired = true;
  }
  const services = specification.services.map((s) => {
    const t = context.tools.find((t) => t.name === s.name);
    if (!t) throw Error(`Unknown service contract name: ${s.name}`);
    return { ...s, inputSchema: t.inputSchema, outputSchema: t.outputSchema };
  });
  const defaults = gaps.filter((g) => g.selectedDefault);
  const unresolved = gaps.filter((g) => g.confirmationRequired);
  const unverifiedTools = services
    .filter(
      (s) =>
        !s.inputSchema ||
        !s.outputSchema ||
        !Object.keys(s.inputSchema).length ||
        !Object.keys(s.outputSchema).length,
    )
    .map((s) => s.name);
  const ready =
    !!rules.size && !unresolved.length && !a.contradictions.length && !unverifiedTools.length;
  const decisions: Mold["decisions"] = [...(parent?.decisions ?? [])];
  if (a.spec)
    decisions.push({
      id: "spec",
      source: "derived",
      requirement: specification.objective,
      reason: specification.reason,
      evidence: specification.evidence,
    });
  for (const c of changes)
    decisions.push({
      id: version + "/rule/" + c.id,
      source: rules.get(c.id)?.source ?? "derived",
      requirement: rules.get(c.id)?.requirement ?? "Remove " + c.id,
      reason: c.reason,
      evidence: c.evidence,
    });
  gaps.forEach((g, i) =>
    decisions.push({
      id: version + "/gap/" + i,
      source: "assumed",
      requirement: g.requirement,
      reason: g.reason,
      evidence: [],
    }),
  );
  return validate({
    ...scope(order),
    version,
    schemaVersion: 1,
    created: new Date().toISOString(),
    client: order.client_name,
    request: order.request_text,
    parent: parent?.version ?? null,
    disposition: !ready ? "blocked" : parent ? "candidate" : "accepted",
    context,
    evidence,
    specification,
    services,
    rules: [...rules.values()],
    changes,
    decisions,
    completeness: {
      ready,
      defaults,
      unresolved,
      confirmed: [...rules.values()].filter((r) => r.source === "confirmed").map((r) => r.id),
      contradictions: a.contradictions,
      unverifiedTools,
    },
  });
}

import { z } from "zod";
import { createHash } from "node:crypto";
import type { Evidence } from "./conversation-store.js";

export const conflict = z.strictObject({
  id: z.string(),
  requirement: z.string(),
  risk: z.enum(["high", "low"]),
  description: z.string(),
  evidence: z.array(z.string()),
  status: z.enum(["open", "resolved"]),
  resolution: z.string().optional(),
  explanation: z.string().optional(),
});
type Conflict = z.infer<typeof conflict>;
export function register(
  items: Conflict[],
  rows: Evidence[],
  requirement: string,
  description: string,
) {
  const evidence = rows
    .filter((r) => r.requirement === requirement && r.outcome === "answered")
    .map((r) => r.id);
  const id = createHash("sha256")
    .update(JSON.stringify([requirement, description, evidence]))
    .digest("hex");
  if (!items.some((c) => c.id === id))
    items.push({ id, description, requirement, evidence, status: "open", risk: "high" });
}
// Only an explicit correction from a previously consulted source is conclusive.
// Free-form conflicts without an unambiguous label remain open.
export function clarify(items: Conflict[], rows: Evidence[], row: Evidence) {
  if (row.outcome !== "answered") return;
  for (const c of items) {
    if (c.status !== "open" || c.requirement !== row.requirement || c.evidence.includes(row.id))
      continue;
    const prefix = "Correction for " + c.id + ": ";
    if (
      !row.answer?.startsWith(prefix) ||
      !row.answer.slice(prefix.length).trim() ||
      /^(unknown|unsure|not sure|no answer|i do not know|\[redacted\])\W*$/i.test(
        row.answer.slice(prefix.length).trim(),
      ) ||
      !rows.some((r) => c.evidence.includes(r.id) && r.personaId === row.personaId)
    )
      continue;
    c.status = "resolved";
    c.resolution = row.id;
    c.explanation =
      "Original source explicitly identified this conflict and supplied a replacement answer.";
  }
}

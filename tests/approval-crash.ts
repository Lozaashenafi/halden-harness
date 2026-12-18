// Child process only. Stop at a real atomic checkpoint while the parent's MCP service stays up.
import fs from "node:fs";
import { fixture } from "../simulator/products.js";
import { createProductionRuntime } from "../src/core/production-runtime.js";
import { hash } from "../src/discovery/conversation-store.js";

const [, , storageDir, endpoint, phase] = process.argv;
const p = await fixture();
p.local.endpoint = endpoint!;
const runtime = createProductionRuntime({
  storageDir,
  local: p.local,
  discovery: { provider: p.provider },
});
const engine = runtime.active()!.implementation().engine;
const approval = engine.db.jobs[hash("interrupt")]!.approval!;
const rename = fs.renameSync;
fs.renameSync = (tmp, dest) => {
  if (String(dest).endsWith("private-state.json")) {
    const job = JSON.parse(fs.readFileSync(String(tmp), "utf8")).jobs[hash("interrupt")];
    const confirmed = job.confirmed.some((c: { step: string }) => c.step === "clear");
    // The service returned successfully, but the confirmation has not been published.
    if (phase === "dispatched" && confirmed) process.exit(73);
    rename(tmp, dest);
    if (
      (phase === "approved" && job.approved && !job.intent) ||
      (phase === "intent" && job.intent?.tool === "cleared_dispatch") ||
      (phase === "confirmed" && confirmed && job.status === "running")
    )
      process.exit(73);
  } else rename(tmp, dest);
};
await engine.decide({ ...approval, decision: "approved" });
p.close();
throw Error("Crash checkpoint not reached");

import fs from "node:fs";
import path from "node:path";
import "dotenv/config";
import {
  costMarkdown,
  exportRun,
  latestRunDir,
  updateResultsSection,
} from "./export.js";

/**
 * Copy one run's evidence into the repository folders that grading reads:
 * conversations/, molds/, deliveries/, ledger/costs.json and the cost block
 * in RESULTS.md.
 *
 * Usage: npm run evidence:export [-- <run-directory>]
 */
function main(argv: string[]) {
  const root = process.cwd();
  const ordersDir = path.resolve(process.env.SIMHOURS_WORKDIR || ".", process.env.ORDERS_DIR || "data/orders");
  const requested = argv.find((a) => !a.startsWith("-"));
  const runDir = requested ? path.resolve(requested) : latestRunDir(ordersDir);
  if (!runDir || !fs.existsSync(runDir)) {
    console.log("No run directory found. Pass one: npm run evidence:export -- data/orders/runtime-v1/<run>");
    return;
  }
  const result = exportRun(runDir, root);
  updateResultsSection(path.join(root, "RESULTS.md"), costMarkdown(result));
  console.log(
    `Exported run ${result.runId}: ${result.conversations} conversation log(s), ` +
      `${result.molds} mold(s), ${result.deliveries} delivery(ies).`,
  );
  console.log(
    result.orders.length
      ? `Model cost $${result.totalCostUsd.toFixed(6)} over ${result.orders.reduce((n, o) => n + o.calls, 0)} call(s).`
      : "No model calls were recorded in this run.",
  );
  console.log("Wrote conversations/, molds/, deliveries/, ledger/costs.json and the RESULTS.md cost block.");
}

main(process.argv.slice(2));

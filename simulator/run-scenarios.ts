import {
  SCENARIOS,
  missingFeatures,
  type ScenarioResult,
  type SimulationMetrics,
} from "./scenarios.js";

function pad(value: string, width: number): string {
  if (value.length >= width) return value;
  return value + " ".repeat(width - value.length);
}

function truncate(value: string, max: number): string {
  const singleLine = value.replace(/\s+/g, " ").trim();
  return singleLine.length > max ? `${singleLine.slice(0, max - 3)}...` : singleLine;
}

function responseTimeReport(metrics: SimulationMetrics): string[] {
  const byTool = new Map<
    string,
    { count: number; min: number; max: number; total: number; exceeded: number; deadline: number }
  >();

  for (const metric of metrics.responseMetrics) {
    const current = byTool.get(metric.tool) ?? {
      count: 0,
      min: Number.POSITIVE_INFINITY,
      max: 0,
      total: 0,
      exceeded: 0,
      deadline: metric.deadlineMs,
    };
    current.count += 1;
    current.min = Math.min(current.min, metric.ms);
    current.max = Math.max(current.max, metric.ms);
    current.total += metric.ms;
    current.deadline = Math.max(current.deadline, metric.deadlineMs);
    if (metric.ms > metric.deadlineMs) current.exceeded += 1;
    byTool.set(metric.tool, current);
  }

  const lines: string[] = [];
  for (const [tool, value] of byTool) {
    const avg = Math.round((value.total / value.count) * 100) / 100;
    lines.push(
      `  ${pad(tool, 14)} calls=${value.count}  min=${value.min}ms  avg=${avg}ms  max=${value.max}ms  limit=${value.deadline}ms  exceeded=${value.exceeded}`,
    );
  }
  return lines;
}

async function main(): Promise<void> {
  const metrics: SimulationMetrics = {
    responseMetrics: [],
    contractValidationFailures: [],
    duplicateActionsDetected: 0,
  };
  const results: ScenarioResult[] = [];
  const started = Date.now();

  console.log("Halden Trail local Sim Hours simulation");
  console.log("Running the 9 end-to-end scenarios through the real harness MCP server...\n");

  for (const definition of SCENARIOS) {
    const scenarioStarted = Date.now();
    const result = await definition.run(metrics);
    results.push(result);
    console.log(
      `${result.passed ? "PASS" : "FAIL"}  ${definition.name} (${Date.now() - scenarioStarted} ms)`,
    );
    for (const check of result.checks) {
      if (!check.passed) {
        console.log(`  - ${check.name}${check.detail ? `: ${truncate(check.detail, 300)}` : ""}`);
      }
    }
  }

  const scenarioPassed = results.filter((result) => result.passed).length;
  const scenarioFailed = results.length - scenarioPassed;
  const allChecks = results.flatMap((result) => result.checks);
  const checksPassed = allChecks.filter((check) => check.passed).length;
  const checksFailed = allChecks.length - checksPassed;

  console.log("\n=== Scenario Report ===");
  const nameWidth = Math.max(
    "Scenario".length,
    ...results.map((result) => result.name.length),
  );
  console.log(
    `| ${pad("Scenario", nameWidth)} | Result | Details |`,
  );
  console.log(
    `| ${"-".repeat(nameWidth)} | ------ | ------- |`,
  );
  for (const result of results) {
    console.log(
      `| ${pad(result.name, nameWidth)} | ${result.passed ? "PASS" : "FAIL"}   | ${truncate(result.details, 220)} |`,
    );
  }

  console.log("\n=== Summary ===");
  console.log(
    `Scenarios: ${scenarioPassed} passed, ${scenarioFailed} failed, ${results.length} total.`,
  );
  console.log(
    `Checks: ${checksPassed} passed, ${checksFailed} failed, ${allChecks.length} total.`,
  );
  console.log(`Elapsed: ${Date.now() - started} ms.`);

  console.log("\n=== Response Times ===");
  const responseLines = responseTimeReport(metrics);
  if (responseLines.length === 0) console.log("  No calls recorded.");
  else for (const line of responseLines) console.log(line);

  console.log("\n=== Failed Contract Validations ===");
  console.log(`  Count: ${metrics.contractValidationFailures.length}`);
  for (const failure of metrics.contractValidationFailures) {
    console.log(`  - ${failure}`);
  }

  console.log("\n=== Duplicate Actions Detected ===");
  console.log(`  Count: ${metrics.duplicateActionsDetected}`);

  console.log("\n=== Missing Features ===");
  for (const feature of missingFeatures()) {
    console.log(`  - ${feature}`);
  }

  console.log("\n=== What Is Real, Simulated, or Untested ===");
  console.log("  Tested through the real harness: MCP front door, Standard Webhooks auth, describe, submit_order, order_status, deliver schemas, OrderManager background state and persistence, DeliveryManager request_id replay and persistence, webhook-id replay, error handling.");
  console.log("  Simulated locally: Fake world tools and scenario services, scripted people answers, Halden Trail app and versions, policy rules, approval webhooks, order workflow adapter, in-process blue-green switch, local HTTP loopback.");
  console.log("  Requires official Sim Hours: public HTTPS or relay registration, real check health/contract, real people and model gateway, full 40-ticket compressed shift, Friday unknown client, official scoring and grading.");
  console.log("  Scenarios not run: none of the 9 requested scenarios. Untested parts are listed above.");

  console.log("\n=== Failed Check Details ===");
  if (checksFailed === 0) {
    console.log("  None.");
  } else {
    for (const result of results) {
      for (const check of result.checks.filter((item) => !item.passed)) {
        console.log(`  - [${result.name}] ${check.name}${check.detail ? `: ${truncate(check.detail, 600)}` : ""}`);
      }
    }
  }

  process.exitCode = checksFailed > 0 || scenarioFailed > 0 ? 1 : 0;
}

main().catch((error: unknown) => {
  console.error("Simulation runner failed:", error);
  process.exitCode = 1;
});

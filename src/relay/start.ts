import "dotenv/config";
import { createProductionRuntime } from "../core/production-runtime.js";
import { readRelayConfig } from "./config.js";
import { RelayWorker } from "./worker.js";
import { HARNESS_NAME, HARNESS_VERSION, describeHarness } from "../contract/tools.js";
import { loadProductionDependencies } from "../core/production-dependencies.js";

async function main(): Promise<void> {
  const config = readRelayConfig();
  const { trusted, discovery, discoveryOnly, autonomous } =
    await loadProductionDependencies();

  console.log(`${HARNESS_NAME} ${HARNESS_VERSION} relay worker starting.`);
  console.log(`Relay URL: ${config.relayUrl}`);
  console.log(`Wait seconds: ${config.waitSeconds}`);

  const runtime = createProductionRuntime({
    local: trusted?.local,
    examination: trusted?.examination,
    factoryRelease: !!trusted || autonomous,
    discovery,
    requireTrustedProfile: true,
    allowDiscoveryOnlyWithoutProfile: discoveryOnly,
    autonomousBuild: autonomous,
  });
  console.log(trusted
    ? "Trusted executable profile and local holdout gate loaded; generic Factory releases are enabled for its trusted contracts."
    : discoveryOnly
      ? "Discovery-only mode enabled: generic orders may collect evidence and save molds; executable builds, examination, activation, and release are blocked."
      : "No trusted executable profile configured; unknown clients are built autonomously from the discovered mold. Halden compatibility remains available.");
  console.log(
    "Keep this process running and polling while you click Check health / Check contract in Sim Hours.",
  );

  const worker = new RelayWorker({
    config,
    context: {
      ...runtime,
      describe: () => describeHarness(),
    },
    onError: (error) => {
      console.error(
        "Relay worker error:",
        error instanceof Error ? `${error.name}: ${error.message}` : String(error),
      );
    },
  });

  await worker.connect();
  console.log("Relay connected. Polling for items.");

  const shutdown = async () => {
    await worker.close();
    await runtime.shutdown();
    process.exit(0);
  };

  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());

  await worker.run();
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Relay worker failed.");
  process.exit(1);
});

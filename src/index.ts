import { createProductionRuntime } from "./core/production-runtime.js";
import "dotenv/config";
import { HARNESS_NAME, HARNESS_VERSION } from "./contract/tools.js";
import { createHttpServer, readConfig } from "./server.js";
import { loadProductionDependencies } from "./core/production-dependencies.js";

try {
  const config = readConfig();
  const { trusted, discovery, discoveryOnly, autonomous } =
    await loadProductionDependencies();
  const runtime = createProductionRuntime({
    storageDir: config.ordersDir,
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
  const server = createHttpServer({ ...config, runtime });

  server.on("error", (error: Error) => {
    console.error(`Server error: ${error.message}`);
    process.exitCode = 1;
  });

  server.listen(config.port, config.host, () => {
    const address = server.address();
    const port = typeof address === "object" && address !== null ? address.port : config.port;

    console.log(`${HARNESS_NAME} ${HARNESS_VERSION} started.`);
    console.log(`Health check: http://${config.host}:${port}/health`);
    console.log(`MCP endpoint: http://${config.host}:${port}${config.mcpPath}`);
  });

  const shutdown = () => {
    server.close(() => void runtime.shutdown().then(() => process.exit(0)));
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
} catch (error) {
  console.error(error instanceof Error ? error.message : "Failed to start server.");
  process.exit(1);
}

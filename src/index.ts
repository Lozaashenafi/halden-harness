import { createProductionRuntime } from "./core/production-runtime.js";
import "dotenv/config";
import { HARNESS_NAME, HARNESS_VERSION } from "./contract/tools.js";
import { createHttpServer, readConfig } from "./server.js";

try {
  const config = readConfig();
  const runtime = createProductionRuntime({ storageDir: config.ordersDir });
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

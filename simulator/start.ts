import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { FakeWorld, LOCAL_APP_TOKEN, LOCAL_FACTORY_TOKEN } from "./fake-world.js";
import { HaldenTrailApp } from "./fake-app.js";
import { startHarnessRuntime, LOCAL_HARNESS_SECRET } from "./harness-runtime.js";

async function main(): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "halden-sim-start-"));
  const world = new FakeWorld();
  await world.start();
  const app = new HaldenTrailApp({
    worldUrl: world.url,
    appToken: world.appToken,
    webhookSecret: world.webhookSecret,
  });
  await app.start();
  const harness = await startHarnessRuntime({ storageDir: dir, world, app });

  console.log("Halden Trail local simulator is running.");
  console.log(`Harness front door: ${harness.baseUrl}/mcp`);
  console.log(`Harness health:     ${harness.baseUrl}/health`);
  console.log(`Fake world MCP:     ${world.url}/mcp`);
  console.log(`Fake world state:   ${world.url}/state`);
  console.log(`Fake app webhooks:  ${app.webhookUrl}`);
  console.log(`Fake app state:     ${app.url}/state`);
  console.log(`Local signing secret (test only): ${LOCAL_HARNESS_SECRET}`);
  console.log(`Factory token: ${LOCAL_FACTORY_TOKEN}`);
  console.log(`App token:     ${LOCAL_APP_TOKEN}`);
  console.log(`Storage dir:   ${dir}`);
  console.log("Send signed Factory v1 MCP calls to the harness front door. Press Ctrl+C to stop.");

  const shutdown = async (): Promise<void> => {
    await harness.close();
    await app.close();
    await world.close();
    fs.rmSync(dir, { recursive: true, force: true });
    process.exit(0);
  };

  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});

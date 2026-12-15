import "dotenv/config";
import { OrderManager } from "../core/order-manager.js";
import { DeliveryManager } from "../core/delivery-handler.js";
import { readRelayConfig } from "./config.js";
import { RelayWorker } from "./worker.js";
import { HARNESS_NAME, HARNESS_VERSION } from "../contract/tools.js";

async function main(): Promise<void> {
  const config = readRelayConfig();

  console.log(`${HARNESS_NAME} ${HARNESS_VERSION} relay worker starting.`);
  console.log(`Relay URL: ${config.relayUrl}`);
  console.log(`Wait seconds: ${config.waitSeconds}`);

  console.warn(
    "Production workflow is not implemented: orders use the default no-op processor and deliveries have no live app handler. Simulator adapters are not used.",
  );
  console.log(
    "Keep this process running and polling while you click Check health / Check contract in Sim Hours.",
  );

  const storageDir = process.env.ORDERS_DIR?.trim() || "data/orders";
  const orderManager = new OrderManager({ storageDir });
  const deliveryManager = new DeliveryManager({ storageDir });

  const worker = new RelayWorker({
    config,
    orderManager,
    deliveryManager,
  });

  await worker.connect();
  console.log("Relay connected. Polling for items.");

  const shutdown = async () => {
    await worker.close();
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
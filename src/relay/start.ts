import "dotenv/config";
import { OrderManager } from "../core/order-manager.js";
import { DeliveryManager } from "../core/delivery-handler.js";
import { LiveProductStore } from "../core/live-products.js";
import { ProductionApp } from "../core/production-app.js";
import { createProductionOrderProcessor } from "../core/production-workflow.js";
import { readRelayConfig } from "./config.js";
import { RelayWorker } from "./worker.js";
import {
  HARNESS_NAME,
  HARNESS_VERSION,
  describeHarness,
} from "../contract/tools.js";

async function main(): Promise<void> {
  const config = readRelayConfig();

  console.log(`${HARNESS_NAME} ${HARNESS_VERSION} relay worker starting.`);
  console.log(`Relay URL: ${config.relayUrl}`);
  console.log(`Wait seconds: ${config.waitSeconds}`);

  const storageDir = process.env.ORDERS_DIR?.trim() || "data/orders";
  const products = new LiveProductStore({ storageDir });
  const orderManager = new OrderManager({
    storageDir,
    processor: createProductionOrderProcessor({ storageDir, products }),
  });
  const productionApp = new ProductionApp({
    storageDir,
    products,
    resolveWorld: (productId) => orderManager.getWorldForProduct(productId),
  });
  const deliveryManager = new DeliveryManager({
    storageDir,
    handler: (input) => productionApp.handleDelivery(input),
  });

  console.log(
    "Production workflow enabled: discovery, build, live version routing and app webhooks.",
  );
  console.log(
    "Keep this process running and polling while you click Check health / Check contract in Sim Hours.",
  );

  const worker = new RelayWorker({
    config,
    context: {
      orderManager,
      deliveryManager,
      describe: () => describeHarness(),
      handleWebhook: (event) => productionApp.handleWebhook(event),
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

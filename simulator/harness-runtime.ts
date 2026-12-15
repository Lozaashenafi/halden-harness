import type http from "node:http";
import type { AddressInfo } from "node:net";
import { DeliveryManager } from "../src/core/delivery-handler.js";
import { OrderManager } from "../src/core/order-manager.js";
import { createHttpServer } from "../src/server.js";
import type { OrderProcessor } from "../src/types/order.js";
import type { HaldenTrailApp } from "./fake-app.js";
import {
  LOCAL_FACTORY_TOKEN,
  WorldHttpClient,
  type FakeWorld,
} from "./fake-world.js";

export const LOCAL_HARNESS_SECRET = `whsec_${Buffer.from(
  "local-harness-registration-secret",
  "utf8",
).toString("base64")}`;

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export type SimWorkflowOptions = {
  world: FakeWorld;
  app: HaldenTrailApp;
  stageDelayMs?: number;
};

/**
 * Simulator workflow adapter.
 *
 * The production harness has no built-in discovery/build worker yet. This
 * processor is the local stand-in for that missing workflow. It updates the
 * real OrderManager through the public processor callback, calls the fake
 * world tools, and registers the fake app version.
 */
export function createSimWorkflow(options: SimWorkflowOptions): OrderProcessor {
  const { world, app } = options;
  const delayMs = options.stageDelayMs ?? 20;

  return async (order, { updateStatus }) => {
    const worldClient = new WorldHttpClient(world.url, LOCAL_FACTORY_TOKEN);

    if (order.kind === "new_product") {
      const productId = order.product_id ?? order.order_id;

      updateStatus({
        state: "discovering",
        stage: "analyse",
        note: "Asking the client's people questions.",
      });
      await wait(delayMs);
      await worldClient.call("view", {});
      for (const question of [
        { persona_id: "rosa", question: "What does success mean for the refund desk?" },
        { persona_id: "tomas", question: "What are the approval limit and fee rules?" },
        { persona_id: "ivy", question: "What are the return rules and reply style?" },
        { persona_id: "sam", question: "What systems, errors and approvals should we handle?" },
      ]) {
        await worldClient.call("ask_person", question);
      }

      updateStatus({
        state: "building",
        stage: "implement",
        note: "Building the returns policy from the mold.",
      });
      await wait(delayMs);

      updateStatus({
        state: "testing",
        stage: "evaluate",
        note: "Running checks against the practice copy.",
      });
      await wait(delayMs);
      await worldClient.call("practice_reset", {});

      updateStatus({
        state: "deploying",
        stage: "deploy",
        note: "Deploying version 1.0.0.",
      });
      await wait(delayMs);

      app.registerVersion(productId, "1.0.0", "base");
      await worldClient.call("mark_build_complete", {
        order_id: order.order_id,
        release: {
          version: "1.0.0",
          product_id: productId,
          repo_url: "https://example.test/halden-harness-products/halden-trail",
          commit_sha: "sim-commit-1",
          image_digest: "sha256:sim-release-1",
          webhook_url: app.webhookUrl,
          endpoints: { health: app.healthUrl },
          notes: "Built by the local simulator workflow adapter.",
        },
      });
      app.setLiveVersion(productId, "1.0.0");

      updateStatus({
        state: "live",
        stage: "deploy",
        release: "1.0.0",
        note: "Released version 1.0.0.",
      });
      return;
    }

    const productId = order.product_id;
    const liveBefore = app.getLiveVersion(productId);

    updateStatus({
      state: "discovering",
      stage: "analyse",
      note: `Reviewing the change order. Version ${liveBefore ?? "1.0.0"} stays live.`,
    });
    await wait(delayMs);
    await worldClient.call("view", {});

    updateStatus({
      state: "building",
      stage: "implement",
      note: "Building the holiday returns policy.",
    });
    await wait(delayMs);

    const newVersion = app.nextVersion(productId);
    app.registerVersion(productId, newVersion, "holiday");

    updateStatus({
      state: "testing",
      stage: "evaluate",
      note: `Testing version ${newVersion} against the practice copy.`,
    });
    await wait(delayMs);
    await worldClient.call("practice_reset", {});

    updateStatus({
      state: "deploying",
      stage: "deploy",
      note: `Starting version ${newVersion} beside the live version.`,
    });
    await wait(delayMs);

    app.setLiveVersion(productId, newVersion);

    await worldClient.call("report_change_live", {
      order_id: order.order_id,
      version: newVersion,
      commit_sha: "sim-commit-change",
      endpoints: { health: app.healthUrl },
    });

    updateStatus({
      state: "live",
      stage: "deploy",
      release: newVersion,
      note: `Version ${newVersion} is live.`,
    });
  };
}

export type HarnessRuntimeOptions = {
  storageDir: string;
  world: FakeWorld;
  app: HaldenTrailApp;
  signingSecret?: string;
  stageDelayMs?: number;
  resumePending?: boolean;
  processor?: OrderProcessor;
};

export type HarnessRuntime = {
  baseUrl: string;
  mcpUrl: string;
  orderManager: OrderManager;
  deliveryManager: DeliveryManager;
  close: () => Promise<void>;
  waitForIdle: () => Promise<void>;
};

/**
 * Start the real harness HTTP server with the real managers and stores.
 * The processor and delivery handler are simulator adapters.
 */
export async function startHarnessRuntime(
  options: HarnessRuntimeOptions,
): Promise<HarnessRuntime> {
  const signingSecret = options.signingSecret ?? LOCAL_HARNESS_SECRET;
  const processor =
    options.processor ??
    createSimWorkflow({
      world: options.world,
      app: options.app,
      stageDelayMs: options.stageDelayMs,
    });

  const orderManager = new OrderManager({
    storageDir: options.storageDir,
    processor,
    resumePending: options.resumePending ?? true,
  });

  const deliveryManager = new DeliveryManager({
    storageDir: options.storageDir,
    handler: (input) => options.app.handleDelivery(input),
  });

  const server: http.Server = createHttpServer({
    host: "127.0.0.1",
    port: 0,
    mcpPath: "/mcp",
    signingSecret,
    maxSignatureAgeSeconds: 300,
    ordersDir: options.storageDir,
    orderManager,
    deliveryManager,
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });

  const port = (server.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}`;
  let closed = false;

  return {
    baseUrl,
    mcpUrl: `${baseUrl}/mcp`,
    orderManager,
    deliveryManager,
    close: () => {
      if (closed) return Promise.resolve();
      closed = true;
      return new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
    },
    waitForIdle: () => orderManager.waitForIdle(),
  };
}

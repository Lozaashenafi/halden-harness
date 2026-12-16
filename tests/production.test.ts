import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { OrderManager } from "../src/core/order-manager.js";
import { LiveProductStore } from "../src/core/live-products.js";
import { ProductionApp } from "../src/core/production-app.js";
import {
  ProductionWorkflowStore,
  createProductionOrderProcessor,
} from "../src/core/production-workflow.js";
import type { NewProductOrderInput, OrderInput } from "../src/types/order.js";
import type { DeliverInput } from "../src/types/delivery.js";
import { FakeWorld } from "../simulator/fake-world.js";

const CHANGE_TEXT =
  "Our holiday returns policy starts now. Orders delivered from November 15 to December 31 get 45 days for a full refund; other orders keep 30. Store credit for late returns gets a 10% bonus on the credit amount, after the label fee. And finance wants to see more of the refunds: the approval limit drops to $150. Everything else stays the same.";

function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "halden-production-"));
}

function removeTempDir(dir: string): void {
  fs.rmSync(dir, { recursive: true, force: true });
}

function worldContext(world: FakeWorld): NewProductOrderInput["world"] {
  return {
    mcp_url: `${world.url}/mcp`,
    factory_token: world.factoryToken,
    app_token: world.appToken,
    webhook_secret: world.webhookSecret,
    inbound_url: `${world.url}/inbound`,
    inbound_secret: world.inboundSecret,
    expires_at: "2027-01-01T00:00:00.000Z",
  };
}

function newProductOrder(world: FakeWorld): NewProductOrderInput {
  return {
    order_id: "order-1",
    run_id: "run-1",
    kind: "new_product",
    client_name: "Halden Trail",
    request_text: "Build a returns and refund desk for our support team.",
    world: worldContext(world),
    virtual_now: "2026-12-14T06:00:00.000Z",
  };
}

function changeOrder(world: FakeWorld): Extract<OrderInput, { kind: "change" }> {
  return {
    order_id: "order-change-1",
    run_id: "run-1",
    kind: "change",
    product_id: "order-1",
    client_name: "Halden Trail",
    request_text: CHANGE_TEXT,
    world: worldContext(world),
    virtual_now: "2026-12-14T09:00:00.000Z",
  };
}

function ticketDelivery(
  requestId: string,
  ticketId: string,
  virtualNow = "2026-12-14T08:00:00.000Z",
): DeliverInput {
  return {
    product_id: "order-1",
    request_id: requestId,
    kind: "ticket.created",
    virtual_now: virtualNow,
    payload: { ticket_id: ticketId },
  };
}

async function bootstrap(): Promise<{
  dir: string;
  world: FakeWorld;
  products: LiveProductStore;
  orderManager: OrderManager;
  app: ProductionApp;
  close: () => Promise<void>;
}> {
  const dir = makeTempDir();
  const world = new FakeWorld();
  await world.start();
  const products = new LiveProductStore({ storageDir: dir });
  const orderManager = new OrderManager({
    storageDir: dir,
    processor: createProductionOrderProcessor({ storageDir: dir, products }),
  });
  const app = new ProductionApp({
    storageDir: dir,
    products,
    resolveWorld: (productId) => orderManager.getWorldForProduct(productId),
  });

  return {
    dir,
    world,
    products,
    orderManager,
    app,
    close: async () => {
      await world.close();
      removeTempDir(dir);
    },
  };
}

test("production processor discovers, builds and deploys a new product through world tools", async () => {
  const env = await bootstrap();

  try {
    env.orderManager.submitOrder(newProductOrder(env.world));
    await env.orderManager.waitForIdle();

    const status = env.orderManager.getOrderStatus("order-1");
    assert.equal(status?.state, "live");
    assert.equal(status?.release, "1.0.0");

    const tools = env.world.calls.map((call) => call.tool);
    assert.equal(tools.includes("view"), true);
    assert.equal(
      env.world.calls.filter((call) => call.tool === "ask_person").length >= 1,
      true,
    );
    assert.equal(tools.includes("practice_reset"), true);
    assert.equal(tools.includes("mark_build_complete"), true);
    assert.equal(env.world.releases["order-1"]?.version, "1.0.0");
    assert.equal(env.world.phase, "shift");
    assert.equal(env.products.getLiveVersion("order-1"), "1.0.0");
    assert.equal(env.world.changeReports.length, 0);
  } finally {
    await env.close();
  }
});

test("production processor skips persisted completed steps after a restart", async () => {
  const dir = makeTempDir();
  const world = new FakeWorld();
  await world.start();

  try {
    const progress = new ProductionWorkflowStore(dir);
    progress.markStep("order-1", "discovery");
    progress.markStep("order-1", "practice_reset");

    const products = new LiveProductStore({ storageDir: dir });
    const orderManager = new OrderManager({
      storageDir: dir,
      processor: createProductionOrderProcessor({
        storageDir: dir,
        products,
        workflowStore: progress,
      }),
    });

    orderManager.submitOrder(newProductOrder(world));
    await orderManager.waitForIdle();

    const tools = world.calls.map((call) => call.tool);
    assert.equal(tools.includes("view"), false);
    assert.equal(tools.includes("ask_person"), false);
    assert.equal(tools.includes("practice_reset"), false);
    assert.equal(tools.includes("mark_build_complete"), true);

    const status = orderManager.getOrderStatus("order-1");
    assert.equal(status?.state, "live");
    assert.equal(status?.release, "1.0.0");
  } finally {
    await world.close();
    removeTempDir(dir);
  }
});

test("production delivery handles refunds, approvals and duplicate webhooks exactly once", async () => {
  const env = await bootstrap();

  try {
    env.orderManager.submitOrder(newProductOrder(env.world));
    await env.orderManager.waitForIdle();

    const refunded = await env.app.handleDelivery(ticketDelivery("req-1", "T-1"));
    assert.equal(refunded.status, "handled");
    assert.equal(refunded.served_by_version, "1.0.0");
    assert.equal(
      env.world.live.refunds.filter((action) => action.order_id === "O-1001").length,
      1,
    );
    assert.equal(
      env.world.live.refunds.find((action) => action.order_id === "O-1001")?.amount,
      172,
    );

    const deferred = await env.app.handleDelivery(ticketDelivery("req-2", "T-2"));
    assert.equal(deferred.status, "deferred");
    assert.equal(deferred.served_by_version, "1.0.0");
    const approvals = Object.values(env.world.live.approvals);
    assert.equal(approvals.length, 1);
    const approvalId = approvals[0]!.approval_id;
    assert.equal(approvals[0]!.amount, 412);

    const decided = await env.app.handleWebhook({
      webhookId: "wh-approval-1",
      type: "approval.decided",
      data: {
        approval_id: approvalId,
        subject: "T-2",
        amount: 412,
        decision: "approved",
        by: "rosa",
      },
    });
    assert.deepEqual(decided, { ok: true, processed: true });
    assert.equal(
      env.world.live.refunds.filter((action) => action.order_id === "O-1002").length,
      1,
    );
    assert.equal(
      env.world.live.refunds.find((action) => action.order_id === "O-1002")?.amount,
      412,
    );
    assert.equal(env.app.getTicketOutcome("order-1", "T-2")?.status, "handled");

    const duplicateSameId = await env.app.handleWebhook({
      webhookId: "wh-approval-1",
      type: "approval.decided",
      data: {
        approval_id: approvalId,
        subject: "T-2",
        amount: 412,
        decision: "approved",
        by: "rosa",
      },
    });
    assert.equal(duplicateSameId.duplicate, true);

    const duplicateEvent = await env.app.handleWebhook({
      webhookId: "wh-approval-2",
      type: "approval.decided",
      data: {
        approval_id: approvalId,
        subject: "T-2",
        amount: 412,
        decision: "approved",
        by: "rosa",
      },
    });
    assert.equal(duplicateEvent.duplicate, true);
    assert.equal(
      env.world.live.refunds.filter((action) => action.order_id === "O-1002").length,
      1,
    );

    // A repeated ticket under a new request id must not move money again.
    const duplicateTicket = await env.app.handleDelivery(ticketDelivery("req-3", "T-2"));
    assert.equal(duplicateTicket.status, "handled");
    assert.equal(duplicateTicket.served_by_version, "1.0.0");
    assert.equal(
      env.world.live.refunds.filter((action) => action.order_id === "O-1002").length,
      1,
    );

    const settled = await env.app.handleWebhook({
      webhookId: "wh-refund-1",
      type: "refund.settled",
      data: {
        refund_id: "R-1",
        order_id: "O-1001",
        amount: 172,
        status: "settled",
      },
    });
    assert.deepEqual(settled, { ok: true, processed: true });
    const settledDuplicate = await env.app.handleWebhook({
      webhookId: "wh-refund-2",
      type: "refund.settled",
      data: {
        refund_id: "R-1",
        order_id: "O-1001",
        amount: 172,
        status: "settled",
      },
    });
    assert.equal(settledDuplicate.duplicate, true);

    // A new app instance uses the persisted approval and event state.
    const restarted = new ProductionApp({
      storageDir: env.dir,
      products: env.products,
      resolveWorld: (productId) => env.orderManager.getWorldForProduct(productId),
    });
    const afterRestart = await restarted.handleWebhook({
      webhookId: "wh-approval-3",
      type: "approval.decided",
      data: {
        approval_id: approvalId,
        subject: "T-2",
        amount: 412,
        decision: "approved",
        by: "rosa",
      },
    });
    assert.equal(afterRestart.duplicate, true);
    assert.equal(
      env.world.live.refunds.filter((action) => action.order_id === "O-1002").length,
      1,
    );

    const scheduled = await env.app.handleDelivery({
      product_id: "order-1",
      request_id: "req-schedule",
      kind: "schedule.daily",
      virtual_now: "2026-12-14T18:00:00.000Z",
      payload: {},
    });
    assert.equal(scheduled.status, "handled");
    assert.equal(scheduled.served_by_version, "1.0.0");
  } finally {
    await env.close();
  }
});

test("production change order switches live version and routes new traffic to it", async () => {
  const env = await bootstrap();

  try {
    env.orderManager.submitOrder(newProductOrder(env.world));
    await env.orderManager.waitForIdle();

    const before = await env.app.handleDelivery(
      ticketDelivery("req-before", "T-13", "2026-12-14T08:00:00.000Z"),
    );
    assert.equal(before.status, "handled");
    assert.equal(before.served_by_version, "1.0.0");
    assert.equal(
      env.world.live.refunds.find((action) => action.order_id === "O-1013")?.amount,
      250,
    );

    env.orderManager.submitOrder(changeOrder(env.world));
    await env.orderManager.waitForIdle();

    const status = env.orderManager.getOrderStatus("order-change-1");
    assert.equal(status?.state, "live");
    assert.equal(status?.release, "2.0.0");
    assert.equal(env.products.getLiveVersion("order-1"), "2.0.0");
    assert.equal(Boolean(env.products.getVersionConfig("order-1", "1.0.0")), true);
    assert.equal(Boolean(env.products.getVersionConfig("order-1", "2.0.0")), true);
    assert.equal(env.world.changeReports.length, 1);
    assert.equal(env.world.changeReports[0]?.version, "2.0.0");

    const afterThreshold = await env.app.handleDelivery(
      ticketDelivery("req-ch1", "T-CH1", "2026-12-15T08:00:00.000Z"),
    );
    assert.equal(afterThreshold.status, "deferred");
    assert.equal(afterThreshold.served_by_version, "2.0.0");
    assert.equal(
      Object.values(env.world.live.approvals).some(
        (approval) => approval.ticket_id === "T-CH1" && approval.amount === 172,
      ),
      true,
    );

    const afterLate = await env.app.handleDelivery(
      ticketDelivery("req-ch2", "T-CH2", "2026-12-15T08:00:00.000Z"),
    );
    assert.equal(afterLate.status, "handled");
    assert.equal(afterLate.served_by_version, "2.0.0");
    assert.equal(afterLate.summary?.includes("167.20"), true);
  } finally {
    await env.close();
  }
});

test("production delivery rejects an unknown product with no live version", async () => {
  const env = await bootstrap();

  try {
    const result = await env.app.handleDelivery({
      product_id: "missing-product",
      request_id: "req-missing",
      kind: "ticket.created",
      virtual_now: "2026-12-14T08:00:00.000Z",
      payload: { ticket_id: "T-1" },
    });
    assert.equal(result.status, "rejected");
    assert.equal(result.served_by_version, undefined);
    assert.equal(result.summary, "No live version is available for this product.");
  } finally {
    await env.close();
  }
});

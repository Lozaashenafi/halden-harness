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
    processor: createProductionOrderProcessor({ storageDir: dir, products, allowInsecureLocalWorld: true }),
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
    assert.equal(env.world.calls.filter((call) => call.tool === "ask_person").length >= 1, true);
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
        allowInsecureLocalWorld: true,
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
    assert.equal(env.world.live.refunds.filter((action) => action.order_id === "O-1001").length, 1);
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
    assert.equal(env.world.live.refunds.filter((action) => action.order_id === "O-1002").length, 1);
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
    assert.equal(env.world.live.refunds.filter((action) => action.order_id === "O-1002").length, 1);

    // A repeated ticket under a new request id must not move money again.
    const duplicateTicket = await env.app.handleDelivery(ticketDelivery("req-3", "T-2"));
    assert.equal(duplicateTicket.status, "handled");
    assert.equal(duplicateTicket.served_by_version, "1.0.0");
    assert.equal(env.world.live.refunds.filter((action) => action.order_id === "O-1002").length, 1);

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
    assert.equal(env.world.live.refunds.filter((action) => action.order_id === "O-1002").length, 1);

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

import { createProductionRuntime } from "../src/core/production-runtime.js";
import { allocate, normalizeOrder } from "../src/core/world-service-adapter.js";
import { createHttpServer } from "../src/server.js";
import { buildWebhookSignature } from "../src/auth.js";
import { RelayWorker } from "../src/relay/worker.js";
import { FakeRelayServer } from "../src/relay/fake-relay.js";
import { once } from "node:events";

async function fixture(t: test.TestContext) {
  const env = await bootstrap();
  t.after(env.close);
  env.orderManager.submitOrder(newProductOrder(env.world));
  await env.orderManager.waitForIdle();
  return env;
}

test("production E1-E10, outage recovery, prompt injection and line calls", async (t) => {
  const { world, app } = await fixture(t);
  world.helpdeskOutageRemaining = 1;
  const run = (n: number) => app.handleDelivery(ticketDelivery("r" + n, "T-" + n));
  await run(1);
  assert.deepEqual(
    world.live.refunds.map((r) => r.amount),
    [172],
  );
  assert.equal(Object.keys(world.live.approvals).length, 0);
  assert.equal(world.live.labels.length, 1);
  const payment = world.calls.find((c) => c.tool === "payments_refund_line")!;
  assert.equal(payment.role, "app");
  assert.equal(payment.args.line_id, "O-1001-L1");
  assert.equal(payment.args.amount, 172);
  assert.equal((await run(2)).status, "deferred");
  assert.equal(Object.values(world.live.approvals)[0].amount, 412);
  assert.equal(world.live.refunds.length, 1);
  assert.match((await run(3)).summary!, /152.00.*exchange/);
  await run(4);
  assert.equal(world.live.replacements[0].status, "shipped");
  assert.equal(world.live.labels.at(-1)?.mode, "free");
  assert.match((await run(5)).summary!, /final sale/);
  await run(6);
  assert.equal(world.live.helpdeskStatus["T-6"], "waiting_on_customer");
  await run(7);
  assert.equal(world.live.credits[0].amount, 82);
  await run(8);
  await run(9);
  await run(10);
  for (const n of [8, 10]) assert.equal(world.live.helpdeskStatus["T-" + n], "with_person");
  assert.deepEqual(
    world.live.refunds.map((r) => r.amount),
    [172, 43.43],
  );
  await run(15);
  await run(16);
  assert.deepEqual(
    world.live.refunds.map((r) => r.amount),
    [172, 43.43, 172],
  );
  await run(17);
  assert.deepEqual(
    world.live.refunds.slice(-2).map((r) => r.amount),
    [45, 6.95],
  );
  assert.equal(world.releases["order-1"].commit_sha, undefined);
  assert.equal(world.releases["order-1"].image_digest, undefined);
  assert.equal(world.releases["order-1"].repo_url, undefined);
});

test("currency metadata, balances and exact cent allocation", () => {
  const order = {
    order_id: "o",
    gift: false,
    open_dispute: false,
    lines: [{ line_id: "a", price_paid: 1200 }],
  };
  assert.equal(
    normalizeOrder({ order: { ...order, amounts_minor: false } }).lines![0].price_paid,
    1200,
  );
  assert.equal(
    normalizeOrder({ ...order, currency_unit: "minor", lines: [{ line_id: "a", price_paid: 500 }] })
      .lines![0].price_paid,
    5,
  );
  assert.throws(() => normalizeOrder(order));
  assert.throws(() => normalizeOrder({ ...order, currency_unit: "major", amounts_minor: true }));
  assert.throws(() =>
    normalizeOrder({
      ...order,
      amounts_minor: true,
      lines: [{ line_id: "a", price_paid: 500, remaining: 501 }],
    }),
  );
  const shares = allocate(
    ["a", "b", "c"].map((lineId) => ({ lineId, amount: 1 })),
    2,
    "t",
  );
  assert.deepEqual(
    shares.map((s) => s.amount),
    [0.67, 0.66, 0.67],
  );
});

test("ambiguous identification, failed history and invalid dates cannot pay", async (t) => {
  const { world, app } = await fixture(t);
  const live = world.live;
  delete live.tickets["T-1"].order_number;
  live.orders["O-1002"].customer_email = live.tickets["T-1"].customer_email;
  await app.handleDelivery(ticketDelivery("a", "T-1"));
  assert.equal(live.helpdeskStatus["T-1"], "waiting_on_customer");
  live.orders["O-1009"].delivered_at = "invalid";
  await assert.rejects(app.handleDelivery(ticketDelivery("b", "T-9")));
  const original = world.handleTool.bind(world);
  world.handleTool = async (role, name, args) => {
    if (name === "helpdesk_customer_returns") throw Error("offline");
    return original(role, name, args);
  };
  await app.handleDelivery(ticketDelivery("c", "T-13"));
  assert.equal(live.helpdeskStatus["T-13"], "with_person");
  assert.equal(live.refunds.length, 0);
});

test("virtual day 30/31/60/61 and defect anniversary", async (t) => {
  const { world, app } = await fixture(t);
  for (const [n, day] of [30, 31, 60, 61, 365, 366].entries()) {
    const ticket = "D" + day;
    const source = day > 61 ? "T-4" : "T-1";
    const order = day > 61 ? "O-1004" : "O-1001";
    const number = "N" + n;
    world.live.tickets[ticket] = {
      ...world.live.tickets[source],
      ticket_id: ticket,
      order_number: number,
    };
    world.live.orders[ticket] = {
      ...structuredClone(world.live.orders[order]),
      order_id: ticket,
      order_number: number,
      delivered_at: "2025-01-01",
    };
    const result = await app.handleDelivery(
      ticketDelivery(ticket, ticket, new Date(Date.UTC(2025, 0, 1 + day)).toISOString()),
    );
    assert.match(
      result.summary!,
      day === 30 ? /172.00/ : day <= 60 ? /credit/ : day === 365 ? /Replacement/ : /Declined/,
    );
  }
});

test("partial multi-line R7 plan reconciles once after restart", async (t) => {
  const { world, app, products, dir, orderManager } = await fixture(t);
  const ticket = world.live.tickets["T-1"];
  ticket.returned_items!.push("Bag");
  Object.assign(ticket, { incomplete_items: ["Bag"] });
  world.live.orders["O-1001"].lines.push({
    line_id: "L2",
    name: "Bag",
    price_paid: 40,
    final_sale: false,
  });
  const original = world.handleTool.bind(world);
  world.handleTool = async (role, name, args) => {
    if (name === "payments_refund_line" && args.line_id === "L2") throw Error("offline");
    return original(role, name, args);
  };
  await assert.rejects(app.handleDelivery(ticketDelivery("a", "T-1")));
  assert.equal(world.live.refunds.length, 1);
  world.handleTool = original;
  const next = new ProductionApp({
    storageDir: dir,
    products,
    resolveWorld: (id) => orderManager.getWorldForProduct(id),
  });
  await next.reconcile();
  await next.reconcile();
  assert.equal(world.live.refunds.length, 2);
  assert.equal(
    world.live.refunds.reduce((s, r) => s + r.amount, 0),
    206,
  );
  assert.equal(world.live.labels.length, 1);
});

test("active run isolation, replay, expiry, old approvals and fresh world after restart", async (t) => {
  const dir = makeTempDir();
  const a = new FakeWorld(),
    b = new FakeWorld({ appToken: "second-local", factoryToken: "second-factory" });
  await a.start();
  await b.start();
  t.after(async () => {
    await a.close();
    await b.close();
    removeTempDir(dir);
  });
  let now = Date.UTC(2026, 11, 14);
  const start = () => createProductionRuntime({ storageDir: dir, now: () => now, allowInsecureLocalWorld: true });
  let runtime = start();
  const first = newProductOrder(a);
  const second = {
    ...newProductOrder(b),
    run_id: "next",
    order_id: "order-2",
    product_id: "order-2",
  };
  second.world.expires_at = "2028-01-01";
  const ack = runtime.orderManager.submitOrder(first);
  assert.equal(ack.accepted, true);
  assert.deepEqual(runtime.orderManager.submitOrder(first), ack);
  assert.equal(runtime.orderManager.submitOrder(second).accepted, true);
  assert.equal(runtime.active()?.b.run, first.run_id);
  assert.equal(runtime.active()?.orders.getOrder(second.order_id), undefined);
  const old = runtime.active()!;
  await old.orders.waitForIdle();
  for (let i = 0; i < 100 && runtime.orderManager.getOrderStatus(second.order_id)?.state !== "live"; i++)
    await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(runtime.orderManager.getOrderStatus(second.order_id)?.state, "live");
  const delivery = ticketDelivery("shared", "T-1");
  await Promise.all([
    runtime.deliveryManager.deliver(delivery),
    runtime.deliveryManager.deliver(delivery),
  ]);
  await runtime.deliveryManager.deliver(ticketDelivery("expensive", "T-2"));
  await runtime.shutdown();
  runtime = start();
  await runtime.deliveryManager.deliver(delivery);
  assert.equal(a.live.refunds.length, 1);
  now = Date.UTC(2027, 0, 2);
  assert.equal(runtime.orderManager.getOrderStatus(first.order_id), undefined);
  assert.equal(runtime.orderManager.submitOrder(second).accepted, true);
  await runtime.active()!.orders.waitForIdle();
  assert.equal(b.calls.filter((c) => c.tool === "view").length, 1);
  const secondDelivery = { ...delivery, product_id: "order-2", request_id: "shared-second" };
  await runtime.deliveryManager.deliver(secondDelivery);
  await runtime.deliveryManager.deliver({
    ...ticketDelivery("expensive-second", "T-2"),
    product_id: "order-2",
  });
  const data = {
    approval_id: "A-1",
    subject: "T-2",
    amount: 412,
    by: "rosa",
    decision: "approved",
  };
  await assert.rejects(
    runtime.handleWebhook({ runId: first.run_id, type: "approval.decided", data }),
  );
  await assert.rejects(
    runtime.handleWebhook({
      runId: second.run_id,
      type: "approval.decided",
      data: { ...data, amount: 400 },
    }),
  );
  await old.app.handleWebhook({ type: "approval.decided", data });
  assert.equal(b.live.refunds.length, 1);
  assert.equal(runtime.active()!.app.getPendingApproval("A-1")!.executed, false);
  await runtime.shutdown();
});

test("HTTP and mock relay both run production and pay E1", async (t) => {
  for (const mode of ["http", "relay"]) {
    const dir = makeTempDir(),
      world = new FakeWorld();
    await world.start();
    const runtime = createProductionRuntime({ storageDir: dir, now: () => Date.UTC(2026, 11, 14), allowInsecureLocalWorld: true });
    const secret = "local-runtime-fixture";
    const server = createHttpServer({
      runtime,
      ordersDir: dir,
      host: "127.0.0.1",
      port: 0,
      mcpPath: "/mcp",
      maxSignatureAgeSeconds: 300,
      signingSecret: secret,
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const relay = new FakeRelayServer();
    const worker = new RelayWorker({
      relayUrl: await relay.start(),
      relayKey: "local",
      context: runtime,
      waitSeconds: 0,
    });
    t.after(async () => {
      await worker.close();
      await relay.close();
      server.close();
      await runtime.shutdown();
      await world.close();
      removeTempDir(dir);
    });
    let id = 0;
    async function call(tool: string, args: unknown) {
      const message_id = "m" + ++id;
      if (mode === "relay") {
        relay.enqueue({ kind: "call", message_id, tool, args });
        await worker.pollOnce();
        return relay.replied.at(-1).output;
      }
      const body = Buffer.from(
        JSON.stringify({
          jsonrpc: "2.0",
          id,
          method: "tools/call",
          params: { name: tool, arguments: args },
        }),
      );
      const timestamp = String(Math.floor(Date.now() / 1000));
      const res = await fetch(
        "http://127.0.0.1:" + (server.address() as { port: number }).port + "/mcp",
        {
          method: "POST",
          body,
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json, text/event-stream",
            "webhook-id": message_id,
            "webhook-timestamp": timestamp,
            "webhook-signature": "v1," + buildWebhookSignature(secret, message_id, timestamp, body),
          },
        },
      );
      const raw = await res.text();
      return JSON.parse(JSON.parse(raw.split("data: ").at(-1)!).result.content[0].text);
    }
    assert.equal((await call("submit_order", newProductOrder(world))).accepted, true);
    await runtime.active()!.orders.waitForIdle();
    assert.equal((await call("order_status", { order_id: "order-1" })).state, "live");
    assert.equal((await call("deliver", ticketDelivery("d", "T-1"))).served_by_version, "1.0.0");
    assert.equal(world.live.refunds[0].amount, 172);
    assert.equal((await call("deliver", ticketDelivery("e2", "T-2"))).status, "deferred");
    const event = {
      type: "approval.decided",
      data: { approval_id: "A-1", subject: "T-2", by: "rosa", decision: "approved", amount: 412 },
    };
    for (let attempt = 0; attempt < 2; attempt++) {
      if (mode === "relay") {
        relay.enqueue({
          kind: "webhook",
          message_id: "event" + attempt,
          webhook_id: "w",
          ...event,
        });
        await worker.pollOnce();
      } else {
        const body = Buffer.from(JSON.stringify(event)),
          ts = String(Math.floor(Date.now() / 1000));
        const res = await fetch(
          "http://127.0.0.1:" + (server.address() as { port: number }).port + "/webhooks",
          {
            method: "POST",
            body,
            headers: {
              "Content-Type": "application/json",
              "webhook-id": "w",
              "webhook-timestamp": ts,
              "webhook-signature":
                "v1," + buildWebhookSignature(world.webhookSecret, "w", ts, body),
            },
          },
        );
        assert.equal(res.status, 200);
      }
    }
    assert.deepEqual(
      world.live.refunds.map((r) => r.amount),
      [172, 412],
    );
  }
});

test("delivery remains pinned during a production change", async (t) => {
  const { world, app, orderManager } = await fixture(t);
  const original = world.handleTool.bind(world);
  let release!: () => void, started!: () => void;
  const pending = new Promise<void>((r) => (release = r));
  const entered = new Promise<void>((r) => (started = r));
  world.handleTool = async (role, name, args) => {
    if (name === "helpdesk_get_ticket") {
      started();
      await pending;
    }
    return original(role, name, args);
  };
  const old = app.handleDelivery(ticketDelivery("before", "T-1"));
  try {
    await Promise.race([entered, old.then(() => assert.fail("delivery ended before ticket read"))]);
    orderManager.submitOrder(changeOrder(world));
    await orderManager.waitForIdle();
    assert.equal(orderManager.getOrderStatus("order-change-1")?.state, "live");
  } finally {
    release();
  }
  assert.equal((await old).served_by_version, "1.0.0");
  assert.equal(world.live.refunds[0]?.amount, 172);
  const next = await app.handleDelivery(
    ticketDelivery("after", "T-CH1", "2026-12-15T08:00:00.000Z"),
  );
  assert.equal(next.served_by_version, "2.0.0");
  assert.equal(next.status, "deferred");
});

test("lost change confirmation blocks another change pending reconciliation", async (t) => {
  const { world, products, orderManager } = await fixture(t);
  const original = world.handleTool.bind(world);
  world.handleTool = async (role, name, args) => {
    const result = await original(role, name, args);
    if (name === "report_change_live") throw Error("lost response");
    return result;
  };
  orderManager.submitOrder(changeOrder(world));
  await orderManager.waitForIdle();
  assert.equal(world.changeReports.length, 1);
  assert.equal(products.getLiveVersion("order-1"), "2.0.0");
  assert.equal(orderManager.getOrderStatus("order-change-1")?.state, "failed");
  assert.equal(orderManager.canChange("order-1"), false);
});

test("kit part uses original price despite prior refund and invalid service variants fail", async (t) => {
  const { world, app } = await fixture(t);
  const order = world.live.orders["O-1009"];
  order.already_refunded = 20;
  order.lines[0].already_refunded = 20;
  await app.handleDelivery(ticketDelivery("kit", "T-9"));
  assert.equal(world.live.refunds[0].amount, 43.43);
  await assert.rejects(
    world.handleTool("app", "helpdesk_reply", {
      ticket_id: "T-1",
      text: "x",
      body: "y",
      idempotency_key: "bad",
    }),
  );
  await assert.rejects(
    world.handleTool("app", "payments_refund_line", {
      order_id: "O-1009",
      reason: "test",
      amount: 1,
      idempotency_key: "bad",
    }),
  );
  await assert.rejects(
    app.handleWebhook({ type: "approval.decided", data: { approval_id: "future" } }),
  );
  assert.equal(world.live.refunds.length, 1);
});

test("production payment committed before a lost response reconciles with its original key", async (t) => {
  const { world, app } = await fixture(t);
  const original = world.handleTool.bind(world);
  const keys: unknown[] = [];
  world.handleTool = async (role, name, args) => {
    const result = await original(role, name, args);
    if (name === "payments_refund_line") {
      keys.push(args.idempotency_key);
      if (keys.length === 1) throw Error("lost after commit");
    }
    return result;
  };
  await assert.rejects(app.handleDelivery(ticketDelivery("lost", "T-1")));
  await app.reconcile();
  assert.equal(keys.length, 2);
  assert.equal(keys[0], keys[1]);
  assert.deepEqual(
    world.live.refunds.map((r) => r.amount),
    [172],
  );
  assert.equal(world.live.helpdeskStatus["T-1"], "solved");
});

test("change preparation failure keeps old configuration available", async (t) => {
  const { world, app, orderManager, products } = await fixture(t);
  const original = world.handleTool.bind(world);
  world.handleTool = async (role, name, args) => {
    if (name === "practice_reset") throw Error("reset unavailable");
    return original(role, name, args);
  };
  orderManager.submitOrder(changeOrder(world));
  await orderManager.waitForIdle();
  assert.equal(orderManager.getOrderStatus("order-change-1")?.state, "failed");
  assert.equal(products.getLiveVersion("order-1"), "1.0.0");
  assert.equal(world.changeReports.length, 0);
  assert.equal(
    (await app.handleDelivery(ticketDelivery("after", "T-1"))).served_by_version,
    "1.0.0",
  );
});

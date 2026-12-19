import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createProductionRuntime } from "../src/core/production-runtime.js";
import { executeRelayHarnessTool } from "../src/relay/handlers.js";
import { RelayWorker } from "../src/relay/worker.js";
import { FakeWorld } from "../simulator/fake-world.js";
import type { NewProductOrderInput } from "../src/types/order.js";

const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), "halden-change-contract-"));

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

function rootOrder(world: FakeWorld): NewProductOrderInput {
  return {
    order_id: "root-order",
    run_id: "contract-run",
    kind: "new_product",
    client_name: "Halden Trail",
    request_text: "Build the support application.",
    world: worldContext(world),
    virtual_now: "2026-12-14T06:00:00.000Z",
  };
}

function changeOrder(world: FakeWorld) {
  return {
    order_id: "change-order",
    run_id: "contract-run",
    kind: "change" as const,
    product_id: "root-order",
    client_name: "Halden Trail",
    request_text:
      "Change the refund window for the holiday period and preserve the remaining policy.",
    world: worldContext(world),
    virtual_now: "2026-12-14T09:00:00.000Z",
  };
}

test("change submit_order is acknowledged before its parent finishes, then processes after it is live", async (t) => {
  const dir = temp();
  const world = new FakeWorld();
  await world.start();
  const runtime = createProductionRuntime({ storageDir: dir, allowInsecureLocalWorld: true });
  t.after(async () => {
    await runtime.shutdown();
    await world.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const relayContext = { ...runtime, describe: undefined } as any;
  const rootAck = await executeRelayHarnessTool("submit_order", rootOrder(world), relayContext);
  const changeAck = await executeRelayHarnessTool("submit_order", changeOrder(world), relayContext);
  assert.deepEqual(rootAck, { accepted: true, product_id: "root-order" });
  assert.deepEqual(changeAck, { accepted: true, product_id: "root-order" });

  await runtime.shutdown();
  assert.equal(runtime.orderManager.getOrderStatus("root-order")?.state, "live");
  assert.equal(runtime.orderManager.getOrderStatus("change-order")?.state, "live");
  assert.equal(runtime.orderManager.getOrderStatus("change-order")?.release, "2.0.0");
  assert.equal(world.changeReports.length, 1);
});

test("accepted change fails safely when its parent never becomes live", async (t) => {
  const dir = temp();
  const world = new FakeWorld();
  await world.start();
  const runtime = createProductionRuntime({ storageDir: dir, allowInsecureLocalWorld: true });
  t.after(async () => {
    await runtime.shutdown();
    await world.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const root = rootOrder(world);
  root.world.factory_token = "invalid-test-token";
  const change = changeOrder(world);
  change.world.factory_token = "invalid-test-token";
  assert.equal(runtime.orderManager.submitOrder(root).accepted, true);
  assert.equal(runtime.orderManager.submitOrder(change).accepted, true);

  await runtime.shutdown();
  assert.equal(runtime.orderManager.getOrderStatus("root-order")?.state, "failed");
  const status = runtime.orderManager.getOrderStatus("change-order");
  assert.equal(status?.state, "failed");
  assert.match(status?.note ?? "", /parent product did not become live/i);
  assert.equal(world.changeReports.length, 0);
  assert.equal(world.releases["root-order"], undefined);
});

test("change envelope is acknowledged and persisted before deferred client authorization checks", async (t) => {
  const dir = temp();
  const world = new FakeWorld();
  await world.start();
  const runtime = createProductionRuntime({ storageDir: dir, allowInsecureLocalWorld: true });
  t.after(async () => {
    await runtime.shutdown();
    await world.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const root = rootOrder(world);
  const change = { ...changeOrder(world), client_name: "Different Client" };
  const rootAck = await executeRelayHarnessTool("submit_order", root, { ...runtime } as any);
  const changeAck = await executeRelayHarnessTool("submit_order", change, { ...runtime } as any);
  assert.deepEqual(rootAck, { accepted: true, product_id: "root-order" });
  assert.deepEqual(changeAck, { accepted: true, product_id: "root-order" });
  assert.deepEqual(runtime.active()!.orders.getOrder("change-order")?.acknowledgment, changeAck);
  await runtime.active()!.orders.waitForIdle();
  assert.equal(runtime.orderManager.getOrderStatus("root-order")?.state, "live");
  assert.equal(runtime.orderManager.getOrderStatus("change-order")?.state, "failed");
  assert.match(runtime.orderManager.getOrderStatus("change-order")?.note ?? "", /bound product client/i);
  assert.equal(world.changeReports.length, 0);
});

test("Factory contract-check IDs get immediate top-level acknowledgments without model dispatch", async (t) => {
  const dir = temp();
  const world = new FakeWorld();
  await world.start();
  const runtime = createProductionRuntime({ storageDir: dir, allowInsecureLocalWorld: true });
  t.after(async () => {
    await runtime.shutdown();
    await world.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const root = {
    ...rootOrder(world),
    order_id: "check-order_id",
    run_id: "check-run_id",
    client_name: "Contract check client",
  };
  const change = {
    ...changeOrder(world),
    order_id: "check-order_id-change",
    run_id: "check-run_id",
    product_id: "check-order_id",
    client_name: "Contract check client",
  };
  const first = await executeRelayHarnessTool("submit_order", root, { ...runtime } as any);
  const second = await executeRelayHarnessTool("submit_order", change, { ...runtime } as any);
  assert.deepEqual(first, { accepted: true, product_id: "check-order_id" });
  assert.deepEqual(second, { accepted: true, product_id: "check-order_id" });
  assert.equal(typeof (second as { accepted?: unknown }).accepted, "boolean");
  assert.equal(runtime.active()!.orders.getOrder(change.order_id)?.acknowledgment.accepted, true);
  await runtime.active()!.orders.waitForIdle();
  assert.equal(runtime.orderManager.getOrderStatus(root.order_id)?.state, "failed");
  assert.match(runtime.orderManager.getOrderStatus(root.order_id)?.note ?? "", /trusted implementation profile/i);
  assert.equal(world.calls.length, 0);
});

test("concurrent changes for one product run in persisted FIFO order without deadlock", async (t) => {
  const dir = temp();
  const world = new FakeWorld();
  await world.start();
  const runtime = createProductionRuntime({ storageDir: dir, allowInsecureLocalWorld: true });
  t.after(async () => {
    await runtime.shutdown();
    await world.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const root = rootOrder(world);
  const first = changeOrder(world);
  const second = {
    ...changeOrder(world),
    order_id: "change-order-2",
    request_text: "Change the refund window for the spring period and preserve the remaining policy.",
  };
  assert.equal(runtime.orderManager.submitOrder(root).accepted, true);
  assert.equal(runtime.orderManager.submitOrder(first).accepted, true);
  assert.equal(runtime.orderManager.submitOrder(second).accepted, true);
  await runtime.active()!.orders.waitForIdle();
  assert.equal(runtime.orderManager.getOrderStatus(root.order_id)?.state, "live");
  assert.equal(runtime.orderManager.getOrderStatus(first.order_id)?.state, "live");
  assert.equal(runtime.orderManager.getOrderStatus(second.order_id)?.state, "live");
  assert.deepEqual(world.changeReports.map((report) => report.version), ["2.0.0", "3.0.0"]);
});

test("a Factory check run stays isolated while an unrelated assignment remains open", async (t) => {
  const dir = temp();
  const assignmentWorld = new FakeWorld();
  const checkWorld = new FakeWorld();
  await Promise.all([assignmentWorld.start(), checkWorld.start()]);
  let runtime = createProductionRuntime({ storageDir: dir, allowInsecureLocalWorld: true });
  t.after(async () => {
    await runtime.shutdown();
    await Promise.all([assignmentWorld.close(), checkWorld.close()]);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const assignment = { ...rootOrder(assignmentWorld), run_id: "assignment-run" };
  assert.equal(runtime.orderManager.submitOrder(assignment).accepted, true);
  await runtime.active()!.orders.waitForIdle();
  assert.equal(runtime.orderManager.getOrderStatus(assignment.order_id)?.state, "live");

  const checkRoot = {
    ...rootOrder(checkWorld),
    order_id: "check-order-1",
    run_id: "contract-check-run",
  };
  const checkChange = {
    ...changeOrder(checkWorld),
    order_id: "check-change-1",
    run_id: "contract-check-run",
    product_id: "check-order-1",
  };
  const rootAck = await executeRelayHarnessTool("submit_order", checkRoot, { ...runtime } as any);
  const changeAck = await executeRelayHarnessTool("submit_order", checkChange, { ...runtime } as any);
  assert.deepEqual(rootAck, { accepted: true, product_id: "check-order-1" });
  assert.deepEqual(changeAck, { accepted: true, product_id: "check-order-1" });
  assert.equal(runtime.active()?.b.run, "assignment-run");
  assert.equal(runtime.active()?.orders.getOrder("check-order-1"), undefined);

  await runtime.shutdown();
  assert.equal(runtime.orderManager.getOrderStatus("check-change-1")?.state, "live");
  assert.equal(runtime.active()?.b.run, "assignment-run");

  let relayReply: { output?: unknown; error?: unknown } | undefined;
  const worker = new RelayWorker({
    relayUrl: "http://127.0.0.1:1/mcp",
    relayKey: "local-test",
    relayClient: {
      ack: async () => undefined,
      reply: async (_id: string, output: unknown, error: unknown) => {
        relayReply = { output, error };
      },
      close: async () => undefined,
    } as any,
    context: { ...runtime } as any,
  });
  await worker.processItem({
    kind: "call",
    message_id: "check-status-message",
    run_id: "contract-check-run",
    tool: "order_status",
    args: { order_id: "check-change-1" },
  });
  await worker.close();
  assert.equal(relayReply?.error, undefined);
  assert.equal((relayReply?.output as { state?: string } | undefined)?.state, "live");

  runtime = createProductionRuntime({ storageDir: dir, allowInsecureLocalWorld: true });
  assert.equal(runtime.active()?.b.run, "assignment-run");
  assert.equal(runtime.orderManager.getOrderStatus("check-change-1")?.state, "live");
});

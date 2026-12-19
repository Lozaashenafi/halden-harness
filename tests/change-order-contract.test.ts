import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createProductionRuntime } from "../src/core/production-runtime.js";
import { executeRelayHarnessTool } from "../src/relay/handlers.js";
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
  const runtime = createProductionRuntime({ storageDir: dir });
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
  const runtime = createProductionRuntime({ storageDir: dir });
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

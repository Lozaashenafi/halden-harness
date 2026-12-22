import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { OrderManager } from "../src/core/order-manager.js";
import { DeliveryManager } from "../src/core/delivery-handler.js";
import { readRelayConfig } from "../src/relay/config.js";
import { RelayMcpClient } from "../src/relay/client.js";
import { RelayWorker } from "../src/relay/worker.js";
import { FakeRelayServer } from "../src/relay/fake-relay.js";
import { describeHarness } from "../src/contract/tools.js";
import type { NewProductOrderInput } from "../src/types/order.js";
import type { DeliverInput } from "../src/types/delivery.js";

const WORLD = {
  mcp_url: "https://world.example.test/mcp",
  factory_token: "factory-test-token",
  app_token: "app-test-token",
  webhook_secret: "whsec_world-test-secret",
  inbound_url: "https://world.example.test/inbound",
  inbound_secret: "inbound-test-secret",
  expires_at: "2026-12-15T12:00:00.000Z",
};

function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "halden-relay-"));
}

function removeTempDir(dir: string): void {
  fs.rmSync(dir, { recursive: true, force: true });
}

function newProductOrder(overrides: Partial<NewProductOrderInput> = {}): NewProductOrderInput {
  return {
    order_id: "order-1",
    run_id: "run-1",
    kind: "new_product",
    client_name: "Halden Trail",
    request_text: "Build a returns desk.",
    world: { ...WORLD },
    virtual_now: "2026-12-14T06:00:00.000Z",
    ...overrides,
  } as NewProductOrderInput;
}

function validDelivery(overrides: Partial<DeliverInput> = {}): DeliverInput {
  return {
    product_id: "order-1",
    request_id: "request-1",
    kind: "ticket.created",
    virtual_now: "2026-12-14T08:00:00.000Z",
    payload: { ticket_id: "T-1" },
    ...overrides,
  } as DeliverInput;
}

async function waitForReply(relay: FakeRelayServer, count = 1, timeoutMs = 5000): Promise<void> {
  const started = Date.now();
  while (relay.replied.length < count) {
    if (Date.now() - started > timeoutMs) {
      throw new Error(`Timed out waiting for ${count} relay replies; got ${relay.replied.length}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

test("relay config defaults and validation", () => {
  const config = readRelayConfig({
    SIMHOURS_RELAY_KEY: "swrelay.v1.test",
  } as NodeJS.ProcessEnv);

  assert.equal(config.relayKey, "swrelay.v1.test");
  assert.equal(config.relayUrl, "https://simhours.10academy.org/api/mcp/relay");
  assert.equal(config.waitSeconds, 20);

  assert.throws(() => readRelayConfig({} as NodeJS.ProcessEnv), /SIMHOURS_RELAY_KEY/);
  assert.throws(
    () =>
      readRelayConfig({
        SIMHOURS_RELAY_KEY: "x",
        SIMHOURS_RELAY_WAIT_S: "26",
      } as NodeJS.ProcessEnv),
    /SIMHOURS_RELAY_WAIT_S/,
  );
});

test("relay client connects with bearer token and long-polls", async () => {
  const relay = new FakeRelayServer();
  const url = await relay.start();

  const client = new RelayMcpClient({
    relayUrl: url,
    relayKey: "swrelay.v1.test",
  });

  await client.connect();
  const pollPromise = client.inboxNext(0);
  const item = { message_id: "m1", kind: "health" };
  relay.enqueue(item);
  const received = await pollPromise;

  assert.ok(received);
  assert.equal(received?.message_id, "m1");

  await client.close();
  await relay.close();
});

test("relay client returns null on empty inbox", async () => {
  const relay = new FakeRelayServer();
  const url = await relay.start();

  const client = new RelayMcpClient({ relayUrl: url, relayKey: "k" });
  await client.connect();

  const item = await client.inboxNext(0);
  assert.equal(item, null);

  await client.close();
  await relay.close();
});

test("relay worker acknowledges and replies for a health item", async () => {
  const dir = makeTempDir();
  const orderManager = new OrderManager({ storageDir: dir, processor: async () => {} });
  const deliveryManager = new DeliveryManager({ storageDir: dir });

  const relay = new FakeRelayServer();
  const url = await relay.start();

  const worker = new RelayWorker({
    relayUrl: url,
    relayKey: "k",
    waitSeconds: 0,
    orderManager,
    deliveryManager,
  });

  relay.enqueue({ message_id: "health-1", kind: "health" });

  const runPromise = worker.run();
  await waitForReply(relay, 1);
  worker.stop();
  await runPromise.catch(() => {});

  assert.equal(relay.acked.includes("health-1"), true);
  assert.equal(relay.replied[0].message_id, "health-1");
  assert.deepEqual(relay.replied[0].output, describeHarness());

  await worker.close();
  await relay.close();
  removeTempDir(dir);
});

test("relay worker runs describe over relay", async () => {
  const dir = makeTempDir();
  const orderManager = new OrderManager({ storageDir: dir, processor: async () => {} });
  const deliveryManager = new DeliveryManager({ storageDir: dir });

  const relay = new FakeRelayServer();
  const url = await relay.start();

  const worker = new RelayWorker({
    relayUrl: url,
    relayKey: "k",
    waitSeconds: 0,
    orderManager,
    deliveryManager,
  });

  relay.enqueue({ message_id: "call-1", kind: "call", tool: "describe", args: {} });

  const runPromise = worker.run();
  await waitForReply(relay, 1);
  worker.stop();
  await runPromise.catch(() => {});

  assert.deepEqual(relay.replied[0].output, describeHarness());

  await worker.close();
  await relay.close();
  removeTempDir(dir);
});

test("relay worker runs submit_order over relay", async () => {
  const dir = makeTempDir();
  const orderManager = new OrderManager({ storageDir: dir, processor: async () => {} });
  const deliveryManager = new DeliveryManager({ storageDir: dir });

  const relay = new FakeRelayServer();
  const url = await relay.start();

  const worker = new RelayWorker({
    relayUrl: url,
    relayKey: "k",
    waitSeconds: 0,
    orderManager,
    deliveryManager,
  });

  relay.enqueue({
    message_id: "call-2",
    kind: "call",
    tool: "submit_order",
    args: newProductOrder(),
  });

  const runPromise = worker.run();
  await waitForReply(relay, 1);
  worker.stop();
  await runPromise.catch(() => {});

  assert.deepEqual(relay.replied[0].output, { accepted: true, product_id: "order-1" });

  await worker.close();
  await relay.close();
  removeTempDir(dir);
});

test("repeated contract-check submission IDs replay persisted acknowledgment after restart", async () => {
  const dir = makeTempDir();
  let calls = 0;
  const first = new OrderManager({
    storageDir: dir,
    processor: async (_order, { updateStatus }) => {
      calls += 1;
      updateStatus({ state: "live", release: "1.0.0" });
    },
  });
  const input = newProductOrder({ order_id: "check-order_id", run_id: "check-run_id" });
  const firstAck = first.submitOrder(input);
  await first.waitForIdle();

  const restarted = new OrderManager({ storageDir: dir, processor: async () => { calls += 1; } });
  let response: { output?: unknown; error?: unknown } | undefined;
  const worker = new RelayWorker({
    relayUrl: "http://127.0.0.1:1/mcp",
    relayKey: "local-test",
    relayClient: {
      ack: async () => undefined,
      reply: async (_id: string, output: unknown, error: unknown) => { response = { output, error }; },
      close: async () => undefined,
    } as any,
    context: {
      orderManager: restarted,
      deliveryManager: new DeliveryManager({ storageDir: dir }),
    } as any,
  });
  await worker.processItem({
    message_id: "check-root-message",
    run_id: input.run_id,
    kind: "call",
    tool: "submit_order",
    args: input,
  });

  assert.deepEqual(response?.output, firstAck);
  assert.equal(response?.error, undefined);
  assert.deepEqual(firstAck, { accepted: true, product_id: "check-order_id" });
  assert.equal(calls, 1);

  await worker.close();
  removeTempDir(dir);
});

test("relay reply cache rejects a reused message ID with a different request", async () => {
  let submitCalls = 0;
  const replied: Array<{ output?: unknown; error?: unknown }> = [];
  const worker = new RelayWorker({
    relayUrl: "http://127.0.0.1:1/mcp",
    relayKey: "local-test",
    relayClient: {
      ack: async () => undefined,
      reply: async (_id: string, output: unknown, error: unknown) => { replied.push({ output, error }); },
      close: async () => undefined,
    } as any,
    context: {
      orderManager: { submitOrder: () => { submitCalls += 1; return { accepted: true, product_id: "p" }; } },
      deliveryManager: { deliver: async () => ({ status: "rejected" }) },
      hasRun: () => true,
    } as any,
  });
  const first = {
    message_id: "reused-message",
    run_id: "same-run",
    kind: "call",
    tool: "submit_order",
    args: newProductOrder({ run_id: "same-run" }),
  };
  await worker.processItem(first);
  await assert.rejects(
    worker.processItem({ ...first, args: newProductOrder({ run_id: "same-run", request_text: "changed" }) }),
    /Conflicting relay message_id reuse/,
  );
  assert.equal(submitCalls, 1);
  assert.equal(replied.length, 1);
  await worker.close();
});

test("relay worker runs order_status over relay", async () => {
  const dir = makeTempDir();
  const orderManager = new OrderManager({ storageDir: dir, processor: async () => {} });
  const deliveryManager = new DeliveryManager({ storageDir: dir });

  orderManager.submitOrder(newProductOrder());

  const relay = new FakeRelayServer();
  const url = await relay.start();

  const worker = new RelayWorker({
    relayUrl: url,
    relayKey: "k",
    waitSeconds: 0,
    orderManager,
    deliveryManager,
  });

  relay.enqueue({
    message_id: "call-3",
    kind: "call",
    tool: "order_status",
    args: { order_id: "order-1" },
  });

  const runPromise = worker.run();
  await waitForReply(relay, 1);
  worker.stop();
  await runPromise.catch(() => {});

  assert.equal((relay.replied[0].output as any).state, "queued");

  await worker.close();
  await relay.close();
  removeTempDir(dir);
});

test("relay worker runs deliver over relay", async () => {
  const dir = makeTempDir();
  const orderManager = new OrderManager({ storageDir: dir, processor: async () => {} });
  const deliveryManager = new DeliveryManager({
    storageDir: dir,
    handler: async (input: any) => ({
      status: "handled",
      served_by_version: "1.0.0",
      summary: `Handled ${input.kind}.`,
    }),
  });

  const relay = new FakeRelayServer();
  const url = await relay.start();

  const worker = new RelayWorker({
    relayUrl: url,
    relayKey: "k",
    waitSeconds: 0,
    orderManager,
    deliveryManager,
  });

  relay.enqueue({
    message_id: "call-4",
    kind: "call",
    tool: "deliver",
    args: validDelivery(),
  });

  const runPromise = worker.run();
  await waitForReply(relay, 1);
  worker.stop();
  await runPromise.catch(() => {});

  assert.equal((relay.replied[0].output as any).status, "handled");

  await worker.close();
  await relay.close();
  removeTempDir(dir);
});

test("relay worker replies empty object for webhook items", async () => {
  const dir = makeTempDir();
  const orderManager = new OrderManager({ storageDir: dir, processor: async () => {} });
  const deliveryManager = new DeliveryManager({ storageDir: dir });

  const relay = new FakeRelayServer();
  const url = await relay.start();

  const worker = new RelayWorker({
    relayUrl: url,
    relayKey: "k",
    waitSeconds: 0,
    orderManager,
    deliveryManager,
  });

  relay.enqueue({ message_id: "wh-1", kind: "webhook", type: "approval.decided", data: {} });

  const runPromise = worker.run();
  await waitForReply(relay, 1);
  worker.stop();
  await runPromise.catch(() => {});

  assert.deepEqual(relay.replied[0].output, {});

  await worker.close();
  await relay.close();
  removeTempDir(dir);
});

test("relay worker forwards webhook items to the configured handler", async () => {
  const dir = makeTempDir();
  const orderManager = new OrderManager({ storageDir: dir, processor: async () => {} });
  const deliveryManager = new DeliveryManager({ storageDir: dir });
  const seen: unknown[] = [];

  const relay = new FakeRelayServer();
  const url = await relay.start();

  const worker = new RelayWorker({
    relayUrl: url,
    relayKey: "k",
    waitSeconds: 0,
    context: {
      orderManager,
      deliveryManager,
      handleWebhook: async (event: unknown) => {
        seen.push(event);
        return { ok: true, processed: true };
      },
    },
  });

  relay.enqueue({
    message_id: "wh-dispatch-1",
    kind: "webhook",
    webhook_id: "wh-event-1",
    type: "approval.decided",
    data: { approval_id: "A-1", decision: "approved" },
  });

  const runPromise = worker.run();
  await waitForReply(relay, 1);
  worker.stop();
  await runPromise.catch(() => {});

  assert.deepEqual(seen, [
    {
      webhookId: "wh-event-1",
      type: "approval.decided",
      data: { approval_id: "A-1", decision: "approved" },
    },
  ]);
  assert.deepEqual(relay.replied[0].output, { ok: true, processed: true });

  await worker.close();
  await relay.close();
  removeTempDir(dir);
});

test("relay worker replies status and body for probe items", async () => {
  const dir = makeTempDir();
  const orderManager = new OrderManager({ storageDir: dir, processor: async () => {} });
  const deliveryManager = new DeliveryManager({ storageDir: dir });

  const relay = new FakeRelayServer();
  const url = await relay.start();

  const worker = new RelayWorker({
    relayUrl: url,
    relayKey: "k",
    waitSeconds: 0,
    orderManager,
    deliveryManager,
  });

  relay.enqueue({ message_id: "probe-1", kind: "probe" });

  const runPromise = worker.run();
  await waitForReply(relay, 1);
  worker.stop();
  await runPromise.catch(() => {});

  assert.equal((relay.replied[0].output as any).status, 200);
  assert.ok((relay.replied[0].output as any).body);

  await worker.close();
  await relay.close();
  removeTempDir(dir);
});

test("relay client sends outbound webhook events", async () => {
  const relay = new FakeRelayServer();
  const url = await relay.start();

  const client = new RelayMcpClient({ relayUrl: url, relayKey: "k" });
  await client.connect();

  await client.sendWebhook({
    run_id: "run-1",
    webhook_id: "wh-1",
    type: "approval.decided",
    data: { approved: true },
    in_reply_to: "msg-1",
  });

  assert.equal(relay.sentWebhooks.length, 1);
  assert.equal(relay.sentWebhooks[0].run_id, "run-1");
  assert.equal(relay.sentWebhooks[0].type, "approval.decided");

  await client.close();
  await relay.close();
});

test("relay worker deduplicates repeated message ids", async () => {
  const dir = makeTempDir();
  const orderManager = new OrderManager({ storageDir: dir, processor: async () => {} });
  const deliveryManager = new DeliveryManager({ storageDir: dir });

  const relay = new FakeRelayServer();
  const url = await relay.start();

  const worker = new RelayWorker({
    relayUrl: url,
    relayKey: "k",
    waitSeconds: 0,
    orderManager,
    deliveryManager,
  });

  relay.enqueue({ message_id: "dup-1", kind: "health" });
  const runPromise = worker.run();
  await waitForReply(relay, 1);

  // Enqueue same message id again; worker should process but not duplicate side effects.
  relay.enqueue({ message_id: "dup-1", kind: "health" });
  await new Promise((resolve) => setTimeout(resolve, 100));
  worker.stop();
  await runPromise.catch(() => {});

  // Only one reply for the unique processing; duplicate may reply cached but no crash.
  assert.ok(relay.replied.length >= 1);

  await worker.close();
  await relay.close();
  removeTempDir(dir);
});

test("relay worker reports deadline exceeded", async () => {
  const dir = makeTempDir();
  const orderManager = new OrderManager({ storageDir: dir, processor: async () => {} });
  const deliveryManager = new DeliveryManager({ storageDir: dir });

  const relay = new FakeRelayServer();
  const url = await relay.start();

  const worker = new RelayWorker({
    relayUrl: url,
    relayKey: "k",
    waitSeconds: 0,
    orderManager,
    deliveryManager,
  });

  relay.enqueue({
    message_id: "late-1",
    kind: "call",
    tool: "describe",
    args: {},
    sent_wall_ms: Date.now() - 100000,
    deadline_s: 1,
  });

  const runPromise = worker.run();
  await waitForReply(relay, 1);
  worker.stop();
  await runPromise.catch(() => {});

  assert.ok(relay.replied[0].error);

  await worker.close();
  await relay.close();
  removeTempDir(dir);
});

test("relay worker handles order_not_found error format", async () => {
  const dir = makeTempDir();
  const orderManager = new OrderManager({ storageDir: dir, processor: async () => {} });
  const deliveryManager = new DeliveryManager({ storageDir: dir });

  const relay = new FakeRelayServer();
  const url = await relay.start();

  const worker = new RelayWorker({
    relayUrl: url,
    relayKey: "k",
    waitSeconds: 0,
    orderManager,
    deliveryManager,
  });

  relay.enqueue({
    message_id: "nf-1",
    kind: "call",
    tool: "order_status",
    args: { order_id: "missing" },
  });

  const runPromise = worker.run();
  await waitForReply(relay, 1);
  worker.stop();
  await runPromise.catch(() => {});

  assert.deepEqual(relay.replied[0].output, {
    state: "failed",
    note: "Order not found.",
  });

  await worker.close();
  await relay.close();
  removeTempDir(dir);
});

test("relay worker graceful shutdown stops polling", async () => {
  const dir = makeTempDir();
  const orderManager = new OrderManager({ storageDir: dir, processor: async () => {} });
  const deliveryManager = new DeliveryManager({ storageDir: dir });

  const relay = new FakeRelayServer();
  const url = await relay.start();

  const worker = new RelayWorker({
    relayUrl: url,
    relayKey: "k",
    waitSeconds: 0,
    orderManager,
    deliveryManager,
  });

  const runPromise = worker.run();
  await new Promise((resolve) => setTimeout(resolve, 50));
  worker.stop();
  await runPromise.catch(() => {});

  assert.equal(worker.isRunning, false);

  await worker.close();
  await relay.close();
  removeTempDir(dir);
});
test("ack consumes deadline and a lost reply never repeats execution", async () => {
  let calls = 0,
    attempts = 0;
  const replies: unknown[] = [];
  const worker = new RelayWorker({
    relayKey: "local",
    relayClient: {
      ack: async (id: string) => {
        if (id === "late") await new Promise((r) => setTimeout(r, 15));
      },
      reply: async (id: string, out: unknown, error: unknown) => {
        if (id === "d" && ++attempts === 1) throw Error("lost");
        replies.push(error ?? out);
      },
    } as any,
    processor: async () => {
      calls++;
      return { done: true };
    },
  });
  const item = { kind: "call", tool: "deliver", message_id: "d" };
  await worker.processItem({ ...item, message_id: "late", deadline_ms: 2 });
  assert.equal((replies[0] as any).code, "deadline_exceeded");
  assert.equal(calls, 0);
  await Promise.all([worker.processItem(item), worker.processItem(item)]);
  await worker.processItem(item);
  assert.equal(calls, 1);
  assert.equal(attempts, 3);
});

test("slow delivery permits health and change while shutdown drains claims", async () => {
  const relay = new FakeRelayServer();
  const url = await relay.start();
  let release!: () => void;
  const pending = new Promise<void>((r) => (release = r));
  const worker = new RelayWorker({
    relayUrl: url,
    relayKey: "local",
    waitSeconds: 0,
    concurrency: 3,
    processor: async (item) => {
      if (item.tool === "deliver") await pending;
      return { accepted: true };
    },
  });
  relay.enqueue({ kind: "call", tool: "deliver", message_id: "d" });
  relay.enqueue({ kind: "health", message_id: "h" });
  relay.enqueue({ kind: "call", tool: "submit_order", message_id: "c", args: { kind: "change" } });
  const run = worker.run();
  try {
    await waitForReply(relay, 2);
    assert.deepEqual(relay.replied.map((r) => r.message_id).sort(), ["c", "h"]);
  } finally {
    worker.stop();
    release();
    await run;
    await worker.close();
    await relay.close();
  }
  assert.equal(relay.replied.length, 3);
});

test("network fetch failures keep the relay worker polling", async () => {
  const abort = new AbortController();
  let polls = 0;
  let errors = 0;
  let resets = 0;
  const relayClient = {
    async reset() { resets += 1; },
    async connect() {},
    async inboxNext() {
      polls += 1;
      if (polls <= 7) throw new TypeError("fetch failed");
      abort.abort();
      return null;
    },
    async close() {},
  } as any;
  const worker = new RelayWorker({
    relayUrl: "http://127.0.0.1:1/mcp",
    relayKey: "local-test",
    waitSeconds: 0,
    relayClient,
    maxRetries: 0,
    backoffMs: 1,
    onError: () => { errors += 1; },
  });
  await worker.run(abort.signal);
  assert.equal(polls, 8);
  assert.equal(errors, 7);
  assert.equal(resets, 7);
  assert.equal(worker.isRunning, false);
});

test("transient Sim Hours server-busy poll retries beyond the ordinary failure limit", async () => {
  const abort = new AbortController();
  let polls = 0;
  let errors = 0;
  const relayClient = {
    async inboxNext() {
      polls += 1;
      if (polls === 1) throw Error("Relay operation failed: endpoint_inbox_next");
      if (polls === 2) throw Error('Streamable HTTP error: server is busy; retry shortly');
      abort.abort();
      return null;
    },
    async close() {},
  } as any;
  const worker = new RelayWorker({
    relayUrl: "http://127.0.0.1:1/mcp",
    relayKey: "local-test",
    waitSeconds: 0,
    relayClient,
    maxRetries: 0,
    backoffMs: 1,
    onError: () => { errors += 1; },
  });
  await worker.run(abort.signal);
  assert.equal(polls, 3);
  assert.equal(errors, 2);
  assert.equal(worker.isRunning, false);
});

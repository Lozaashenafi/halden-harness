import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { buildWebhookSignature } from "../src/auth.js";
import { OrderManager } from "../src/core/order-manager.js";
import { createHttpServer } from "../src/server.js";
import type { OrderInput, OrderProcessor } from "../src/types/order.js";

// Test-only secret. This is not a real credential.
const TEST_SECRET = `whsec_${Buffer.from(
  "test-only-registration-secret",
  "utf8",
).toString("base64")}`;
let webhookCounter = 0;

function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "halden-orders-"));
}

function removeTempDir(dir: string): void {
  fs.rmSync(dir, { recursive: true, force: true });
}

function validOrder(overrides: Partial<OrderInput> = {}): OrderInput {
  return {
    order_id: "order-1",
    request_id: "request-1",
    customer_name: "Test Customer",
    delivery_address: "1 Trail Road",
    items: [{ name: "Trail bar", quantity: 2 }],
    ...overrides,
  };
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

async function tick(): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve));
}

function signedHeaders(body: string): Record<string, string> {
  const timestamp = String(Math.floor(Date.now() / 1000));
  const webhookId = `wh-test-${++webhookCounter}`;

  return {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    "webhook-id": webhookId,
    "webhook-timestamp": timestamp,
    "webhook-signature": `v1,${buildWebhookSignature(
      TEST_SECRET,
      webhookId,
      timestamp,
      Buffer.from(body, "utf8"),
    )}`,
  };
}

function createSigningFetch(): typeof fetch {
  return async (input, init) => {
    const request = new Request(input, init);
    const bodyText = await request.text();
    const headers = new Headers(request.headers);
    const signed = signedHeaders(bodyText);

    for (const [name, value] of Object.entries(signed)) {
      headers.set(name, value);
    }

    const fetchInit: RequestInit = {
      method: request.method,
      headers,
    };

    if (request.method !== "GET" && request.method !== "HEAD") {
      fetchInit.body = bodyText;
    }

    return fetch(request.url, fetchInit);
  };
}

async function startTestServer(orderManager: OrderManager): Promise<{
  close: () => Promise<void>;
  baseUrl: string;
}> {
  const server = createHttpServer({
    host: "127.0.0.1",
    port: 0,
    mcpPath: "/mcp",
    signingSecret: TEST_SECRET,
    maxSignatureAgeSeconds: 300,
    orderManager,
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });

  const { port } = server.address() as AddressInfo;

  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  };
}

async function connectClient(baseUrl: string): Promise<Client> {
  const client = new Client({ name: "test-client", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(
    new URL(`${baseUrl}/mcp`),
    { fetch: createSigningFetch() },
  );
  await client.connect(transport);
  return client;
}

async function expectToolError(
  client: Client,
  args: Record<string, unknown>,
): Promise<void> {
  let failed = false;

  try {
    const result = await client.callTool({
      name: "submit_order",
      arguments: args,
    });

    if (result.isError === true) {
      failed = true;
    }
  } catch {
    failed = true;
  }

  assert.equal(failed, true, "submit_order must reject invalid input");
}

test("valid order submission through MCP returns an acknowledgment", async () => {
  const dir = makeTempDir();
  const manager = new OrderManager({
    storageDir: dir,
    processor: async () => {},
  });
  const app = await startTestServer(manager);
  const client = await connectClient(app.baseUrl);

  try {
    const result = await client.callTool({
      name: "submit_order",
      arguments: validOrder(),
    });
    const first = result.content[0];

    assert.equal(result.isError ?? false, false);
    assert.equal(first?.type, "text");
    if (first?.type !== "text") {
      assert.fail("submit_order must return text content");
    }

    assert.deepEqual(JSON.parse(first.text), {
      order_id: "order-1",
      request_id: "request-1",
      status: "accepted",
    });

    await manager.waitForIdle();
    const stored = manager.getOrder("order-1");
    assert.ok(stored);
    assert.equal(stored.status, "completed");
    assert.equal(stored.order.customer_name, "Test Customer");
  } finally {
    await client.close();
    await app.close();
    removeTempDir(dir);
  }
});

test("missing required fields are rejected", async () => {
  const dir = makeTempDir();
  const manager = new OrderManager({
    storageDir: dir,
    processor: async () => {},
  });
  const app = await startTestServer(manager);
  const client = await connectClient(app.baseUrl);

  try {
    const order = validOrder();
    const missingOrderId: Record<string, unknown> = { ...order };
    delete missingOrderId.order_id;

    await expectToolError(client, missingOrderId);
    await expectToolError(client, { ...order, order_id: "" });
    await expectToolError(client, { ...order, request_id: undefined });
    await expectToolError(client, { ...order, items: undefined });
    await expectToolError(client, { ...order, delivery_address: "   " });

    assert.equal(manager.getOrder("order-1"), undefined);
  } finally {
    await client.close();
    await app.close();
    removeTempDir(dir);
  }
});

test("invalid order data is rejected", async () => {
  const dir = makeTempDir();
  const manager = new OrderManager({
    storageDir: dir,
    processor: async () => {},
  });
  const app = await startTestServer(manager);
  const client = await connectClient(app.baseUrl);

  try {
    const order = validOrder();

    await expectToolError(client, { ...order, items: [] });
    await expectToolError(client, {
      ...order,
      items: [{ name: "Trail bar", quantity: 0 }],
    });
    await expectToolError(client, {
      ...order,
      items: [{ name: "Trail bar", quantity: 1.5 }],
    });
    await expectToolError(client, {
      ...order,
      items: [{ name: "", quantity: 1 }],
    });
    await expectToolError(client, { ...order, order_id: 123 });
    await expectToolError(client, { ...order, unknown_field: true });

    assert.equal(manager.getOrder("order-1"), undefined);
  } finally {
    await client.close();
    await app.close();
    removeTempDir(dir);
  }
});

test("duplicate order ID returns the original result without new work", async () => {
  const dir = makeTempDir();
  let calls = 0;
  const processor: OrderProcessor = async () => {
    calls += 1;
  };
  const manager = new OrderManager({ storageDir: dir, processor });

  try {
    const first = manager.submitOrder(validOrder());
    const second = manager.submitOrder(
      validOrder({ request_id: "request-other", customer_name: "Other" }),
    );

    assert.deepEqual(second, first);
    await manager.waitForIdle();
    assert.equal(calls, 1);
    assert.equal(manager.getOrder("order-1")?.order.request_id, "request-1");
    assert.equal(manager.getOrderByRequestId("request-other"), undefined);
  } finally {
    removeTempDir(dir);
  }
});

test("duplicate request ID returns the original result without new work", async () => {
  const dir = makeTempDir();
  let calls = 0;
  const processor: OrderProcessor = async () => {
    calls += 1;
  };
  const manager = new OrderManager({ storageDir: dir, processor });

  try {
    const first = manager.submitOrder(validOrder());
    const second = manager.submitOrder(
      validOrder({ order_id: "order-2", customer_name: "Other" }),
    );

    assert.deepEqual(second, first);
    assert.equal(second.order_id, "order-1");
    await manager.waitForIdle();
    assert.equal(calls, 1);
    assert.equal(manager.getOrder("order-2"), undefined);
    assert.equal(manager.getOrderByRequestId("request-1")?.order.order_id, "order-1");
  } finally {
    removeTempDir(dir);
  }
});

test("order processing runs in the background", async () => {
  const dir = makeTempDir();
  const gate = deferred();
  let calls = 0;
  const processor: OrderProcessor = async () => {
    calls += 1;
    await gate.promise;
  };
  const manager = new OrderManager({ storageDir: dir, processor });

  try {
    const acknowledgment = manager.submitOrder(validOrder());

    assert.equal(acknowledgment.status, "accepted");
    assert.equal(calls, 0);
    assert.equal(manager.getOrder("order-1")?.status, "accepted");

    await tick();
    assert.equal(calls, 1);
    assert.equal(manager.getOrder("order-1")?.status, "processing");

    gate.resolve();
    await manager.waitForIdle();
    assert.equal(manager.getOrder("order-1")?.status, "completed");
  } finally {
    removeTempDir(dir);
  }
});

test("processing errors are stored safely", async () => {
  const dir = makeTempDir();
  const manager = new OrderManager({
    storageDir: dir,
    processor: async () => {
      throw new Error(`first line\nsecond line ${"x".repeat(500)}`);
    },
  });

  try {
    manager.submitOrder(validOrder());
    await manager.waitForIdle();

    const stored = manager.getOrder("order-1");
    assert.ok(stored);
    assert.equal(stored.status, "failed");
    assert.ok(stored.error);
    assert.ok(stored.error.message.length <= 300);
    assert.equal(stored.error.message.includes("\n"), false);
    assert.equal(stored.error.message.includes("first line"), true);
  } finally {
    removeTempDir(dir);
  }
});

test("order data persists across manager restarts", async () => {
  const dir = makeTempDir();
  const firstManager = new OrderManager({
    storageDir: dir,
    processor: async () => {},
  });

  try {
    const firstAck = firstManager.submitOrder(validOrder());
    await firstManager.waitForIdle();

    let restartCalls = 0;
    const secondManager = new OrderManager({
      storageDir: dir,
      processor: async () => {
        restartCalls += 1;
      },
    });
    const stored = secondManager.getOrder("order-1");

    assert.ok(stored);
    assert.equal(stored.status, "completed");
    assert.deepEqual(stored.order, validOrder());
    assert.deepEqual(stored.acknowledgment, firstAck);

    const duplicateAck = secondManager.submitOrder(validOrder());
    assert.deepEqual(duplicateAck, firstAck);
    await secondManager.waitForIdle();
    assert.equal(restartCalls, 0);
  } finally {
    removeTempDir(dir);
  }
});

test("submit_order acknowledges quickly while processing is blocked", async () => {
  const dir = makeTempDir();
  const gate = deferred();
  const manager = new OrderManager({
    storageDir: dir,
    processor: async () => {
      await gate.promise;
    },
  });

  try {
    const startedAt = Date.now();
    const ack = manager.submitOrder(validOrder());
    const elapsedMs = Date.now() - startedAt;

    assert.equal(ack.status, "accepted");
    assert.ok(elapsedMs < 100, `submit took ${elapsedMs} ms`);

    await tick();
    assert.equal(manager.getOrder("order-1")?.status, "processing");

    gate.resolve();
    await manager.waitForIdle();
  } finally {
    removeTempDir(dir);
  }
});

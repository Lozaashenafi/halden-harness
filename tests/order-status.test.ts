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
import type { OrderInput, OrderRecord } from "../src/types/order.js";

// Test-only secret. This is not a real credential.
const TEST_SECRET = `whsec_${Buffer.from(
  "test-only-registration-secret",
  "utf8",
).toString("base64")}`;
let webhookCounter = 0;

function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "halden-status-"));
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

function seedStore(dir: string, records: OrderRecord[]): void {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, "orders.json"),
    JSON.stringify({ version: 1, orders: records }, null, 2),
    "utf8",
  );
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

async function callOrderStatus(
  client: Client,
  orderId: string,
): Promise<Record<string, unknown>> {
  const result = await client.callTool({
    name: "order_status",
    arguments: { order_id: orderId },
  });

  assert.equal(result.isError ?? false, false);
  const first = result.content[0];

  assert.equal(first?.type, "text");
  if (first?.type !== "text") {
    assert.fail("order_status must return text content");
  }

  return JSON.parse(first.text) as Record<string, unknown>;
}

test("MCP client can call order_status and see an accepted order", async () => {
  const dir = makeTempDir();
  const now = new Date().toISOString();
  const order = validOrder();

  // Keep resumePending false so the seeded accepted order stays accepted.
  seedStore(dir, [
    {
      order,
      status: "accepted",
      acknowledgment: {
        order_id: "order-1",
        request_id: "request-1",
        status: "accepted",
      },
      created_at: now,
      updated_at: now,
    },
  ]);
  const manager = new OrderManager({ storageDir: dir, resumePending: false });
  const app = await startTestServer(manager);
  const client = await connectClient(app.baseUrl);

  try {
    const listed = await client.listTools();
    assert.ok(listed.tools.some((tool) => tool.name === "order_status"));

    const status = await callOrderStatus(client, "order-1");
    assert.deepEqual(status, {
      order_id: "order-1",
      request_id: "request-1",
      status: "accepted",
      created_at: now,
      updated_at: now,
    });
  } finally {
    await client.close();
    await app.close();
    removeTempDir(dir);
  }
});

test("order_status returns processing while work is running", async () => {
  const dir = makeTempDir();
  const gate = deferred();
  const manager = new OrderManager({
    storageDir: dir,
    processor: async () => {
      await gate.promise;
    },
  });
  const app = await startTestServer(manager);
  const client = await connectClient(app.baseUrl);

  try {
    manager.submitOrder(validOrder());
    await tick();

    const status = await callOrderStatus(client, "order-1");
    assert.equal(status.status, "processing");
    assert.equal(status.order_id, "order-1");
    assert.equal(status.request_id, "request-1");

    gate.resolve();
    await manager.waitForIdle();
  } finally {
    await client.close();
    await app.close();
    removeTempDir(dir);
  }
});

test("order_status returns completed after processing finishes", async () => {
  const dir = makeTempDir();
  const manager = new OrderManager({
    storageDir: dir,
    processor: async () => {},
  });
  const app = await startTestServer(manager);
  const client = await connectClient(app.baseUrl);

  try {
    manager.submitOrder(validOrder());
    await manager.waitForIdle();

    const status = await callOrderStatus(client, "order-1");
    assert.equal(status.status, "completed");
    assert.equal(status.order_id, "order-1");
    assert.equal(status.error, undefined);
  } finally {
    await client.close();
    await app.close();
    removeTempDir(dir);
  }
});

test("order_status returns failed with a safe error", async () => {
  const dir = makeTempDir();
  const manager = new OrderManager({
    storageDir: dir,
    processor: async () => {
      throw new Error(`first line\nsecond line ${"x".repeat(500)}`);
    },
  });
  const app = await startTestServer(manager);
  const client = await connectClient(app.baseUrl);

  try {
    manager.submitOrder(validOrder());
    await manager.waitForIdle();

    const status = await callOrderStatus(client, "order-1");
    assert.equal(status.status, "failed");

    const error = status.error as { message?: string } | undefined;
    assert.ok(error);
    assert.equal(typeof error.message, "string");
    assert.ok((error.message as string).length <= 300);
    assert.equal((error.message as string).includes("\n"), false);
    assert.equal((error.message as string).includes("first line"), true);
  } finally {
    await client.close();
    await app.close();
    removeTempDir(dir);
  }
});

test("order_status returns a safe error for an unknown order ID", async () => {
  const dir = makeTempDir();
  const manager = new OrderManager({
    storageDir: dir,
    processor: async () => {},
  });
  const app = await startTestServer(manager);
  const client = await connectClient(app.baseUrl);

  try {
    const result = await client.callTool({
      name: "order_status",
      arguments: { order_id: "missing-order" },
    });

    assert.equal(result.isError, true);
    const first = result.content[0];
    assert.equal(first?.type, "text");
    if (first?.type === "text") {
      assert.deepEqual(JSON.parse(first.text), { error: "order_not_found" });
    }
  } finally {
    await client.close();
    await app.close();
    removeTempDir(dir);
  }
});

test("order_status reflects persisted state after a manager restart", async () => {
  const dir = makeTempDir();
  const firstManager = new OrderManager({
    storageDir: dir,
    processor: async () => {},
  });

  try {
    firstManager.submitOrder(validOrder());
    await firstManager.waitForIdle();

    let restartCalls = 0;
    const secondManager = new OrderManager({
      storageDir: dir,
      processor: async () => {
        restartCalls += 1;
      },
    });
    const app = await startTestServer(secondManager);
    const client = await connectClient(app.baseUrl);

    try {
      const status = await callOrderStatus(client, "order-1");
      assert.equal(status.status, "completed");
      assert.equal(status.order_id, "order-1");
      assert.equal(status.request_id, "request-1");
      assert.equal(restartCalls, 0);
    } finally {
      await client.close();
      await app.close();
    }
  } finally {
    removeTempDir(dir);
  }
});

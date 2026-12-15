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
import type {
  NewProductOrderInput,
  OrderProcessor,
  OrderRecord,
} from "../src/types/order.js";

// Test-only secret. This is not a real credential.
const TEST_SECRET = `whsec_${Buffer.from(
  "test-only-registration-secret",
  "utf8",
).toString("base64")}`;
let webhookCounter = 0;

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
  return fs.mkdtempSync(path.join(os.tmpdir(), "halden-status-"));
}

function removeTempDir(dir: string): void {
  fs.rmSync(dir, { recursive: true, force: true });
}

function newProductOrder(
  overrides: Partial<NewProductOrderInput> = {},
): NewProductOrderInput {
  return {
    order_id: "order-1",
    run_id: "run-1",
    kind: "new_product",
    client_name: "Halden Trail",
    request_text: "Build a returns and refund desk for our support team.",
    world: { ...WORLD },
    virtual_now: "2026-12-14T06:00:00.000Z",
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
    JSON.stringify({ version: 2, orders: records }, null, 2),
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

async function startTestServer(
  dir: string,
  orderManager: OrderManager,
): Promise<{
  close: () => Promise<void>;
  baseUrl: string;
}> {
  const server = createHttpServer({
    host: "127.0.0.1",
    port: 0,
    mcpPath: "/mcp",
    signingSecret: TEST_SECRET,
    maxSignatureAgeSeconds: 300,
    ordersDir: dir,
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

test("MCP client can call order_status and sees a queued order", async () => {
  const dir = makeTempDir();
  const now = new Date().toISOString();
  const order = newProductOrder();

  // Keep resumePending false so the seeded queued order stays queued.
  seedStore(dir, [
    {
      order,
      product_id: "order-1",
      state: "queued",
      acknowledgment: { accepted: true, product_id: "order-1" },
      created_at: now,
      updated_at: now,
    },
  ]);
  const manager = new OrderManager({ storageDir: dir, resumePending: false });
  const app = await startTestServer(dir, manager);
  const client = await connectClient(app.baseUrl);

  try {
    const listed = await client.listTools();
    assert.ok(listed.tools.some((tool) => tool.name === "order_status"));

    const status = await callOrderStatus(client, "order-1");
    assert.deepEqual(status, { state: "queued" });
    assert.deepEqual(Object.keys(status), ["state"]);
  } finally {
    await client.close();
    await app.close();
    removeTempDir(dir);
  }
});

test("order_status reports background progress while work is running", async () => {
  const dir = makeTempDir();
  const gate = deferred();
  const processor: OrderProcessor = async (_order, { updateStatus }) => {
    updateStatus({
      state: "discovering",
      stage: "analyse",
      note: "Asking the client's people questions.",
    });
    await gate.promise;
    updateStatus({ state: "live", release: "1.0.0" });
  };
  const manager = new OrderManager({ storageDir: dir, processor });
  const app = await startTestServer(dir, manager);
  const client = await connectClient(app.baseUrl);

  try {
    manager.submitOrder(newProductOrder());
    await tick();

    const status = await callOrderStatus(client, "order-1");
    assert.deepEqual(status, {
      state: "discovering",
      stage: "analyse",
      note: "Asking the client's people questions.",
    });
    assert.equal(status.order_id, undefined);
    assert.equal(status.status, undefined);

    gate.resolve();
    await manager.waitForIdle();
  } finally {
    await client.close();
    await app.close();
    removeTempDir(dir);
  }
});

test("order_status returns live with stage, note and release after processing", async () => {
  const dir = makeTempDir();
  const manager = new OrderManager({
    storageDir: dir,
    processor: async (_order, { updateStatus }) => {
      updateStatus({
        state: "live",
        stage: "deploy",
        note: "Released version 1.0.0.",
        release: "1.0.0",
      });
    },
  });
  const app = await startTestServer(dir, manager);
  const client = await connectClient(app.baseUrl);

  try {
    manager.submitOrder(newProductOrder());
    await manager.waitForIdle();

    const status = await callOrderStatus(client, "order-1");
    assert.deepEqual(status, {
      state: "live",
      stage: "deploy",
      note: "Released version 1.0.0.",
      release: "1.0.0",
    });
  } finally {
    await client.close();
    await app.close();
    removeTempDir(dir);
  }
});

test("order_status returns failed with a safe note", async () => {
  const dir = makeTempDir();
  const manager = new OrderManager({
    storageDir: dir,
    processor: async () => {
      throw new Error(`first line\nsecond line ${"x".repeat(500)}`);
    },
  });
  const app = await startTestServer(dir, manager);
  const client = await connectClient(app.baseUrl);

  try {
    manager.submitOrder(newProductOrder());
    await manager.waitForIdle();

    const status = await callOrderStatus(client, "order-1");
    assert.deepEqual(Object.keys(status).sort(), ["note", "state"]);
    assert.equal(status.state, "failed");

    const note = status.note as string;
    assert.equal(typeof note, "string");
    assert.ok(note.length <= 300);
    assert.equal(note.includes("\n"), false);
    assert.equal(note.includes("first line"), true);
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
  const app = await startTestServer(dir, manager);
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
    processor: async (_order, { updateStatus }) => {
      updateStatus({ state: "live", stage: "deploy", release: "1.0.0" });
    },
  });

  try {
    firstManager.submitOrder(newProductOrder());
    await firstManager.waitForIdle();

    let restartCalls = 0;
    const secondManager = new OrderManager({
      storageDir: dir,
      processor: async () => {
        restartCalls += 1;
      },
    });
    const app = await startTestServer(dir, secondManager);
    const client = await connectClient(app.baseUrl);

    try {
      const status = await callOrderStatus(client, "order-1");
      assert.deepEqual(status, {
        state: "live",
        stage: "deploy",
        release: "1.0.0",
      });
      assert.equal(restartCalls, 0);
    } finally {
      await client.close();
      await app.close();
    }
  } finally {
    removeTempDir(dir);
  }
});

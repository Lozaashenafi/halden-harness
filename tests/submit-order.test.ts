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
  ChangeOrderInput,
  NewProductOrderInput,
  OrderProcessor,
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
  return fs.mkdtempSync(path.join(os.tmpdir(), "halden-orders-"));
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

function changeOrder(
  overrides: Partial<ChangeOrderInput> = {},
): ChangeOrderInput {
  return {
    order_id: "order-change-1",
    run_id: "run-1",
    kind: "change",
    product_id: "order-1",
    client_name: "Halden Trail",
    request_text: "Start the holiday returns policy now.",
    world: { ...WORLD },
    virtual_now: "2026-12-15T09:00:00.000Z",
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

function signedHeaders(
  body: string,
  options: { webhookId?: string; timestamp?: number } = {},
): Record<string, string> {
  const timestamp = String(
    options.timestamp ?? Math.floor(Date.now() / 1000),
  );
  const webhookId = options.webhookId ?? `wh-test-${++webhookCounter}`;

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

async function expectToolError(
  client: Client,
  toolName: string,
  args: Record<string, unknown>,
): Promise<void> {
  let failed = false;

  try {
    const result = await client.callTool({
      name: toolName,
      arguments: args,
    });

    if (result.isError === true) {
      failed = true;
    }
  } catch {
    failed = true;
  }

  assert.equal(failed, true, `${toolName} must reject invalid input`);
}

function toolCallBody(
  name: string,
  args: Record<string, unknown>,
  id = 1,
): string {
  return JSON.stringify({
    jsonrpc: "2.0",
    id,
    method: "tools/call",
    params: { name, arguments: args },
  });
}

async function postMcp(
  baseUrl: string,
  body: string,
  webhookId: string,
): Promise<{ status: number; text: string }> {
  const response = await fetch(`${baseUrl}/mcp`, {
    method: "POST",
    headers: signedHeaders(body, { webhookId }),
    body,
  });

  return { status: response.status, text: await response.text() };
}

test("valid new_product order returns the contract acknowledgment and is stored", async () => {
  const dir = makeTempDir();
  const manager = new OrderManager({
    storageDir: dir,
    processor: async (_order, { updateStatus }) => {
      updateStatus({ state: "discovering", stage: "analyse" });
      updateStatus({ state: "live", stage: "deploy", release: "1.0.0" });
    },
  });
  const app = await startTestServer(dir, manager);
  const client = await connectClient(app.baseUrl);

  try {
    const result = await client.callTool({
      name: "submit_order",
      arguments: newProductOrder(),
    });
    const first = result.content[0];

    assert.equal(result.isError ?? false, false);
    assert.equal(first?.type, "text");
    if (first?.type !== "text") {
      assert.fail("submit_order must return text content");
    }

    assert.deepEqual(JSON.parse(first.text), {
      accepted: true,
      product_id: "order-1",
    });

    await manager.waitForIdle();
    const stored = manager.getOrder("order-1");
    assert.ok(stored);
    assert.equal(stored.state, "live");
    assert.equal(stored.release, "1.0.0");
    assert.equal(stored.order.kind, "new_product");
    assert.deepEqual(stored.order.world, WORLD);
    assert.equal(stored.order.run_id, "run-1");
  } finally {
    await client.close();
    await app.close();
    removeTempDir(dir);
  }
});

test("change order requires product_id and returns that product_id", async () => {
  const dir = makeTempDir();
  const manager = new OrderManager({
    storageDir: dir,
    processor: async () => {},
  });
  const app = await startTestServer(dir, manager);
  const client = await connectClient(app.baseUrl);

  try {
    const result = await client.callTool({
      name: "submit_order",
      arguments: changeOrder({ order_id: "order-change-1", product_id: "product-9" }),
    });
    const first = result.content[0];
    assert.equal(result.isError ?? false, false);
    assert.equal(first?.type, "text");
    if (first?.type === "text") {
      assert.deepEqual(JSON.parse(first.text), {
        accepted: true,
        product_id: "product-9",
      });
    }

    await expectToolError(client, "submit_order", {
      ...changeOrder(),
      product_id: undefined,
    });

    assert.equal(manager.getOrder("order-change-1")?.product_id, "product-9");
  } finally {
    await client.close();
    await app.close();
    removeTempDir(dir);
  }
});

test("optional model_gateway is accepted when present", async () => {
  const dir = makeTempDir();
  const manager = new OrderManager({
    storageDir: dir,
    processor: async () => {},
  });

  try {
    const order = newProductOrder({
      model_gateway: {
        base_url: "https://models.example.test/v1",
        api_key: "test-gateway-key",
      },
    });
    const ack = manager.submitOrder(order);
    assert.equal(ack.accepted, true);
    await manager.waitForIdle();
    assert.deepEqual(manager.getOrder("order-1")?.order.model_gateway, {
      base_url: "https://models.example.test/v1",
      api_key: "test-gateway-key",
    });
  } finally {
    removeTempDir(dir);
  }
});

test("missing required fields are rejected", async () => {
  const dir = makeTempDir();
  const manager = new OrderManager({
    storageDir: dir,
    processor: async () => {},
  });
  const app = await startTestServer(dir, manager);
  const client = await connectClient(app.baseUrl);

  try {
    const order = newProductOrder();
    const fields = [
      "order_id",
      "run_id",
      "kind",
      "client_name",
      "request_text",
      "world",
      "virtual_now",
    ];

    for (const field of fields) {
      const incomplete: Record<string, unknown> = { ...order };
      delete incomplete[field];
      await expectToolError(client, "submit_order", incomplete);
    }

    await expectToolError(client, "submit_order", { ...order, order_id: "" });

    const missingWorldField: Record<string, unknown> = { ...order };
    const partialWorld: Record<string, unknown> = { ...order.world };
    delete partialWorld.mcp_url;
    missingWorldField.world = partialWorld;
    await expectToolError(client, "submit_order", missingWorldField);

    assert.equal(manager.getOrder("order-1"), undefined);
  } finally {
    await client.close();
    await app.close();
    removeTempDir(dir);
  }
});

test("invalid order data and old pre-contract fields are rejected", async () => {
  const dir = makeTempDir();
  const manager = new OrderManager({
    storageDir: dir,
    processor: async () => {},
  });
  const app = await startTestServer(dir, manager);
  const client = await connectClient(app.baseUrl);

  try {
    const order = newProductOrder();

    await expectToolError(client, "submit_order", {
      ...order,
      kind: "update",
    });
    await expectToolError(client, "submit_order", {
      ...order,
      order_id: 123,
    });
    await expectToolError(client, "submit_order", {
      ...order,
      request_text: "",
    });
    await expectToolError(client, "submit_order", {
      ...order,
      unknown_field: true,
    });

    // Old pre-contract order fields must not be accepted.
    await expectToolError(client, "submit_order", {
      order_id: "old-order-1",
      request_id: "request-1",
      customer_name: "Test Customer",
      delivery_address: "1 Trail Road",
      items: [{ name: "Trail bar", quantity: 2 }],
    });

    assert.equal(manager.getOrder("order-1"), undefined);
  } finally {
    await client.close();
    await app.close();
    removeTempDir(dir);
  }
});

test("duplicate order_id returns the original result without new work", async () => {
  const dir = makeTempDir();
  let calls = 0;
  const processor: OrderProcessor = async () => {
    calls += 1;
  };
  const manager = new OrderManager({ storageDir: dir, processor });
  const app = await startTestServer(dir, manager);
  const client = await connectClient(app.baseUrl);

  try {
    const first = await client.callTool({
      name: "submit_order",
      arguments: newProductOrder(),
    });
    const second = await client.callTool({
      name: "submit_order",
      arguments: newProductOrder({
        run_id: "run-other",
        client_name: "Other Client",
        product_id: "other-product",
      }),
    });
    const firstContent = first.content[0];
    const secondContent = second.content[0];

    assert.equal(firstContent?.type, "text");
    assert.equal(secondContent?.type, "text");
    if (firstContent?.type === "text" && secondContent?.type === "text") {
      assert.deepEqual(JSON.parse(secondContent.text), JSON.parse(firstContent.text));
    }

    await manager.waitForIdle();
    assert.equal(calls, 1);
    assert.equal(manager.getOrder("order-1")?.order.run_id, "run-1");
    assert.equal(manager.getOrder("order-1")?.product_id, "order-1");
  } finally {
    await client.close();
    await app.close();
    removeTempDir(dir);
  }
});

test("order processing runs in the background and reports contract states", async () => {
  const dir = makeTempDir();
  const gate = deferred();
  let calls = 0;
  const processor: OrderProcessor = async (_order, { updateStatus }) => {
    calls += 1;
    updateStatus({
      state: "building",
      stage: "implement",
      note: "Writing the refund rules.",
    });
    await gate.promise;
    updateStatus({
      state: "live",
      stage: "deploy",
      release: "1.0.0",
      note: "Released version 1.0.0.",
    });
  };
  const manager = new OrderManager({ storageDir: dir, processor });

  try {
    const acknowledgment = manager.submitOrder(newProductOrder());

    assert.deepEqual(acknowledgment, {
      accepted: true,
      product_id: "order-1",
    });
    assert.equal(calls, 0);
    assert.deepEqual(manager.getOrderStatus("order-1"), { state: "queued" });

    await tick();
    assert.equal(calls, 1);
    assert.deepEqual(manager.getOrderStatus("order-1"), {
      state: "building",
      stage: "implement",
      note: "Writing the refund rules.",
    });

    gate.resolve();
    await manager.waitForIdle();
    assert.deepEqual(manager.getOrderStatus("order-1"), {
      state: "live",
      stage: "deploy",
      note: "Released version 1.0.0.",
      release: "1.0.0",
    });
  } finally {
    removeTempDir(dir);
  }
});

test("processing errors become a failed state with a safe note", async () => {
  const dir = makeTempDir();
  const manager = new OrderManager({
    storageDir: dir,
    processor: async () => {
      throw new Error(`first line\nsecond line ${"x".repeat(500)}`);
    },
  });

  try {
    manager.submitOrder(newProductOrder());
    await manager.waitForIdle();

    const status = manager.getOrderStatus("order-1");
    assert.ok(status);
    assert.equal(status.state, "failed");
    assert.ok(status.note);
    assert.ok(status.note.length <= 300);
    assert.equal(status.note.includes("\n"), false);
    assert.equal(status.note.includes("first line"), true);
    assert.deepEqual(Object.keys(status).sort(), ["note", "state"]);
  } finally {
    removeTempDir(dir);
  }
});

test("order data persists across manager restarts", async () => {
  const dir = makeTempDir();
  const firstManager = new OrderManager({
    storageDir: dir,
    processor: async (_order, { updateStatus }) => {
      updateStatus({ state: "live", release: "1.0.0" });
    },
  });

  try {
    const firstAck = firstManager.submitOrder(newProductOrder());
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
    assert.equal(stored.state, "live");
    assert.equal(stored.release, "1.0.0");
    assert.deepEqual(stored.order, newProductOrder());
    assert.deepEqual(stored.acknowledgment, firstAck);

    const duplicateAck = secondManager.submitOrder(newProductOrder());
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
    const ack = manager.submitOrder(newProductOrder());
    const elapsedMs = Date.now() - startedAt;

    assert.equal(ack.accepted, true);
    assert.ok(elapsedMs < 100, `submit took ${elapsedMs} ms`);
    assert.deepEqual(manager.getOrderStatus("order-1"), { state: "queued" });

    await tick();
    gate.resolve();
    await manager.waitForIdle();
  } finally {
    removeTempDir(dir);
  }
});

test("same webhook-id replays the first response and does not run a second action", async () => {
  const dir = makeTempDir();
  let calls = 0;
  const manager = new OrderManager({
    storageDir: dir,
    processor: async () => {
      calls += 1;
    },
  });
  const app = await startTestServer(dir, manager);
  const webhookId = "wh-idempotent-1";

  try {
    const firstBody = toolCallBody("submit_order", newProductOrder(), 1);
    const secondBody = toolCallBody(
      "submit_order",
      newProductOrder({
        order_id: "order-2",
        run_id: "run-2",
        request_text: "A different request with the same webhook-id.",
      }),
      2,
    );

    const first = await postMcp(app.baseUrl, firstBody, webhookId);
    const second = await postMcp(app.baseUrl, secondBody, webhookId);

    assert.equal(first.status, 200);
    assert.equal(second.status, 200);
    assert.equal(second.text, first.text);

    await manager.waitForIdle();
    assert.equal(calls, 1);
    assert.ok(manager.getOrder("order-1"));
    assert.equal(manager.getOrder("order-2"), undefined);
    assert.equal(
      fs.existsSync(path.join(dir, "webhook-idempotency.json")),
      true,
    );
  } finally {
    await app.close();
    removeTempDir(dir);
  }
});

test("concurrent calls with the same webhook-id run the action once", async () => {
  const dir = makeTempDir();
  let calls = 0;
  const manager = new OrderManager({
    storageDir: dir,
    processor: async () => {
      calls += 1;
    },
  });
  const app = await startTestServer(dir, manager);
  const body = toolCallBody("submit_order", newProductOrder(), 1);

  try {
    const [first, second] = await Promise.all([
      postMcp(app.baseUrl, body, "wh-concurrent-1"),
      postMcp(app.baseUrl, body, "wh-concurrent-1"),
    ]);

    assert.equal(first.status, 200);
    assert.equal(second.status, 200);
    assert.equal(second.text, first.text);

    await manager.waitForIdle();
    assert.equal(calls, 1);
  } finally {
    await app.close();
    removeTempDir(dir);
  }
});

test("webhook-id replay persists across server restarts", async () => {
  const dir = makeTempDir();
  const firstManager = new OrderManager({
    storageDir: dir,
    processor: async (_order, { updateStatus }) => {
      updateStatus({ state: "live", release: "1.0.0" });
    },
  });
  const firstServer = await startTestServer(dir, firstManager);
  const webhookId = "wh-restart-1";
  const firstBody = toolCallBody("submit_order", newProductOrder(), 1);
  let firstResponseText = "";

  try {
    const first = await postMcp(firstServer.baseUrl, firstBody, webhookId);
    assert.equal(first.status, 200);
    firstResponseText = first.text;
    await firstManager.waitForIdle();
  } finally {
    await firstServer.close();
  }

  let secondCalls = 0;
  const secondManager = new OrderManager({
    storageDir: dir,
    resumePending: false,
    processor: async () => {
      secondCalls += 1;
    },
  });
  const secondServer = await startTestServer(dir, secondManager);
  const secondBody = toolCallBody(
    "submit_order",
    newProductOrder({
      order_id: "order-2",
      run_id: "run-2",
      request_text: "This must not be accepted after a restart.",
    }),
    2,
  );

  try {
    const replay = await postMcp(secondServer.baseUrl, secondBody, webhookId);
    assert.equal(replay.status, 200);
    assert.equal(replay.text, firstResponseText);
    assert.equal(replay.text.includes("order-2"), false);
    assert.equal(secondCalls, 0);
    assert.equal(secondManager.getOrder("order-2"), undefined);
    assert.ok(secondManager.getOrder("order-1"));
  } finally {
    await secondServer.close();
    removeTempDir(dir);
  }
});

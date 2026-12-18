import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { buildWebhookSignature } from "../src/auth.js";
import { DeliveryManager } from "../src/core/delivery-handler.js";
import { OrderManager } from "../src/core/order-manager.js";
import { createHttpServer } from "../src/server.js";
import type { DeliverInput } from "../src/types/delivery.js";

// Test-only secret. This is not a real credential.
const TEST_SECRET = `whsec_${Buffer.from(
  "test-only-registration-secret",
  "utf8",
).toString("base64")}`;
let webhookCounter = 0;

function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "halden-deliver-"));
}

function removeTempDir(dir: string): void {
  fs.rmSync(dir, { recursive: true, force: true });
}

function validDelivery(
  overrides: Partial<DeliverInput> = {},
): DeliverInput {
  return {
    product_id: "order-1",
    request_id: "request-1",
    kind: "ticket.created",
    virtual_now: "2026-12-14T08:00:00.000Z",
    payload: { ticket_id: "T-1", message: "I want a refund." },
    ...overrides,
  };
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
  deliveryManager: DeliveryManager,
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
    orderManager: new OrderManager({
      storageDir: dir,
      processor: async () => {},
    }),
    deliveryManager,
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

async function callDeliver(
  client: Client,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const result = await client.callTool({
    name: "deliver",
    arguments: args,
  });

  assert.equal(result.isError ?? false, false);
  const first = result.content[0];

  assert.equal(first?.type, "text");
  if (first?.type !== "text") {
    assert.fail("deliver must return text content");
  }

  return JSON.parse(first.text) as Record<string, unknown>;
}

async function expectToolError(
  client: Client,
  args: Record<string, unknown>,
): Promise<void> {
  let failed = false;

  try {
    const result = await client.callTool({
      name: "deliver",
      arguments: args,
    });

    if (result.isError === true) {
      failed = true;
    }
  } catch {
    failed = true;
  }

  assert.equal(failed, true, "deliver must reject invalid input");
}

test("deliver returns the contract output through MCP", async () => {
  const dir = makeTempDir();
  const deliveryManager = new DeliveryManager({
    storageDir: dir,
    handler: async (input) => ({
      status: "handled",
      served_by_version: "1.0.0",
      summary: `Handled ${input.kind}.`,
    }),
  });
  const app = await startTestServer(dir, deliveryManager);
  const client = await connectClient(app.baseUrl);

  try {
    const listed = await client.listTools();
    assert.ok(listed.tools.some((tool) => tool.name === "deliver"));

    const result = await callDeliver(client, validDelivery());
    assert.deepEqual(result, {
      request_id: "request-1",
      status: "handled",
      served_by_version: "1.0.0",
      summary: "Handled ticket.created.",
    });
    assert.deepEqual(Object.keys(result).sort(), [
      "request_id",
      "served_by_version",
      "status",
      "summary",
    ]);
  } finally {
    await client.close();
    await app.close();
    removeTempDir(dir);
  }
});

test("same request_id replays only identical input and rejects a conflicting HTTP delivery", async () => {
  const dir = makeTempDir();
  let calls = 0;
  const deliveryManager = new DeliveryManager({
    storageDir: dir,
    handler: async () => {
      calls += 1;
      return { status: "deferred", summary: "Waiting for approval." };
    },
  });
  const app = await startTestServer(dir, deliveryManager);
  const client = await connectClient(app.baseUrl);

  try {
    const first = await callDeliver(client, validDelivery());
    const replay = await callDeliver(client, validDelivery());
    const conflict = await callDeliver(client, validDelivery({ product_id: "other-product", kind: "schedule.daily", payload: { different: true } }));

    assert.deepEqual(first, {
      request_id: "request-1",
      status: "deferred",
      summary: "Waiting for approval.",
    });
    assert.deepEqual(replay, first);
    assert.equal(conflict.status, "rejected");
    assert.match(conflict.summary ?? "", /Conflicting request_id/);
    assert.equal(calls, 1);
  } finally {
    await client.close();
    await app.close();
    removeTempDir(dir);
  }
});

test("deliver rejects invalid input", async () => {
  const dir = makeTempDir();
  const deliveryManager = new DeliveryManager({
    storageDir: dir,
    handler: async () => ({ status: "handled" }),
  });
  const app = await startTestServer(dir, deliveryManager);
  const client = await connectClient(app.baseUrl);

  try {
    const delivery = validDelivery();

    for (const field of [
      "product_id",
      "request_id",
      "kind",
      "virtual_now",
      "payload",
    ]) {
      const incomplete: Record<string, unknown> = { ...delivery };
      delete incomplete[field];
      await expectToolError(client, incomplete);
    }

    await expectToolError(client, { ...delivery, product_id: "" });
    await expectToolError(client, { ...delivery, unknown_field: true });

    assert.equal(deliveryManager.getDelivery("request-1"), undefined);
  } finally {
    await client.close();
    await app.close();
    removeTempDir(dir);
  }
});

test("deliver truncates summary to 2000 characters", async () => {
  const dir = makeTempDir();
  const deliveryManager = new DeliveryManager({
    storageDir: dir,
    handler: async () => ({
      status: "handled",
      summary: "x".repeat(2500),
    }),
  });

  try {
    const result = await deliveryManager.deliver(validDelivery());
    assert.equal(result.status, "handled");
    assert.equal(result.summary?.length, 2000);
  } finally {
    removeTempDir(dir);
  }
});

test("identical delivery replay persists across restarts and conflicting IDs reject", async () => {
  const dir = makeTempDir();
  const firstManager = new DeliveryManager({
    storageDir: dir,
    handler: async () => ({
      status: "handled",
      served_by_version: "1.0.0",
    }),
  });

  try {
    const first = await firstManager.deliver(validDelivery());

    let restartCalls = 0;
    const secondManager = new DeliveryManager({
      storageDir: dir,
      handler: async () => {
        restartCalls += 1;
        return { status: "handled", served_by_version: "2.0.0" };
      },
    });
    const second = await secondManager.deliver(validDelivery({ payload: { message: "I want a refund.", ticket_id: "T-1" } }));
    const conflict = await secondManager.deliver(
      validDelivery({ request_id: "request-1", payload: { changed: true } }),
    );

    assert.deepEqual(first, {
      request_id: "request-1",
      status: "handled",
      served_by_version: "1.0.0",
    });
    assert.deepEqual(second, first);
    assert.equal(conflict.status, "rejected");
    assert.match(conflict.summary ?? "", /Conflicting request_id/);
    assert.equal(restartCalls, 0);
  } finally {
    removeTempDir(dir);
  }
});

test("legacy delivery rows without canonical fingerprints reject reuse conservatively", async () => {
  const dir = makeTempDir();
  const now = new Date().toISOString();
  fs.writeFileSync(path.join(dir, "deliveries.json"), JSON.stringify({
    version: 2,
    deliveries: [{
      result: { request_id: "request-1", status: "handled" },
      product_id: "order-1", kind: "ticket.created", virtual_now: "2026-12-14T08:00:00.000Z",
      created_at: now, updated_at: now,
    }],
  }));
  let calls = 0;
  const manager = new DeliveryManager({ storageDir: dir, handler: async () => { calls++; return { status: "handled" }; } });
  try {
    const replay = await manager.deliver(validDelivery());
    assert.equal(replay.status, "rejected");
    assert.match(replay.summary ?? "", /unverifiable legacy request/);
    assert.equal(calls, 0);
  } finally { removeTempDir(dir); }
});

test("deliver rejects when no live handler is configured", async () => {
  const dir = makeTempDir();
  const deliveryManager = new DeliveryManager({ storageDir: dir });

  try {
    const result = await deliveryManager.deliver(validDelivery());
    assert.equal(result.request_id, "request-1");
    assert.equal(result.status, "rejected");
    assert.equal(typeof result.summary, "string");
    assert.equal(result.served_by_version, undefined);
  } finally {
    removeTempDir(dir);
  }
});

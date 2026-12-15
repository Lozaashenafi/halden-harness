import test from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { HARNESS_NAME, HARNESS_VERSION } from "../src/contract/tools.js";
import { createHttpServer, readConfig } from "../src/server.js";

async function startTestServer(): Promise<{
  close: () => Promise<void>;
  baseUrl: string;
}> {
  const server = createHttpServer({ host: "127.0.0.1", port: 0, mcpPath: "/mcp" });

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

test("server starts and answers the health check", async () => {
  const app = await startTestServer();

  try {
    const response = await fetch(`${app.baseUrl}/health`);
    const body = await response.json();

    assert.equal(response.status, 200);
    assert.deepEqual(body, {
      status: "ok",
      name: HARNESS_NAME,
      version: HARNESS_VERSION,
    });
  } finally {
    await app.close();
  }
});

test("describe returns the harness name, version, and tool schema", async () => {
  const app = await startTestServer();
  const client = new Client({ name: "test-client", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(`${app.baseUrl}/mcp`));

  try {
    await client.connect(transport);

    const listed = await client.listTools();
    assert.deepEqual(
      listed.tools.map((tool) => tool.name),
      ["describe"],
    );

    const result = await client.callTool({ name: "describe", arguments: {} });
    const firstContent = result.content[0];

    assert.equal(firstContent?.type, "text");
    if (firstContent?.type !== "text") {
      assert.fail("describe must return text content");
    }

    const payload = JSON.parse(firstContent.text);
    assert.equal(payload.name, HARNESS_NAME);
    assert.equal(payload.version, HARNESS_VERSION);
    assert.ok(Array.isArray(payload.tools));

    const describeTool = payload.tools.find(
      (tool: { name: string }) => tool.name === "describe",
    );

    assert.ok(describeTool, "describe tool must list itself");
    assert.equal(typeof describeTool.description, "string");
    assert.ok(describeTool.description.length > 0);
    assert.equal(describeTool.inputSchema.type, "object");
  } finally {
    await client.close();
    await app.close();
  }
});

test("invalid requests fail safely without internal details", async () => {
  const app = await startTestServer();

  try {
    const malformed = await fetch(`${app.baseUrl}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: "{not valid json",
    });
    const malformedBody = await malformed.json();

    assert.equal(malformed.status, 400);
    assert.equal(malformedBody.error.code, -32700);
    assert.equal(malformedBody.error.message, "Parse error");

    const missing = await fetch(`${app.baseUrl}/missing`);
    assert.equal(missing.status, 404);

    const wrongMethod = await fetch(`${app.baseUrl}/mcp`, { method: "GET" });
    assert.equal(wrongMethod.status, 405);

    const wrongType = await fetch(`${app.baseUrl}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "text/plain" },
      body: "{}",
    });
    assert.equal(wrongType.status, 415);

    const tooLarge = await fetch(`${app.baseUrl}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: "x".repeat(1024 * 1024 + 1),
    });
    assert.equal(tooLarge.status, 413);
  } finally {
    await app.close();
  }
});

test("configuration rejects an invalid port", () => {
  assert.throws(() => readConfig({ PORT: "not-a-port" }), /PORT must be an integer/);
});

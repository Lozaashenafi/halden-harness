import test from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { buildSignature } from "../src/auth.js";
import {
  CONTRACT_VERSION,
  HARNESS_NAME,
  HARNESS_VERSION,
  REPO_URL,
} from "../src/contract/tools.js";
import { createHttpServer, readConfig } from "../src/server.js";

// Test-only secret. This is not a real credential.
const TEST_SECRET = "test-only-registration-secret";

function validBody(): string {
  return JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "tools/list",
    params: {},
  });
}

function signedHeaders(
  body: string,
  options: {
    secret?: string;
    timestamp?: number;
  } = {},
): Record<string, string> {
  const secret = options.secret ?? TEST_SECRET;
  const timestamp = String(
    options.timestamp ?? Math.floor(Date.now() / 1000),
  );

  return {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    Authorization: `Bearer ${secret}`,
    "X-SimHours-Timestamp": timestamp,
    "X-SimHours-Signature": buildSignature(
      secret,
      timestamp,
      Buffer.from(body, "utf8"),
    ),
  };
}

async function startTestServer(): Promise<{
  close: () => Promise<void>;
  baseUrl: string;
}> {
  const server = createHttpServer({
    host: "127.0.0.1",
    port: 0,
    mcpPath: "/mcp",
    registrationSecret: TEST_SECRET,
    maxSignatureAgeSeconds: 300,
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

/**
 * Fetch wrapper that signs each request body for the MCP client.
 */
function createSigningFetch(): typeof fetch {
  return async (input, init) => {
    const request = new Request(input, init);
    const bodyText = await request.text();
    const timestamp = String(Math.floor(Date.now() / 1000));
    const headers = new Headers(request.headers);

    headers.set("Authorization", `Bearer ${TEST_SECRET}`);
    headers.set("X-SimHours-Timestamp", timestamp);
    headers.set(
      "X-SimHours-Signature",
      buildSignature(TEST_SECRET, timestamp, Buffer.from(bodyText, "utf8")),
    );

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

test("describe returns the Factory contract v1 fields through an MCP client", async () => {
  const app = await startTestServer();
  const client = new Client({ name: "test-client", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(
    new URL(`${app.baseUrl}/mcp`),
    { fetch: createSigningFetch() },
  );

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
    assert.deepEqual(payload, {
      contract_version: CONTRACT_VERSION,
      name: HARNESS_NAME,
      version: HARNESS_VERSION,
      repo_url: REPO_URL,
      harnesses: [HARNESS_NAME],
      models: [],
    });
    assert.deepEqual(Object.keys(payload).sort(), [
      "contract_version",
      "harnesses",
      "models",
      "name",
      "repo_url",
      "version",
    ]);
  } finally {
    await client.close();
    await app.close();
  }
});

test("missing authorization is rejected", async () => {
  const app = await startTestServer();
  const body = validBody();

  try {
    const headers = signedHeaders(body);
    delete headers.Authorization;

    const response = await fetch(`${app.baseUrl}/mcp`, {
      method: "POST",
      headers,
      body,
    });
    const payload = await response.json();

    assert.equal(response.status, 401);
    assert.deepEqual(payload, { error: "missing_authorization" });
  } finally {
    await app.close();
  }
});

test("invalid bearer token is rejected", async () => {
  const app = await startTestServer();
  const body = validBody();

  try {
    const response = await fetch(`${app.baseUrl}/mcp`, {
      method: "POST",
      headers: signedHeaders(body, { secret: "wrong-secret" }),
      body,
    });
    const payload = await response.json();

    assert.equal(response.status, 401);
    assert.deepEqual(payload, { error: "invalid_token" });
  } finally {
    await app.close();
  }
});

test("missing signature is rejected", async () => {
  const app = await startTestServer();
  const body = validBody();

  try {
    const headers = signedHeaders(body);
    delete headers["X-SimHours-Signature"];

    const response = await fetch(`${app.baseUrl}/mcp`, {
      method: "POST",
      headers,
      body,
    });
    const payload = await response.json();

    assert.equal(response.status, 401);
    assert.deepEqual(payload, { error: "missing_signature" });
  } finally {
    await app.close();
  }
});

test("invalid signature is rejected", async () => {
  const app = await startTestServer();
  const body = validBody();

  try {
    const headers = signedHeaders(body);
    headers["X-SimHours-Signature"] = "0".repeat(64);

    const response = await fetch(`${app.baseUrl}/mcp`, {
      method: "POST",
      headers,
      body,
    });
    const payload = await response.json();

    assert.equal(response.status, 401);
    assert.deepEqual(payload, { error: "invalid_signature" });

    // A signature for a different body must also fail.
    const tamperedBody = body.replace("tools/list", "tools/call");
    const tampered = await fetch(`${app.baseUrl}/mcp`, {
      method: "POST",
      headers: signedHeaders(body),
      body: tamperedBody,
    });
    const tamperedPayload = await tampered.json();

    assert.equal(tampered.status, 401);
    assert.deepEqual(tamperedPayload, { error: "invalid_signature" });
  } finally {
    await app.close();
  }
});

test("expired or stale timestamp is rejected", async () => {
  const app = await startTestServer();
  const body = validBody();
  const nowSeconds = Math.floor(Date.now() / 1000);

  try {
    const stale = await fetch(`${app.baseUrl}/mcp`, {
      method: "POST",
      headers: signedHeaders(body, { timestamp: nowSeconds - 301 }),
      body,
    });
    assert.equal(stale.status, 401);
    assert.deepEqual(await stale.json(), { error: "stale_timestamp" });

    const future = await fetch(`${app.baseUrl}/mcp`, {
      method: "POST",
      headers: signedHeaders(body, { timestamp: nowSeconds + 301 }),
      body,
    });
    assert.equal(future.status, 401);
    assert.deepEqual(await future.json(), { error: "stale_timestamp" });
  } finally {
    await app.close();
  }
});

test("valid authenticated request is accepted", async () => {
  const app = await startTestServer();
  const body = validBody();

  try {
    const response = await fetch(`${app.baseUrl}/mcp`, {
      method: "POST",
      headers: signedHeaders(body),
      body,
    });

    assert.equal(response.status, 200);
    const text = await response.text();
    assert.ok(text.includes("describe"));
  } finally {
    await app.close();
  }
});

test("invalid requests fail safely without internal details", async () => {
  const app = await startTestServer();

  try {
    const malformedBody = "{not valid json";
    const malformed = await fetch(`${app.baseUrl}/mcp`, {
      method: "POST",
      headers: signedHeaders(malformedBody),
      body: malformedBody,
    });
    const malformedPayload = await malformed.json();

    assert.equal(malformed.status, 400);
    assert.equal(malformedPayload.error.code, -32700);
    assert.equal(malformedPayload.error.message, "Parse error");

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

    const largeBody = JSON.stringify({ data: "x".repeat(1024 * 1024) });
    const tooLarge = await fetch(`${app.baseUrl}/mcp`, {
      method: "POST",
      headers: signedHeaders(largeBody),
      body: largeBody,
    });
    assert.equal(tooLarge.status, 413);
  } finally {
    await app.close();
  }
});

test("configuration rejects an invalid port", () => {
  assert.throws(
    () => readConfig({ PORT: "not-a-port", REGISTRATION_SECRET: TEST_SECRET }),
    /PORT must be an integer/,
  );
});

test("configuration requires a registration secret", () => {
  assert.throws(
    () => readConfig({ PORT: "3000" }),
    /REGISTRATION_SECRET must be set/,
  );
});

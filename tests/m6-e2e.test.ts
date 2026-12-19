import test from "node:test";
import assert from "node:assert/strict";
import { Anthropic } from "../src/models/anthropic.js";
import { HarnessMcpAdapter } from "../clients/gemini/mcp-client.js";
import { fixture } from "../simulator/products.js";
import { WorldClient } from "../src/core/world-client.js";

test("Anthropic truncation is observable without weakening JSON validation", async () => {
  const provider = new Anthropic("test-key", "configured-model", 32, async (_input, init) => {
    const body = JSON.parse(String(init?.body));
    assert.equal(body.model, "configured-model");
    assert.equal(body.max_tokens, 32);
    return Response.json({
      id: "msg-fixture",
      type: "message",
      role: "assistant",
      stop_reason: "max_tokens",
      content: [{ type: "text", text: '{"rules":[' }],
      usage: { input_tokens: 17, output_tokens: 32 },
    });
  });
  const result = await provider.generate({
    system: "Return JSON",
    input: { task: "fictional" },
    signal: new AbortController().signal,
    timeoutMs: 1000,
  });
  assert.equal(result.output, null);
  assert.equal(result.meta?.outputParse, "truncated");
  assert.equal(result.meta?.stopReason, "max_tokens");
  assert.equal(result.meta?.outputTokens, 32);
});

test("the shared MCP adapter exposes only host-selected tools before and after candidate activation", async () => {
  const outgoing: string[] = [];
  const send: typeof fetch = async (_input, init) => {
    const rpc = JSON.parse(String(init?.body)) as { id: number; method: string };
    outgoing.push(rpc.method);
    assert.ok(new Headers(init?.headers).get("webhook-signature"));
    const result = rpc.method === "initialize"
      ? { protocolVersion: "2025-06-18", capabilities: {}, serverInfo: { name: "fixture", version: "1" } }
      : rpc.method === "tools/list"
        ? { tools: ["describe", "submit_order", "order_status", "deliver"].map((name) => ({ name, inputSchema: { type: "object", properties: {} } })) }
        : { content: [{ type: "text", text: "{}" }] };
    return Response.json({ jsonrpc: "2.0", id: rpc.id, result });
  };
  const adapter = new HarnessMcpAdapter(
    { url: "http://127.0.0.1:48000/mcp", signingSecret: "local-test-secret", send },
  );
  adapter.restrictTools(["describe", "submit_order", "order_status"]);
  assert.deepEqual((await adapter.listTools()).map((tool) => tool.name), ["describe", "submit_order", "order_status"]);
  const deniedDelivery = await adapter.callTool("deliver", {});
  assert.deepEqual(deniedDelivery, { ok: false, error: "Operation not permitted" });
  assert.equal(outgoing.filter((method) => method === "tools/call").length, 0);
  adapter.restrictTools(["describe", "order_status", "deliver"]);
  assert.deepEqual((await adapter.listTools()).map((tool) => tool.name), ["describe", "order_status", "deliver"]);
  assert.deepEqual(await adapter.callTool("submit_order", {}), { ok: false, error: "Operation not permitted" });
  assert.equal(outgoing.filter((method) => method === "tools/call").length, 0);
});

test("library discovery answers are concise and targeted instead of repeating the whole contract", async (t) => {
  const p = await fixture("library");
  t.after(() => p.close());
  const world = new WorldClient(p.order.world.mcp_url, p.order.world.factory_token);
  const person = p.people.find((entry) => entry.role === "Librarian");
  assert.ok(person);
  const questions = [
    "How does stock determine whether a hold or queue is used?",
    "If the same reservation ID arrives twice, or book_hold/queue_join times out or returns ok:false, what should we do? Which idempotency_key do we send, do we retry, and what outcome do we report?",
    "What should happen after a service failure or uncertain response?",
    "What should happen when a request supplies stock below zero?",
  ];
  const answers = await Promise.all(questions.map(async (question) =>
    (await world.askPerson<{ reply: string }>(person.id, question)).reply,
  ));
  assert.match(answers[0]!, /book_hold/);
  assert.match(answers[0]!, /queue_join/);
  assert.match(answers[1]!, /without another mutation/);
  assert.match(answers[2]!, /uncertain/);
  assert.match(answers[3]!, /reject the request before calling book_hold or queue_join/i);
  assert.match(answers[3]!, /do not change inventory, queue, or reservation state/i);
  assert.equal(new Set(answers).size, 4);
  assert.ok(answers.every((answer) => answer.length < 500));
});

import test from "node:test";
import assert from "node:assert/strict";
import { WorldClient } from "../src/core/world-client.js";

function client(reply: (id: number, args: Record<string, unknown>) => unknown) {
  return new WorldClient(
    "http://127.0.0.1",
    "fixture",
    async (_, init) => {
      const req = JSON.parse(String(init!.body));
      const result = reply(req.id, req.params.arguments);
      if (result instanceof Response) return result;
      return Response.json({ jsonrpc: "2.0", id: req.id, result });
    },
    { sleep: async () => {} },
  );
}
test("structured and text envelopes, malformed and permanent failures", async () => {
  assert.deepEqual(
    await client(() => ({ structuredContent: { ok: true, data: { answer: 42 } } })).view(),
    { answer: 42 },
  );
  assert.deepEqual(
    await client(() => ({ content: [{ type: "text", text: '{"answer":42}' }] })).view(),
    { answer: 42 },
  );
  for (const response of [
    { structuredContent: { ok: false, error: { code: "forbidden" } } },
    { isError: true, content: [{ type: "text", text: "bad" }] },
    {},
    { structuredContent: { ok: true, data: null } },
    new Response("bad"),
    new Response("", { status: 403 }),
    Response.json({ jsonrpc: "2.0", id: 1, error: { code: -32602 } }),
  ]) {
    let calls = 0;
    await assert.rejects(
      client(() => {
        calls++;
        return response;
      }).view(),
    );
    assert.equal(calls, 1);
  }
});
test("rate limit, retry-after and lost payment response reuse one key", async () => {
  const keys = new Set(),
    delays: number[] = [];
  let count = 0;
  const c = client((id, args) => {
    count++;
    if (id === 1) return new Response("", { status: 429, headers: { "Retry-After": "1" } });
    keys.add(args.idempotency_key);
    if (id === 2) throw new Error("reply lost after commit");
    return { structuredContent: { ok: true, amount: 172 } };
  });
  await c.call(
    "payments_refund_line",
    { amount: 172, idempotency_key: "k" },
    {
      sleep: async (ms) => {
        delays.push(ms);
      },
    },
  );
  assert.equal(count, 3);
  assert.equal(keys.size, 1);
  assert.equal(delays[0], 1000);
});
test("hung calls cancel, expired work never starts, retries respect budget", async () => {
  let calls = 0;
  const c = new WorldClient("http://127.0.0.1", "fixture", (_, init) => {
    calls++;
    return new Promise(() => {});
  });
  await assert.rejects(c.call("view", {}, { deadline: Date.now() - 1 }));
  assert.equal(calls, 0);
  await assert.rejects(c.call("view", {}, { timeoutMs: 10, attempts: 1 }));
  assert.equal(calls, 1);
  const limited = client(() => new Response("", { status: 503, headers: { "Retry-After": "10" } }));
  await assert.rejects(
    limited.call("view", {}, { deadline: Date.now() + 1000, sleep: async () => assert.fail() }),
    /http_503/,
  );
});

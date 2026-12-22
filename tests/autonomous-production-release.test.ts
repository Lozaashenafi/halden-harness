import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import { createProductionRuntime } from "../src/core/production-runtime.js";
import { fixture } from "../simulator/products.js";

// The reference harness builds an unfamiliar client without a per-client
// operator profile. This test holds the ported path to that behaviour: the
// host derives the executable contracts and the examiner from the discovered
// mold, then releases the examined version to the Factory.
test("an unfamiliar client is built autonomously, examined and released without an operator profile", async (t) => {
  const p = await fixture("library");
  p.order.client_name = "Willow Quay Archive";
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "autonomous-release-"));
  const factoryToken = "fixture-factory-token";
  const appToken = "fixture-app-token";
  const effects: Array<{ name: string; args: Record<string, unknown> }> = [];
  let resetCount = 0;
  let buildComplete: Record<string, unknown> | undefined;
  const serviceTools = Object.entries(p.local.policy.tools).map(([name, capability]) => ({
    name,
    description: "Fictional service capability",
    inputSchema: capability.input,
    outputSchema: capability.output,
  }));
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const request = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    const token = req.headers.authorization?.replace(/^Bearer\s+/, "");
    if (![factoryToken, appToken].includes(token ?? "")) {
      res.writeHead(401).end();
      return;
    }
    const reply = (result: unknown, isError = false) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({
        jsonrpc: "2.0",
        id: request.id,
        result: { structuredContent: result, ...(isError ? { isError: true } : {}) },
      }));
    };
    if (request.method === "tools/list") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({
        jsonrpc: "2.0",
        id: request.id,
        result: { tools: [
          { name: "view", inputSchema: { type: "object", properties: {} } },
          { name: "ask_person", inputSchema: { type: "object", properties: { persona_id: { type: "string" }, question: { type: "string" } } } },
          { name: "practice_reset", inputSchema: { type: "object", properties: {} } },
          { name: "mark_build_complete", inputSchema: { type: "object", properties: { order_id: { type: "string" }, release: { type: "object" } } } },
          { name: "report_change_live", inputSchema: { type: "object", properties: { order_id: { type: "string" }, version: { type: "string" } } } },
          ...serviceTools,
        ] },
      }));
      return;
    }
    const { name, arguments: args } = request.params;
    if (name === "view") {
      reply({
        brief: "A fictional library handles book reservations.",
        client_name: p.order.client_name,
        people: [{ id: "shelf-83", name: "Fictional librarian", role: "Librarian" }],
        virtual_time: p.order.virtual_now,
        phase: "order",
      });
    } else if (name === "ask_person") {
      reply({ persona_id: args.persona_id, reply: "For stock greater than zero call book_hold once; for zero call queue_join once. Reject negative stock before either call." });
    } else if (name === "practice_reset") {
      resetCount++;
      reply({ ok: true });
    } else if (name === "mark_build_complete") {
      buildComplete = structuredClone(args.release);
      reply({ order_id: args.order_id, product_id: args.release.product_id, version: args.release.version, seq: 1, repeat: false });
    } else if (name === "report_change_live") {
      reply({ order_id: args.order_id, version: args.version, seq: 2 });
    } else if (p.local.policy.tools[name]) {
      effects.push({ name, args: structuredClone(args) });
      reply({ ok: true });
    } else {
      reply({ ok: false, error: { code: "unknown_tool" } }, true);
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const endpoint = `http://127.0.0.1:${address.port}/mcp`;
  p.order.world.mcp_url = endpoint;
  p.order.world.factory_token = factoryToken;
  p.order.world.app_token = appToken;

  // Derived contracts carry no trusted business key, so the planner must not
  // declare one. The scripted fixture plan always does; drop it here.
  const generate = p.provider.generate.bind(p.provider);
  const provider = {
    ...p.provider,
    generate: async (request: Parameters<typeof generate>[0]) => {
      const result = await generate(request);
      const output = result.output as { flows?: Array<Record<string, unknown>> } | null;
      if (request.input.stage === "implement" && output?.flows)
        for (const flow of output.flows) delete flow.dedupe;
      return result;
    },
  } as typeof p.provider;

  const runtime = createProductionRuntime({
    storageDir: dir,
    autonomousBuild: true,
    requireTrustedProfile: true,
    factoryRelease: true,
    discovery: { provider },
    allowInsecureLocalWorld: true,
  });
  t.after(async () => {
    await runtime.shutdown();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    p.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  assert.equal(runtime.orderManager.submitOrder(p.order).accepted, true);
  await runtime.active()!.orders.waitForIdle();
  const status = runtime.orderManager.getOrderStatus(p.order.order_id);
  assert.equal(status?.state, "live", status?.note);
  assert.equal(status?.release, "1.0.0");
  assert.equal(resetCount, 1);
  assert.deepEqual(buildComplete, {
    product_id: p.order.product_id ?? p.order.order_id,
    version: "1.0.0",
    notes: "Validated executable application; local development verification and configured local holdout passed. External independent examination and hosting are not claimed.",
  });

  const delivery = {
    product_id: p.order.product_id ?? p.order.order_id,
    request_id: "autonomous-reservation",
    kind: "copy.request",
    virtual_now: p.order.virtual_now,
    payload: { isbn: "ISBN-AUTO-1", reservation: "RES-AUTO-1", stock: 2 },
  };
  const first = await runtime.deliveryManager.deliver(delivery);
  assert.equal(first.status, "handled");
  assert.equal(effects.filter((effect) => effect.name === "book_hold").length, 1);
});

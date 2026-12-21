import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import { createProductionRuntime } from "../src/core/production-runtime.js";
import { fixture } from "../simulator/products.js";
import { holdouts } from "../simulator/holdouts.js";
import { WorldClient } from "../src/core/world-client.js";
import { MoldStore } from "../src/mold/store.js";
import { ConversationStore } from "../src/discovery/conversation-store.js";

test("trusted generic candidate for an unfamiliar synthetic client is examined, released and executed", async (t) => {
  const p = await fixture("library");
  p.order.client_name = "Willow Quay Archive";
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "generic-factory-release-"));
  const factoryToken = "fixture-factory-token";
  const appToken = "fixture-app-token";
  const effects: Array<{ name: string; args: Record<string, unknown> }> = [];
  let resetCount = 0;
  let buildComplete: Record<string, unknown> | undefined;
  const serviceTools = Object.entries(p.local.policy.tools).map(([name, capability]) => ({
    name,
    description: "Trusted fictional service capability",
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
      reply({ persona_id: args.persona_id, reply: "For stock greater than zero call book_hold once; for zero call queue_join once. Reject negative stock before either call. A repeated reservation ID replays its stored result without another mutation." });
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
  p.local.endpoint = new URL(endpoint).href;
  p.order.world.mcp_url = endpoint;
  p.order.world.factory_token = factoryToken;
  p.order.world.app_token = appToken;
  const runtime = createProductionRuntime({
    storageDir: dir,
    local: p.local,
    examination: holdouts("library"),
    factoryRelease: true,
    discovery: { provider: p.provider },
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
  assert.equal(runtime.active()!.implementation().artifacts.active(), "1.0.0");

  const delivery = {
    product_id: p.order.product_id ?? p.order.order_id,
    request_id: "release-e2e-reservation",
    kind: "copy.request",
    virtual_now: p.order.virtual_now,
    payload: { isbn: "ISBN-NEW-42", reservation: "RES-NEW-42", stock: 2 },
  };
  const first = await runtime.deliveryManager.deliver(delivery);
  const replay = await runtime.deliveryManager.deliver(delivery);
  assert.equal(first.status, "handled");
  assert.deepEqual(replay, first);
  assert.equal(effects.filter((effect) => effect.name === "book_hold").length, 1);
  assert.equal(effects[0]?.args.isbn, "ISBN-NEW-42");
  assert.equal(runtime.active()!.implementation().engine.db.jobs !== undefined, true);
});

test("explicit discovery-only mode saves an unfamiliar client's evidence and mold, then blocks all build/release work", async (t) => {
  const p = await fixture("library");
  p.order.client_name = "Fictional Cedar Archive";
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "generic-discovery-only-"));
  const runtime = createProductionRuntime({
    storageDir: dir,
    discovery: { provider: p.provider },
    requireTrustedProfile: true,
    allowDiscoveryOnlyWithoutProfile: true,
    allowInsecureLocalWorld: true,
  });
  t.after(async () => {
    await runtime.shutdown();
    p.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  assert.equal(runtime.orderManager.submitOrder(p.order).accepted, true);
  await runtime.active()!.orders.waitForIdle();
  const status = runtime.orderManager.getOrderStatus(p.order.order_id);
  assert.equal(status?.state, "failed");
  assert.match(status?.note ?? "", /Discovery-only mode completed/);

  const runDir = runtime.active()!.dir;
  const mold = new MoldStore(runDir, p.order).history().find((item) => item.orderId === p.order.order_id);
  assert.ok(mold?.completeness.ready);
  assert.ok(new ConversationStore(runDir, p.order).data.records.some((record) => record.answer));
  assert.ok(p.calls.includes("ask_person"));
  assert.equal(p.calls.includes("practice_reset"), false);
  assert.equal(p.calls.includes("mark_build_complete"), false);
  assert.equal(p.calls.includes("report_change_live"), false);
  assert.equal(runtime.active()!.orders.canServe(p.order.product_id ?? p.order.order_id), false);
});

test("generic change reports live before switching the executable version", async (t) => {
  const p = await fixture("plant");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "generic-factory-change-"));
  const personaWorld = p.order.world.mcp_url;
  const factoryToken = p.order.world.factory_token;
  const appToken = p.order.world.app_token;
  const personaClient = new WorldClient(personaWorld, factoryToken);
  const serviceTools = Object.entries(p.local.policy.tools).map(([name, capability]) => ({
    name,
    description: "Trusted fictional service capability",
    inputSchema: capability.input,
    outputSchema: capability.output,
  }));
  let runtime!: ReturnType<typeof createProductionRuntime>;
  let activeDuringChange: string | null = null;
  let changeReports = 0;
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const request = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (![factoryToken, appToken].includes(req.headers.authorization?.replace(/^Bearer\s+/, "") ?? "")) {
      res.writeHead(401).end();
      return;
    }
    const reply = (result: unknown) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ jsonrpc: "2.0", id: request.id, result: { structuredContent: result } }));
    };
    if (request.method === "tools/list") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ jsonrpc: "2.0", id: request.id, result: { tools: [
        { name: "view", inputSchema: { type: "object", properties: {} } },
        { name: "ask_person", inputSchema: { type: "object", properties: { persona_id: { type: "string" }, question: { type: "string" } } } },
        { name: "practice_reset", inputSchema: { type: "object", properties: {} } },
        { name: "mark_build_complete", inputSchema: { type: "object", properties: { order_id: { type: "string" }, release: { type: "object" } } } },
        { name: "report_change_live", inputSchema: { type: "object", properties: { order_id: { type: "string" }, version: { type: "string" } } } },
        ...serviceTools,
      ] } }));
      return;
    }
    const { name, arguments: args } = request.params;
    if (name === "view") reply(await personaClient.view());
    else if (name === "ask_person") reply(await personaClient.askPerson(args.persona_id, args.question));
    else if (name === "practice_reset") reply({ ok: true });
    else if (name === "mark_build_complete") reply({ order_id: args.order_id, product_id: args.release.product_id, version: args.release.version });
    else if (name === "report_change_live") {
      activeDuringChange = runtime.active()?.implementation().artifacts.active() ?? null;
      changeReports++;
      reply({ order_id: args.order_id, version: args.version, seq: changeReports + 1 });
    } else if (p.local.policy.tools[name]) {
      const cap = p.local.policy.tools[name]!;
      reply(cap.mode === "approval" ? { ok: true, approval_id: "fixture-approval" } : { ok: true });
    } else reply({ ok: false, error: { code: "unknown_tool" } });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const endpoint = `http://127.0.0.1:${address.port}/mcp`;
  p.local.endpoint = new URL(endpoint).href;
  p.order.world.mcp_url = endpoint;
  p.change.world.mcp_url = endpoint;
  runtime = createProductionRuntime({
    storageDir: dir,
    local: p.local,
    examination: holdouts("maintenance"),
    factoryRelease: true,
    discovery: { provider: p.provider },
    allowInsecureLocalWorld: true,
  });
  t.after(async () => {
    await runtime.shutdown();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    p.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  // Factory sends a change immediately after the root order, before its
  // discovery/build/examination/release pipeline can finish.
  const rootAck = runtime.orderManager.submitOrder(p.order);
  const changeAck = runtime.orderManager.submitOrder(p.change);
  const productId = p.order.product_id ?? p.order.order_id;
  assert.deepEqual(rootAck, { accepted: true, product_id: productId });
  assert.deepEqual(changeAck, { accepted: true, product_id: productId });
  assert.equal(runtime.orderManager.getOrderStatus(p.change.order_id)?.state, "queued");
  await runtime.active()!.orders.waitForIdle();
  assert.equal(runtime.orderManager.getOrderStatus(p.order.order_id)?.state, "live");

  assert.equal(runtime.orderManager.getOrderStatus(p.change.order_id)?.state, "live");
  assert.equal(runtime.orderManager.getOrderStatus(p.change.order_id)?.release, "2.0.0");
  assert.equal(changeReports, 1);
  assert.equal(activeDuringChange, "1.0.0");
  assert.equal(runtime.active()!.implementation().artifacts.active(), "2.0.0");
  const revision = await runtime.examineLocal("2.0.0");
  assert.equal(revision.assessment.passed, true);
  assert.equal(revision.assessment.safetyFailure, false);

  // The same contract check order IDs replay their original acknowledgment
  // even after the active version has advanced, and after process restart.
  assert.deepEqual(runtime.orderManager.submitOrder(p.change), changeAck);
  await runtime.shutdown();
  runtime = createProductionRuntime({
    storageDir: dir,
    local: p.local,
    examination: holdouts("maintenance"),
    factoryRelease: true,
    discovery: { provider: p.provider },
    allowInsecureLocalWorld: true,
  });
  assert.deepEqual(runtime.orderManager.submitOrder(p.order), rootAck);
  assert.deepEqual(runtime.orderManager.submitOrder(p.change), changeAck);
  assert.equal(runtime.orderManager.getOrderStatus(p.change.order_id)?.state, "live");
});

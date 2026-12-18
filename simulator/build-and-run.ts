import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import assert from "node:assert/strict";
import { fixture, event, reservation } from "./products.js";
import { createProductionRuntime } from "../src/core/production-runtime.js";
import { hash, write } from "../src/discovery/conversation-store.js";

const target = process.argv[2] ?? fs.mkdtempSync(path.join(os.tmpdir(), "m3-example-"));
if (process.argv[2]) fs.mkdirSync(target);
for (const name of ["plant14", "plant28", "library"]) {
  const library = name === "library";
  const p = await fixture(library ? "library" : "plant", name === "plant28" ? 28 : 14);
  const storageDir = fs.mkdtempSync(path.join(os.tmpdir(), "m3-demo-"));
  const runtime = createProductionRuntime({
    storageDir,
    local: p.local,
    discovery: { provider: p.provider },
  });
  try {
    for (const order of name === "plant14" ? [p.order, p.change] : [p.order]) {
      assert.ok(runtime.orderManager.submitOrder(order).accepted);
      const ctx = runtime.active()!;
      await ctx.orders.waitForIdle();
      const status = runtime.orderManager.getOrderStatus(order.order_id)!;
      assert.match(status.note!, /Locally verified/);
      const { artifacts, engine } = ctx.implementation();
      const v = order.kind === "change" ? "2.0.0" : "1.0.0";
      const { m } = artifacts.load(v);
      assert.equal(artifacts.active(), m.parent);
      runtime.activateLocal(v, m.parent);
      const dir = path.join(target, name, v);
      fs.cpSync(artifacts.folder(v), dir, { recursive: true });
      write(path.join(dir, "mold.json"), m);
      write(path.join(dir, "evidence.json"), m.evidence);
      const start = p.effects.length;
      const first = library ? reservation("R", 2) : event("A" + v);
      const second = library ? reservation("Q", 0) : event("B" + v, true);
      const deliver = runtime.deliveryManager.deliver;
      const results = [await deliver(first), await deliver(second)];
      assert.deepEqual(await deliver(first), results[0]);
      const due = engine.db.subjects[hash("A" + v)]?.due;
      assert.deepEqual(
        results.map((r) => r.status),
        library ? ["handled", "handled"] : ["handled", "deferred"],
      );
      const sample = {
        inputs: [first, second],
        results,
        due: typeof due === "number" ? new Date(due).toISOString() : undefined,
        actions: p.effects.slice(start).map(([n]) => n),
      };
      write(path.join(dir, "results.json"), sample);
      console.log(name, v, sample);
    }
  } finally {
    await runtime.shutdown();
    p.close();
    fs.rmSync(storageDir, { recursive: true, force: true });
  }
}
console.log("Synthetic examples", target);

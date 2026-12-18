import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { loadApplication } from "./application.js";
import { hash } from "../discovery/conversation-store.js";
import type { DeliverInput } from "../types/delivery.js";

test("standalone development scenario", async () => {
  const app = loadApplication(process.cwd(), process.env.PACKAGE_VERIFY_STAGING === "1");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "product-smoke-"));
  const file = path.join(dir, "store.json");
  const calls: string[] = [];
  const seen = new Set<unknown>();
  const open = () =>
    app.create(
      file,
      async (tool, args) => {
        assert.ok(!seen.has(args.idempotency_key), "confirmed call dispatched twice");
        seen.add(args.idempotency_key);
        calls.push(tool);
        return tool === "safety_request"
          ? { ok: true, approval_id: "smoke-clearance" }
          : { ok: true };
      },
      () => true,
    );
  const now = "2026-01-02T12:00:00Z";
  const delivery = (
    request_id: string,
    kind: string,
    payload: unknown,
    virtual_now = now,
  ): DeliverInput => ({ product_id: app.binding.product, request_id, kind, virtual_now, payload });
  let engine = open();
  const send = (input: DeliverInput) => engine.deliver(app.binding.version, input);
  try {
    switch (app.policy.guardId) {
      case "library-stock-v1": {
        const b = delivery("book-1", "copy.request", {
          isbn: "public-demo-book",
          reservation: "public-hold",
          stock: 1,
        });
        assert.equal((await send(b)).summary, "Held");
        engine = open();
        assert.equal(engine.db.subjects[hash("public-demo-book")]?.remaining, 0);
        assert.equal((await send(b)).summary, "Held");
        assert.equal(
          (
            await send(
              delivery("book-2", "copy.request", {
                isbn: "public-demo-book",
                reservation: "public-queue",
                stock: 0,
              }),
            )
          ).summary,
          "Queued",
        );
        assert.deepEqual(calls, ["book_hold", "queue_join"]);
        break;
      }
      case "plant-lockout-v1": {
        const { days } = JSON.parse(fs.readFileSync("application/smoke.json", "utf8"));
        assert.ok(Number.isInteger(days) && days > 0);
        assert.equal(
          (
            await send(
              delivery("routine", "machine.fault", {
                asset: "public-motor",
                fault_id: "routine",
                hazard: false,
              }),
            )
          ).status,
          "handled",
        );
        engine = open();
        const due = Date.parse(now) + days * 86400000;
        assert.equal(engine.db.subjects[hash("public-motor")]?.due, due);
        const tick = (id: string, at: number) =>
          delivery(
            id,
            "schedule.inspect",
            { asset: "public-motor", tick: id },
            new Date(at).toISOString(),
          );
        assert.equal((await send(tick("early", due - 1))).status, "rejected");
        assert.equal((await send(tick("ready", due))).status, "handled");
        const hazard = delivery("hazard", "machine.fault", {
          asset: "public-gantry",
          fault_id: "hazard",
          hazard: true,
        });
        const pending = await send(hazard);
        assert.equal(pending.status, "deferred");
        assert.deepEqual(calls, [
          "plant_assign",
          "inspect_asset",
          "plant_lock",
          "safety_notify",
          "safety_request",
        ]);
        engine = open();
        const approval = {
          run: app.binding.run,
          product: app.binding.product,
          version: app.binding.version,
          delivery: "hazard",
          subject: "public-gantry",
          action: "cleared_dispatch",
          approval_id: "smoke-clearance",
          by: "officer",
          decision: "approved",
        };
        await assert.rejects(engine.decide({ ...approval, subject: "different" }));
        assert.equal(calls.length, 5);
        await engine.decide(approval);
        assert.deepEqual(await engine.decide(approval), { ok: true, duplicate: true });
        assert.deepEqual(await send(hazard), pending);
        assert.deepEqual(calls.slice(5), ["cleared_dispatch"]);
        break;
      }
      case "calendar-owner-v2": {
        const p = {
          slot: "2026-01-03T12:00:00Z",
          customer: "public-owner",
          appointment: "public-visit",
          event: "book",
        };
        assert.equal((await send(delivery("visit", "slot.book", p))).status, "handled");
        engine = open();
        assert.equal(
          (await send(delivery("clash", "slot.book", { ...p, event: "clash" }))).status,
          "rejected",
        );
        assert.equal(
          (
            await send(
              delivery("alias", "slot.book", {
                ...p,
                event: "alias",
                slot: "2026-01-03T13:00:00+01:00",
              }),
            )
          ).status,
          "rejected",
        );
        assert.equal(
          (
            await send(
              delivery("foreign", "slot.cancel", { ...p, customer: "elsewhere", event: "foreign" }),
            )
          ).status,
          "rejected",
        );
        assert.equal(
          (await send(delivery("cancel", "slot.cancel", { ...p, event: "cancel" }))).summary,
          "Cancelled",
        );
        assert.deepEqual(calls, ["calendar_book", "calendar_cancel"]);
        break;
      }
      default:
        throw Error("Public smoke fixture unavailable");
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

import fs from "node:fs";
import path from "node:path";
import { hash, scope, write } from "../discovery/conversation-store.js";
import type { OrderInput } from "../types/order.js";
import { artifact, type Mold } from "./schema.js";
import { validate } from "./compiler.js";

export class MoldStore {
  readonly dir: string;
  private ids;
  constructor(dir: string, order: OrderInput) {
    this.ids = scope(order);
    this.dir = path.join(dir, "products", hash(this.ids.runId), hash(this.ids.productId), "molds");
  }
  history() {
    if (!fs.existsSync(this.dir)) return [];
    const orders = new Set<string>();
    let accepted: string | undefined;
    return fs
      .readdirSync(this.dir)
      .filter((n) => n.endsWith(".json"))
      .sort((a, b) => parseInt(a) - parseInt(b))
      .map((name, i) => {
        const a = artifact.parse(JSON.parse(fs.readFileSync(path.join(this.dir, name), "utf8")));
        const m = validate(a.mold);
        if (
          hash(JSON.stringify(m)) !== a.fingerprint ||
          name !== m.version + ".json" ||
          m.version !== i + 1 + ".0.0" ||
          m.runId !== this.ids.runId ||
          m.productId !== this.ids.productId
        )
          throw Error("Invalid mold history");
        if (orders.has(m.orderId) || m.parent !== (accepted ?? null))
          throw Error("Invalid revision lineage");
        orders.add(m.orderId);
        if (m.disposition === "accepted") accepted = m.version;
        return m;
      });
  }
  finalize(value: Mold) {
    const m = validate(value);
    const history = this.history();
    if (
      m.parent !== (history.find((h) => h.disposition === "accepted")?.version ?? null) ||
      m.orderId !== this.ids.orderId ||
      m.runId !== this.ids.runId ||
      m.productId !== this.ids.productId ||
      history.some((h) => h.orderId === m.orderId) ||
      m.version !== history.length + 1 + ".0.0"
    )
      throw Error("Invalid revision");
    write(
      path.join(this.dir, m.version + ".json"),
      { mold: m, fingerprint: hash(JSON.stringify(m)) },
      true,
    );
    return m;
  }
}

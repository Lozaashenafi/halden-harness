import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { plant, scripted } from "./maintenance.js";
import { WorldClient } from "../src/core/world-client.js";
import { discoverAndCompile } from "../src/discovery/engine.js";
import { ConversationStore } from "../src/discovery/conversation-store.js";
import { MoldStore } from "../src/mold/store.js";

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "maintenance-"));
  const fixture = await plant();
  try {
    const world = new WorldClient(fixture.order.world.mcp_url, fixture.order.world.factory_token);
    const dest = process.argv[2] ?? path.join(dir, "example");
    fs.mkdirSync(dest, { recursive: true });
    for (const order of [fixture.order, fixture.change]) {
      const m = await discoverAndCompile(order, dir, world, { provider: scripted });
      const source = new MoldStore(dir, order);
      fs.copyFileSync(
        path.join(source.dir, m.version + ".json"),
        path.join(dest, m.version + ".json"),
        fs.constants.COPYFILE_EXCL,
      );
      fs.copyFileSync(
        new ConversationStore(dir, order).file,
        path.join(dest, order.order_id + ".json"),
        fs.constants.COPYFILE_EXCL,
      );
      console.log("Scripted maintenance fixture", m.version, m.disposition, dest);
    }
  } finally {
    fixture.close();
  }
}
main().catch(() => {
  console.error("Example failed. Use a fresh output directory.");
  process.exitCode = 1;
});

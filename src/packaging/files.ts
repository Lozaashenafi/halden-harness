import fs from "node:fs";
import path from "node:path";
import { hash } from "../discovery/conversation-store.js";

export const sources = [
  "auth.ts",
  "contract/tools.ts",
  "types/order.ts",
  "types/delivery.ts",
  "core/world-client.ts",
  "execution/engine.ts",
  "implementation/schema.ts",
  "mold/schema.ts",
  "mold/compiler.ts",
  "discovery/conflicts.ts",
  "discovery/conversation-store.ts",
  "models/provider.ts",
  "models/budget.ts",
  "standalone/application.ts",
  "standalone/server.ts",
  "standalone/main.ts",
  "standalone/guards.ts",
  "standalone/smoke.ts",
] as const;
export const assets = [
  "package.json",
  "package-lock.json",
  "tsconfig.json",
  "README.md",
  ".gitignore",
  ".env.example",
  "application/binding.json",
  "application/runtime.json",
  "application/service-contracts.json",
  "application/executable-plan.json",
  "application/smoke.json",
  "verification/public-evidence.json",
  ...sources.map((file) => "src/" + file),
].sort();
export const manifestFile = "application/manifest.json";
const patterns = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-ant-[A-Za-z0-9_-]{20,}|sk-[A-Za-z0-9_-]{20,}|AIza[0-9A-Za-z_-]{20,}|whsec_[A-Za-z0-9+/=_-]{16,}|AKIA[A-Z0-9]{16})\b/,
  /https?:\/\/[^\s/"']+:[^\s/"']+@/,
];
export function scan(root: string, known: readonly string[], manifest = true, git = false) {
  if (fs.realpathSync(root) !== path.resolve(root)) throw Error("Unsafe package root");
  const expected = new Set(manifest ? [...assets, manifestFile] : assets);
  const inventory: Record<string, string> = {};
  const dirs = new Set<string>();
  for (const file of expected)
    for (let dir = path.posix.dirname(file); dir !== "."; dir = path.posix.dirname(dir))
      dirs.add(dir);
  function walk(relative: string) {
    for (const entry of fs.readdirSync(path.join(root, relative))) {
      const name = relative ? relative + "/" + entry : entry;
      if (git && name === ".git") continue;
      const file = path.join(root, name),
        stat = fs.lstatSync(file);
      if (stat.isDirectory() && dirs.has(name)) {
        walk(name);
        continue;
      }
      if (!expected.delete(name) || !stat.isFile() || stat.nlink !== 1 || stat.size > 512 * 1024)
        throw Error("Unexpected or unsafe package entry");
      const data = fs.readFileSync(file);
      const text = data.toString("utf8");
      if (
        !Buffer.from(text).equals(data) ||
        text.includes("\0") ||
        patterns.some((re) => re.test(text)) ||
        known.some((secret) => secret.length > 0 && text.includes(secret))
      )
        throw Error("Package secret or unsafe content detected");
      inventory[name] = hash(text);
    }
  }
  walk("");
  if (expected.size) throw Error("Package inventory incomplete");
  return Object.fromEntries(Object.entries(inventory).sort(([a], [b]) => a.localeCompare(b)));
}

import http from "node:http";
import path from "node:path";
import { z } from "zod";
import { checkWebhookSignature, decodeSigningSecret } from "../auth.js";
import { hash } from "../discovery/conversation-store.js";
import { WorldClient } from "../core/world-client.js";
import { loadApplication } from "./application.js";

export function applicationServer(root: string, env: NodeJS.ProcessEnv) {
  const app = loadApplication(root);
  const mode = z.enum(["local", "operator"]).parse(env.PRODUCT_ENV ?? "local");
  const endpoint = new URL(z.string().min(1).parse(env.PRODUCT_SERVICE_URL));
  const loopback = ["127.0.0.1", "[::1]"].includes(endpoint.hostname);
  if (
    endpoint.username ||
    endpoint.password ||
    endpoint.search ||
    endpoint.hash ||
    (mode === "local" ? !loopback || endpoint.protocol !== "http:" : endpoint.protocol !== "https:")
  )
    throw Error("Service endpoint forbidden");
  const token = z.string().trim().min(1).parse(env.PRODUCT_APP_TOKEN);
  const signingSecret = z.string().min(1).parse(env.PRODUCT_CALLBACK_SECRET);
  if (decodeSigningSecret(signingSecret).length < 16)
    throw Error("Invalid callback signing secret");
  const expires = Date.parse(z.iso.datetime().parse(env.PRODUCT_EXPIRES_AT));
  if (expires > Date.parse(app.binding.expires) || expires <= Date.now())
    throw Error("Invalid runtime expiration");
  if (env.PRODUCT_ID?.trim() && env.PRODUCT_ID !== app.binding.product)
    throw Error("Product identity mismatch");
  const stateDir = z.string().trim().min(1).parse(env.PRODUCT_STATE_DIR);
  const client = new WorldClient(endpoint.href, token);
  const engine = app.create(
    path.join(
      stateDir,
      hash(app.binding.run),
      hash(app.binding.product),
      app.binding.version,
      "application.json",
    ),
    (name, args) => client.call(name, args, { attempts: 1, timeoutMs: 3000 }),
    () => Date.now() < expires,
  );
  const host = env.PRODUCT_HOST ?? "127.0.0.1";
  const port = z.coerce
    .number()
    .int()
    .min(0)
    .max(65535)
    .parse(env.PRODUCT_PORT ?? "8080");
  if (mode === "local" && !["127.0.0.1", "::1"].includes(host)) throw Error("Local bind required");
  const server = http.createServer({ requestTimeout: 10000 }, async (req, res) => {
    const send = (status: number, value: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(value));
    };
    if (req.method === "GET" && req.url === "/health")
      return send(200, { product: app.binding.product, version: app.binding.version });
    if (req.method !== "POST" || !["/deliver", "/webhooks"].includes(req.url ?? ""))
      return send(404, { ok: false });
    try {
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 32768) return send(413, { ok: false });
        chunks.push(chunk);
      }
      const bytes = Buffer.concat(chunks);
      if (checkWebhookSignature(req.headers, bytes, { signingSecret, maxSignatureAgeSeconds: 300 }))
        return send(401, { ok: false });
      const body = JSON.parse(bytes.toString("utf8"));
      if (req.url === "/deliver") return send(200, await engine.deliver(app.binding.version, body));
      if (!app.policy.approvalEvent || body.type !== app.policy.approvalEvent)
        return send(400, { ok: false });
      return send(200, await engine.decide(body.data));
    } catch {
      return send(409, { ok: false });
    }
  });
  return { server, host, port };
}

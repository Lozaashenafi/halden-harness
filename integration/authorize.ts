import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import { createPrivateKey, randomBytes, sign } from "node:crypto";
import { claims, signingBytes } from "../src/publishing/authorization.js";
import { hash } from "../src/discovery/conversation-store.js";
import { integrationDirs, libraryFixture, openLibraryRuntime, sanitize } from "./common.js";

export async function authorizePublication(env: NodeJS.ProcessEnv = process.env) {
  const { latestFile, dataDir } = integrationDirs(env);
  if (!fs.existsSync(latestFile)) throw Error("No packaged real-model candidate is recorded.");
  const latest = JSON.parse(fs.readFileSync(latestFile, "utf8")) as {
    storageDir: string;
    runId: string;
    product: string;
    version: string;
    packageFingerprint: string;
  };
  const owner = env.GITHUB_OWNER?.trim() ?? "";
  const repository = env.GITHUB_REPOSITORY?.trim() ?? "";
  const visibility = env.GITHUB_VISIBILITY?.trim() || "private";
  const branch = env.GITHUB_BRANCH?.trim() || "main";
  const destination = owner + "/" + repository;
  if (!env.PUBLISH_APPROVE_DESTINATION || env.PUBLISH_APPROVE_DESTINATION !== destination)
    throw Error(
      "Set PUBLISH_APPROVE_DESTINATION to the exact approved destination " + destination
    );
  const issuer = env.PUBLISH_ISSUER?.trim();
  if (!issuer) throw Error("PUBLISH_ISSUER is required");
  const keyFile = env.PUBLISH_PRIVATE_KEY_FILE?.trim();
  if (!keyFile) throw Error("PUBLISH_PRIVATE_KEY_FILE is required");
  const key = createPrivateKey(fs.readFileSync(keyFile, "utf8"));

  // Re-verify the exact package and examination eligibility from trusted storage.
  const p = await libraryFixture(env);
  const runtime = openLibraryRuntime(latest.storageDir, { local: p.local, provider: p.provider });
  let pkgFingerprint: string;
  try {
    const pkg = runtime.verifyPackage(latest.version);
    pkgFingerprint = pkg.manifest.fingerprint;
  } finally {
    await runtime.shutdown();
    p.close();
  }
  if (pkgFingerprint !== latest.packageFingerprint)
    throw Error("Packaged candidate changed since the integration run");

  const value = claims.parse({
    schema: 1,
    issuer,
    nonce: randomBytes(24).toString("base64url"),
    run: latest.runId,
    product: latest.product,
    version: latest.version,
    packageFingerprint: pkgFingerprint,
    owner,
    repository,
    visibility,
    branch,
    previous: null,
    actions: ["create", "push"],
    expires: new Date(Date.now() + 15 * 60 * 1000).toISOString(),
  });
  const signature = sign(null, signingBytes("publish", value), key).toString("base64url");
  const file =
    env.PUBLISH_AUTHORIZATION_FILE?.trim() ||
    path.join(dataDir, "publish-authorization.json");
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(
    file,
    JSON.stringify(sanitize({ value, signature }, env), null, 2) + "\n",
    { mode: 0o600 },
  );
  return {
    authorizationFile: file,
    nonce: value.nonce,
    destination,
    visibility,
    branch,
    packageFingerprint: pkgFingerprint,
    authorizationFingerprint: hash(signingBytes("publish", value).toString()),
    expires: value.expires,
  };
}

if (process.argv[1]?.endsWith("authorize.ts")) {
  authorizePublication()
    .then((result) => console.log(JSON.stringify(result, null, 2)))
    .catch((error) => {
      console.error(error instanceof Error ? error.message : "Authorization failed");
      process.exitCode = 1;
    });
}

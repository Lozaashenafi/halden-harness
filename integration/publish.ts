import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import { createPrivateKey, createPublicKey } from "node:crypto";
import { claims } from "../src/publishing/authorization.js";
import {
  realPublishingConfig,
  realPublishingSettings,
  validateRealPublishingSettings,
  verifyRealGitHubIdentity,
} from "../src/publishing/real-github.js";
import { integrationDirs, libraryFixture, openLibraryRuntime } from "./common.js";

export async function publishIntegration(
  env: NodeJS.ProcessEnv = process.env,
  observer?: { onGitHubRequest?: (method: string, route: string) => void },
) {
  const settings = realPublishingSettings(env);
  if (!settings.enabled) {
    return {
      skipped: true,
      reason: "Real GitHub publishing is disabled. Set GITHUB_PUBLISH_ENABLED=true only after every safety gate passes.",
      externalOperations: 0,
    };
  }
  validateRealPublishingSettings(settings);
  const destination = settings.owner + "/" + settings.repository;
  if (!env.PUBLISH_APPROVE_DESTINATION || env.PUBLISH_APPROVE_DESTINATION !== destination)
    throw Error(
      "Set PUBLISH_APPROVE_DESTINATION to the exact approved destination " + destination
    );
  const { latestFile, dataDir } = integrationDirs(env);
  if (!fs.existsSync(latestFile)) throw Error("No packaged real-model candidate is recorded.");
  const latest = JSON.parse(fs.readFileSync(latestFile, "utf8")) as {
    storageDir: string;
    runId: string;
    product: string;
    version: string;
    packageFingerprint: string;
  };
  if (!env.PUBLISH_APPROVE_PACKAGE || env.PUBLISH_APPROVE_PACKAGE !== latest.packageFingerprint)
    throw Error("Set PUBLISH_APPROVE_PACKAGE to the exact approved package fingerprint");
  const authFile =
    env.PUBLISH_AUTHORIZATION_FILE?.trim() ||
    path.join(dataDir, "publish-authorization.json");
  if (!fs.existsSync(authFile)) throw Error("Signed publication authorization file is missing.");
  const signed = JSON.parse(fs.readFileSync(authFile, "utf8"));
  const a = claims.parse(signed?.value);
  if (
    a.owner !== settings.owner ||
    a.repository !== settings.repository ||
    a.visibility !== settings.visibility ||
    a.branch !== settings.branch ||
    a.run !== latest.runId ||
    a.product !== latest.product ||
    a.version !== latest.version ||
    a.packageFingerprint !== latest.packageFingerprint ||
    a.previous !== null ||
    a.actions[0] !== "create"
  )
    throw Error("Publication authorization does not bind the approved package and destination");
  const issuer = env.PUBLISH_ISSUER?.trim();
  const keyFile = env.PUBLISH_PRIVATE_KEY_FILE?.trim();
  if (!issuer || !keyFile) throw Error("PUBLISH_ISSUER and PUBLISH_PRIVATE_KEY_FILE are required");
  const publicKey = createPublicKey(createPrivateKey(fs.readFileSync(keyFile, "utf8")));
  let githubApiRequests = 0;
  const countedFetch: typeof fetch = async (input, init) => {
    const url = input instanceof URL ? input : new URL(typeof input === "string" ? input : input.url);
    const method = (init?.method ?? "GET").toUpperCase();
    githubApiRequests++;
    observer?.onGitHubRequest?.(method, url.pathname);
    return fetch(input, init);
  };

  const p = await libraryFixture(env);
  const runtime = openLibraryRuntime(latest.storageDir, { local: p.local, provider: p.provider });
  try {
    // Re-verifies examination, eligibility, coverage obligations, package inventory,
    // fingerprints and secret scanning before any GitHub request.
    const pkg = runtime.verifyPackage(latest.version);
    if (pkg.manifest.fingerprint !== latest.packageFingerprint)
      throw Error("Approved package fingerprint changed");
    const config = await realPublishingConfig({
      env,
      authority: {
        issuer,
        key: publicKey,
        owners: [settings.owner],
        public: false,
      },
      send: countedFetch,
      commitName: env.GIT_COMMIT_NAME?.trim() || "Release Operator",
      commitEmail: env.GIT_COMMIT_EMAIL?.trim() || "release@example.invalid",
    });
    if (!config.repositories?.includes(settings.repository))
      throw Error("Repository destination is not authorized");
    // Read-only identity check before any mutation.
    const login = await verifyRealGitHubIdentity(config, settings.owner, settings.ownerType);
    const publisher = runtime.publication(config);
    const job = publisher.authorize(signed);
    const result = await publisher.publish(job.id);
    return {
      skipped: false,
      authenticatedAccount: login,
      destination,
      visibility: settings.visibility,
      branch: settings.branch,
      packageFingerprint: pkg.manifest.fingerprint,
      githubApiRequests,
      publication: result,
    };
  } finally {
    await runtime.shutdown();
    p.close();
  }
}

/** Read-only authentication preflight. Never creates/adopts a repository. */
export async function verifyPublishingAccount(
  env: NodeJS.ProcessEnv = process.env,
  expectedDestination = "Lozaashenafi/harness-library-e2e-test",
) {
  const settings = realPublishingSettings(env);
  validateRealPublishingSettings(settings);
  if (!settings.enabled) throw Error("Real GitHub publishing must be explicitly enabled for this integration");
  if (`${settings.owner}/${settings.repository}` !== expectedDestination || settings.visibility !== "private")
    throw Error("GitHub preflight destination does not match the expected private integration target");
  const issuer = env.PUBLISH_ISSUER?.trim();
  const keyFile = env.PUBLISH_PRIVATE_KEY_FILE?.trim();
  if (!issuer || !keyFile) throw Error("Publishing authorization signer is unavailable");
  const publicKey = createPublicKey(createPrivateKey(fs.readFileSync(keyFile, "utf8")));
  let requests = 0;
  const config = await realPublishingConfig({
    env,
    authority: { issuer, key: publicKey, owners: [settings.owner], public: false },
    send: async (input, init) => { requests++; return fetch(input, init); },
    commitName: env.GIT_COMMIT_NAME?.trim() || "Release Operator",
    commitEmail: env.GIT_COMMIT_EMAIL?.trim() || "release@example.invalid",
  });
  const login = await verifyRealGitHubIdentity(config, settings.owner, settings.ownerType);
  return { login, requests, destination: `${settings.owner}/${settings.repository}`, visibility: settings.visibility };
}

if (process.argv[1]?.endsWith("publish.ts")) {
  publishIntegration()
    .then((result) => console.log(JSON.stringify(result, null, 2)))
    .catch((error) => {
      console.error(error instanceof Error ? error.message : "Publication failed");
      process.exitCode = 1;
    });
}

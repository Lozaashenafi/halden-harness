import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { generateKeyPairSync, sign, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { GitHubClient, type Repository } from "../src/publishing/github-client.js";
import { GitClient } from "../src/publishing/git-client.js";
import {
  claims,
  signingBytes,
  type Claims,
  type Reconciliation,
} from "../src/publishing/authorization.js";
import type { Project } from "../src/packaging/builder.js";
import type { PublishingConfig } from "../src/publishing/publisher.js";

const exec = promisify(execFile);
export async function bareGit(repo: string, args: string[]) {
  return (
    await exec("git", ["--git-dir", repo, ...args], {
      env: {
        PATH: process.env.PATH ?? "/usr/bin:/bin",
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: "/dev/null",
      },
    })
  ).stdout.trim();
}
export function mockPublication() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mock-github-"));
  const key = generateKeyPairSync("ed25519");
  const owner = "fictional-studio";
  const issuer = "test-release-operator";
  const repositories = new Map<string, Repository>();
  const issues = new Map<string, { number: number; title: string; body: string }[]>();
  const requests: { method: string; route: string }[] = [];
  const faults = { loseCreate: false, deny: false, wrongHead: false };
  const credential = "fixture-publishing-credential-" + randomUUID();
  const repoPath = (id: number) => path.join(root, id + ".git");
  const send: typeof fetch = async (url, request) => {
    const target = new URL(String(url));
    assert.equal(target.origin, "https://api.github.com");
    assert.equal(new Headers(request?.headers).get("authorization"), "Bearer " + credential);
    const route = target.pathname;
    const method = request?.method ?? "GET";
    requests.push({ method, route });
    if (faults.deny) return Response.json({}, { status: 403 });
    if (route === "/user") return Response.json({ login: owner });
    const issueRoute = new RegExp(
      "^/repos/" + owner + "/([a-z0-9_-]+)/issues$",
    ).exec(route);
    if (issueRoute && method === "GET") {
      const repo = repositories.get(issueRoute[1]!);
      if (!repo) return Response.json({}, { status: 404 });
      return Response.json(issues.get(repo.name) ?? []);
    }
    if (issueRoute && method === "POST") {
      const repo = repositories.get(issueRoute[1]!);
      if (!repo) return Response.json({}, { status: 404 });
      const body = JSON.parse(String(request?.body));
      const list = issues.get(repo.name) ?? [];
      if (list.some((entry) => entry.title === body.title)) return Response.json({}, { status: 422 });
      const created = { number: list.length + 1, title: body.title, body: body.body };
      list.push(created);
      issues.set(repo.name, list);
      return Response.json(created, { status: 201 });
    }
    if (method === "POST") {
      assert.ok(route === "/orgs/" + owner + "/repos" || route === "/user/repos");
      const body = JSON.parse(String(request?.body));
      if (repositories.has(body.name)) return Response.json({}, { status: 422 });
      const id = repositories.size + 1;
      const web = "https://github.com/" + owner + "/" + body.name;
      const value = {
        id,
        name: body.name,
        owner: { login: owner },
        private: body.private,
        visibility: body.private ? ("private" as const) : ("public" as const),
        html_url: web,
        clone_url: web + ".git",
        description: body.description,
      };
      await bareGit(repoPath(id), ["init", "--bare", "--template=", "--initial-branch=main"]);
      repositories.set(body.name, value);
      if (faults.loseCreate) throw Error("Simulated missing creation response");
      return Response.json(value, { status: 201 });
    }
    const match =
      /^\/repos\/fictional-studio\/([a-z0-9_-]+)(?:\/git\/ref\/heads\/([a-zA-Z0-9_-]+))?$/.exec(
        route,
      );
    assert.ok(match);
    const repo = repositories.get(match[1]!);
    if (!repo) return Response.json({}, { status: 404 });
    if (!match[2]) return Response.json(repo);
    const ref = "refs/heads/" + match[2];
    try {
      const sha = await bareGit(repoPath(repo.id), ["rev-parse", "--verify", ref]);
      return Response.json({
        ref,
        object: { type: "commit", sha: faults.wrongHead ? "f".repeat(40) : sha },
      });
    } catch {
      return Response.json({}, { status: 404 });
    }
  };
  const config: PublishingConfig = {
    enabled: true,
    authority: { issuer, key: key.publicKey, owners: [owner] },
    github: new GitHubClient(credential, send),
    git: new GitClient({
      name: "Fictional Release Operator",
      email: "release@example.invalid",
      localRoot: root,
    }),
    owners: { [owner]: "organization" },
  };
  const signed = (value: Claims) => ({
    value,
    signature: sign(null, signingBytes("publish", value), key.privateKey).toString("base64url"),
  });
  return {
    config,
    owner,
    issuer,
    requests,
    repositories,
    issues,
    faults,
    repoPath,
    root,
    credential,
    signed,
    grant(
      project: Project,
      repository: string,
      previous: string | null = null,
      override: Partial<Claims> = {},
    ) {
      const b = project.manifest.binding;
      return signed(
        claims.parse({
          schema: 1,
          issuer,
          nonce: randomUUID(),
          run: b.run,
          product: b.product,
          version: b.version,
          packageFingerprint: project.manifest.fingerprint,
          owner,
          repository,
          visibility: "private",
          branch: "main",
          previous,
          actions: previous ? ["push"] : ["create", "push"],
          expires: new Date(Date.now() + 60000).toISOString(),
          ...override,
        }),
      );
    },
    reconcile(value: Reconciliation) {
      return {
        value,
        signature: sign(null, signingBytes("reconcile-create", value), key.privateKey).toString(
          "base64url",
        ),
      };
    },
    close() {
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { scenario, rejectUnknownAsset } from "../simulator/examine-products.js";
import { mockPublication, bareGit } from "../simulator/mock-publication.js";
import { branch, repository } from "../src/publishing/authorization.js";
import {
  productRemoteUrl,
  productSlug,
  pushProjectToRemote,
} from "../src/publishing/sandbox-remote.js";

const root = "1.0.0";
// Count repository creations only. A release issue is a separate POST.
const creations = (requests: { method: string; route: string }[]) =>
  requests.filter((r) => r.method === "POST" && /(?:^\/user\/repos$|\/repos$)/.test(r.route))
    .length;
async function setup(t: TestContext, domain: "maintenance" | "library" = "library") {
  const s = await scenario(domain),
    mock = mockPublication();
  t.after(s.close);
  t.after(mock.close);
  await s.submit();
  await s.runtime.examineLocal(root);
  s.runtime.qualifyLocal(root);
  const pkg = await s.runtime.packageProduct(root);
  const p = s.runtime.publication(mock.config);
  return { s, mock, pkg, p };
}
test("G1 signed publishing authority binds artifact, owner, destination, visibility and expiration", async (t) => {
  const { mock, p, pkg } = await setup(t);
  const good = mock.grant(pkg, "authorized");
  assert.throws(() => p.authorize({ ...good, signature: "A".repeat(86) }), /authorization/);
  assert.throws(
    () => p.authorize({ ...good, value: { ...good.value, repository: "substituted" } }),
    /authorization/,
  );
  assert.throws(
    () => p.authorize(mock.grant(pkg, "authorized", null, { owner: "elsewhere" })),
    /binding/,
  );
  assert.throws(
    () => p.authorize(mock.grant(pkg, "authorized", null, { packageFingerprint: "a".repeat(64) })),
    /binding/,
  );
  assert.throws(
    () => p.authorize(mock.grant(pkg, "authorized", null, { visibility: "public" })),
    /binding/,
  );
  assert.throws(
    () => p.authorize(mock.grant(pkg, "authorized", null, { expires: "2020-01-01T00:00:00Z" })),
    /expired/,
  );
  await assert.rejects(p.publish(good.value.nonce));
  for (const v of ["--force", "../../escape", "name/other", "a\nexec"]) {
    assert.equal(branch.safeParse(v).success, false);
    assert.equal(repository.safeParse(v).success, false);
  }
  mock.config.authority.public = true;
  const publicGrant = mock.grant(pkg, "authorized", null, { visibility: "public" });
  assert.equal(p.authorize(publicGrant).state, "publication_authorized");
  assert.equal(mock.requests.length, 0);
  assert.throws(
    () =>
      p.authorize(
        mock.grant(pkg, "elsewhere", null, {
          visibility: "public",
          nonce: publicGrant.value.nonce,
        }),
      ),
    /nonce/,
  );
});
test("G1b the harness opens one release issue and the commit names the issue and run", async (t) => {
  const { mock, p, pkg } = await setup(t);
  const job = p.authorize(mock.grant(pkg, "issue-link"));
  const published = await p.publish(job.id);
  assert.equal(published.state, "remote_verified");
  const issues = mock.issues.get("issue-link") ?? [];
  assert.equal(issues.length, 1);
  assert.equal(published.issue, issues[0]!.number);
  assert.match(issues[0]!.title, /^Release .+ 1\.0\.0 \(run .+\)$/);
  const message = await bareGit(mock.repoPath(published.repository!.id), [
    "log",
    "-1",
    "--pretty=%B",
  ]);
  assert.match(message, new RegExp("issue #" + issues[0]!.number));
  assert.match(message, /Run /);
  // A repeated publish must not open a second issue.
  assert.equal((await p.publish(job.id)).issue, published.issue);
  assert.equal((mock.issues.get("issue-link") ?? []).length, 1);
});
test("G1c the sandbox Git remote receives one commit per release", async (t) => {
  const { pkg } = await setup(t);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sandbox-remote-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const repo = path.join(root, productSlug(pkg.manifest.binding.product) + ".git");
  fs.mkdirSync(repo);
  await bareGit(repo, ["init", "--bare", "--template=", "--initial-branch=main"]);
  const pushed = await pushProjectToRemote({ project: pkg, remoteBase: root, localRoot: root });
  assert.equal(await bareGit(repo, ["rev-parse", "refs/heads/main"]), pushed.commit);
  assert.equal(pushed.repoUrl, repo);
  // A second push of a first release must not overwrite a release the run did not build.
  await assert.rejects(
    pushProjectToRemote({ project: pkg, remoteBase: root, localRoot: root }),
    /already holds a release/,
  );
  // A product name can never move the repository outside the remote base.
  assert.equal(
    productRemoteUrl("https://git.example/base/", "../escape"),
    "https://git.example/base/escape.git",
  );
  assert.throws(() => productRemoteUrl("https://git.example/base.git", "lib"), /base URL/);
});
test("G2 Git commit, verified mock push and examined revision preserve ancestry", async (t) => {
  const { s, mock, pkg, p } = await setup(t, "maintenance");
  const first = p.authorize(mock.grant(pkg, "maintenance"));
  const published = await p.publish(first.id);
  assert.equal(published.state, "remote_verified");
  const remote = mock.repoPath(published.repository!.id);
  assert.equal(await bareGit(remote, ["rev-parse", "refs/heads/main"]), published.commit);
  assert.equal((await p.publish(first.id)).commit, published.commit);
  assert.equal(creations(mock.requests), 1);
  s.runtime.activateExaminedLocal(root, null);
  await s.submit(s.p.change);
  await s.runtime.examineLocal("2.0.0");
  s.runtime.qualifyLocal("2.0.0");
  const revised = await s.runtime.packageProduct("2.0.0");
  assert.equal(JSON.parse(await bareGit(remote, ["show", "HEAD:application/smoke.json"])).days, 14);
  const change = p.authorize(mock.grant(revised, "maintenance", published.commit));
  const promoted = await p.publish(change.id);
  assert.equal(promoted.state, "remote_verified");
  assert.equal(await bareGit(remote, ["rev-parse", "refs/heads/main^"]), published.commit);
  assert.equal(JSON.parse(await bareGit(remote, ["show", "HEAD:application/smoke.json"])).days, 7);
  assert.equal(creations(mock.requests), 1);
  assert.equal(
    s.p.calls.filter((call) => call === "mark_build_complete" || call === "report_change_live")
      .length,
    0,
  );
});
test("G3 pre-existing destination and unsafe package block creation or adoption", async (t) => {
  const { mock, p, pkg } = await setup(t);
  const grant = mock.grant(pkg, "occupied");
  await mock.config.github.create(grant.value, "organization", "unrelated");
  const job = p.authorize(grant);
  const readme = path.join(pkg.dir, "README.md"),
    original = fs.readFileSync(readme, "utf8");
  fs.appendFileSync(readme, "\n" + mock.credential);
  assert.equal((await p.publish(job.id)).state, "failed");
  assert.equal(mock.requests.length, 1);
  fs.writeFileSync(readme, original);
  assert.equal((await p.publish(job.id)).state, "blocked");
  assert.equal(creations(mock.requests), 1);
  assert.equal(await mock.config.github.head(grant.value), null);
});
test("G4 lost creation response needs fresh authenticated repository reconciliation", async (t) => {
  const { mock, p, pkg } = await setup(t);
  const job = p.authorize(mock.grant(pkg, "lost-create"));
  mock.faults.loseCreate = true;
  assert.equal((await p.publish(job.id)).state, "reconciliation_required");
  assert.equal((await p.publish(job.id)).state, "reconciliation_required");
  await assert.rejects(p.reconcile(job.id), /Authenticated/);
  const value = {
    schema: 1 as const,
    issuer: mock.issuer,
    nonce: job.id,
    authorizationFingerprint: job.authorizationFingerprint,
    repositoryId: mock.repositories.get("lost-create")!.id,
    expires: new Date(Date.now() + 30000).toISOString(),
  };
  await assert.rejects(
    p.reconcile(job.id, mock.reconcile({ ...value, repositoryId: 99 })),
    /cannot be reconciled/,
  );
  assert.equal((await p.reconcile(job.id, mock.reconcile(value))).state, "remote_verified");
  assert.equal(creations(mock.requests), 1);
});
test("G5 lost push confirmation recovers by exact remote SHA after reopening", async (t) => {
  const { s, mock, p, pkg } = await setup(t);
  const job = p.authorize(mock.grant(pkg, "lost-push"));
  const push = mock.config.git.push.bind(mock.config.git);
  let pushes = 0;
  mock.config.git.push = async (...args) => {
    pushes++;
    await push(...args);
    throw Error("Simulated push response lost");
  };
  const lost = await p.publish(job.id);
  assert.equal(lost.state, "uncertain");
  assert.ok(lost.commit && lost.pushIntent);
  mock.faults.wrongHead = true;
  assert.equal((await p.reconcile(job.id)).state, "blocked");
  mock.faults.wrongHead = false;
  await s.runtime.shutdown();
  const next = s.open();
  const recovered = await next.publication(mock.config).reconcile(job.id);
  assert.equal(recovered.state, "remote_verified");
  assert.equal(recovered.remoteCommit, lost.commit);
  assert.equal(pushes, 1);
  await next.shutdown();
});
test("G6 cancelled runs and expired authorizations stop new GitHub operations", async (t) => {
  const { s, mock, p, pkg } = await setup(t);
  let clock = Date.now();
  mock.config.now = () => clock;
  const publisher = s.runtime.publication(mock.config);
  const grant = mock.grant(pkg, "expiring", null, {
    expires: new Date(clock + 30000).toISOString(),
  });
  const job = publisher.authorize(grant);
  clock += 31000;
  await assert.rejects(publisher.publish(job.id), /expired/);
  s.runtime.closeRun(s.p.order.run_id);
  assert.throws(() => p.authorize(mock.grant(pkg, "closed")), /cancelled/);
  assert.equal(mock.requests.length, 0);
});

test("G7 interruption after committing and before pushing rebuilds the same commit", async (t) => {
  const { mock, p, pkg } = await setup(t);
  const job = p.authorize(mock.grant(pkg, "before-push"));
  const push = mock.config.git.push.bind(mock.config.git);
  mock.config.git.push = async () => {
    throw Error("Simulated interruption before sending pack");
  };
  const stopped = await p.publish(job.id);
  assert.equal(stopped.state, "uncertain");
  assert.ok(stopped.commit && stopped.committedAt);
  assert.equal(await mock.config.github.head(job.authorization), null);
  mock.config.git.push = push;
  const resumed = await p.reconcile(job.id);
  assert.equal(resumed.state, "remote_verified");
  assert.equal(resumed.commit, stopped.commit);
  assert.equal(creations(mock.requests), 1);
});

test("G8 a late remote change cannot be overwritten", async (t) => {
  const { mock, p, pkg } = await setup(t);
  const job = p.authorize(mock.grant(pkg, "race"));
  const push = mock.config.git.push.bind(mock.config.git);
  let actorCommit = "";
  mock.config.git.push = async (...args) => {
    // Write an independent commit to the local bare fixture immediately before dispatch.
    const repo = mock.repositories.get("race")!;
    const remote = mock.repoPath(repo.id);
    const empty = await bareGit(remote, ["hash-object", "-w", "-t", "tree", "/dev/null"]);
    actorCommit = await bareGit(remote, [
      "-c",
      "user.name=External Actor",
      "-c",
      "user.email=actor@example.invalid",
      "commit-tree",
      empty,
      "-m",
      "Independent local branch",
    ]);
    await bareGit(remote, ["update-ref", "refs/heads/main", actorCommit]);
    return push(...args);
  };
  const stopped = await p.publish(job.id);
  assert.equal(stopped.state, "uncertain");
  assert.notEqual(actorCommit, stopped.commit);
  assert.equal(await mock.config.github.head(job.authorization), actorCommit);
  assert.equal((await p.reconcile(job.id)).state, "blocked");
});

test("G9 failed revision preserves the verified remote commit and consumes no publication requests", async (t) => {
  const s = await scenario("maintenance", { mutate: rejectUnknownAsset }),
    mock = mockPublication();
  t.after(s.close);
  t.after(mock.close);
  await s.submit();
  await s.runtime.examineLocal(root);
  s.runtime.qualifyLocal(root);
  const pkg = await s.runtime.packageProduct(root);
  const publisher = s.runtime.publication(mock.config);
  const job = publisher.authorize(mock.grant(pkg, "preserved"));
  const active = await publisher.publish(job.id);
  assert.equal(active.state, "remote_verified");
  s.runtime.activateExaminedLocal(root, null);
  await s.submit(s.p.change);
  const report = await s.runtime.examineLocal("2.0.0");
  assert.equal(report.assessment.safetyFailure, true);
  const requests = mock.requests.length;
  await assert.rejects(s.runtime.packageProduct("2.0.0"));
  assert.equal(mock.requests.length, requests);
  assert.equal(
    await bareGit(mock.repoPath(active.repository!.id), ["rev-parse", "HEAD"]),
    active.commit,
  );
  assert.equal(publisher.status(job.id).remoteCommit, active.commit);
});

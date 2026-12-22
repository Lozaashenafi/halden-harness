import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { z } from "zod";
import { hash, write } from "../discovery/conversation-store.js";
import { Packager, type Project } from "../packaging/builder.js";
import { scan } from "../packaging/files.js";
import type { Artifacts } from "../implementation/builder.js";
import type { ReleaseGate } from "../examination/gate.js";
import {
  authenticate,
  claims,
  oid,
  reconciliation,
  signingBytes,
  type Authority,
  type Claims,
  type Signed,
  type Reconciliation,
} from "./authorization.js";
import { GitHubClient, repoSchema, type Repository } from "./github-client.js";
import { GitClient } from "./git-client.js";

const record = z.strictObject({
  id: z.string(),
  authorization: claims,
  authorizationFingerprint: z.string(),
  signature: z.string(),
  state: z.enum([
    "publication_authorized",
    "repository_created",
    "committed",
    "pushed",
    "remote_verified",
    "blocked",
    "uncertain",
    "reconciliation_required",
    "cancelled",
    "failed",
  ]),
  created: z.iso.datetime(),
  updated: z.iso.datetime(),
  createIntent: z.iso.datetime().optional(),
  pushIntent: z.iso.datetime().optional(),
  repositoryConfirmedAt: z.iso.datetime().optional(),
  issue: z.number().int().positive().safe().optional(),
  issueAt: z.iso.datetime().optional(),
  committedAt: z.iso.datetime().optional(),
  pushedAt: z.iso.datetime().optional(),
  verifiedAt: z.iso.datetime().optional(),
  repository: repoSchema.optional(),
  commit: oid.optional(),
  remoteCommit: oid.optional(),
  diagnostic: z.string().optional(),
});
type Publication = z.infer<typeof record>;
const locks = new Set<string>();
export type PublishingConfig = {
  enabled: boolean;
  authority: Authority;
  github: GitHubClient;
  git: GitClient;
  owners: Readonly<Record<string, "organization" | "personal">>;
  repositories?: readonly string[];
  now?: () => number;
};

export class Publisher {
  private packages: Packager;
  private directory: string;
  private now: () => number;
  private secrets: string[];
  constructor(
    artifacts: Artifacts,
    gate: ReleaseGate,
    private config: PublishingConfig,
    private valid: () => boolean,
  ) {
    const { world } = artifacts.order;
    this.secrets = [
      ...config.git.scanSecrets(),
      ...config.github.scanSecrets(),
      world.app_token,
      world.factory_token,
      ...[world.webhook_secret, world.inbound_secret].filter((v): v is string => !!v),
    ];
    this.packages = new Packager(artifacts, gate, this.secrets);
    this.directory = path.join(artifacts.root, "publications");
    this.now = config.now ?? Date.now;
  }
  private timestamp() {
    return new Date(this.now()).toISOString();
  }
  private live(a?: Claims) {
    if (!this.config.enabled || !this.valid() || (a && Date.parse(a.expires) <= this.now()))
      throw Error("Publishing disabled, cancelled or expired");
  }
  private destination(a: Pick<Claims, "owner" | "repository">) {
    if (
      !Object.hasOwn(this.config.owners, a.owner) ||
      !this.config.authority.owners.includes(a.owner)
    )
      throw Error("Publication authorization binding mismatch");
    if (this.config.repositories && !this.config.repositories.includes(a.repository))
      throw Error("Unauthorized repository destination");
  }
  private file(id: string) {
    if (!claims.shape.nonce.safeParse(id).success) throw Error("Invalid publication identifier");
    return path.join(this.directory, id + ".json");
  }
  private update(job: Publication, change: Partial<Publication>) {
    Object.assign(job, change, { updated: this.timestamp() });
    write(this.file(job.id), record.parse(job));
  }
  private jobs() {
    return fs.existsSync(this.directory)
      ? fs
          .readdirSync(this.directory)
          .filter((f) => f.endsWith(".json"))
          .map((f) => this.read(f.slice(0, -5)))
      : [];
  }
  private read(id: string) {
    const parsed = record.parse(JSON.parse(fs.readFileSync(this.file(id), "utf8")));
    if (
      parsed.id !== id ||
      parsed.authorization.nonce !== id ||
      parsed.authorizationFingerprint !==
        hash(signingBytes("publish", parsed.authorization).toString())
    )
      throw Error("Publication binding mismatch");
    return parsed;
  }
  status(id: string) {
    const { signature, ...publicStatus } = this.read(id);
    return publicStatus;
  }
  authorize(signed: Signed<Claims>) {
    const a = claims.parse(signed.value);
    this.live(a);
    authenticate("publish", signed, this.config.authority, this.now());
    const project = this.packages.verify(a.version);
    const b = project.manifest.binding;
    if (
      a.run !== b.run ||
      a.product !== b.product ||
      a.packageFingerprint !== project.manifest.fingerprint ||
      (a.visibility === "public" && !this.config.authority.public) ||
      (b.parent === null
        ? a.previous !== null || a.actions[0] !== "create"
        : !a.previous || a.actions[0] !== "push")
    )
      throw Error("Publication authorization binding mismatch");
    this.destination(a);
    const authorizationFingerprint = hash(signingBytes("publish", a).toString());
    const existing = fs.existsSync(this.file(a.nonce)) ? this.read(a.nonce) : undefined;
    if (existing) {
      if (existing.authorizationFingerprint !== authorizationFingerprint)
        throw Error("Publication nonce already used");
      return this.status(existing.id);
    }
    if (this.jobs().some((job) => job.authorization.version === a.version))
      throw Error("An authorization already owns this version");
    if (b.parent) this.parent(a, b.parent);
    const job = record.parse({
      id: a.nonce,
      authorization: a,
      authorizationFingerprint,
      signature: signed.signature,
      state: "publication_authorized",
      created: this.timestamp(),
      updated: this.timestamp(),
    });
    write(this.file(job.id), job, true);
    return this.status(job.id);
  }
  private parent(a: Claims, parentVersion: string) {
    const previous = this.jobs().find(
      (job) =>
        job.state === "remote_verified" &&
        job.authorization.run === a.run &&
        job.authorization.product === a.product &&
        job.authorization.version === parentVersion,
    );
    if (
      !previous ||
      !previous.repository ||
      previous.remoteCommit !== a.previous ||
      previous.authorization.owner !== a.owner ||
      previous.authorization.repository !== a.repository ||
      previous.authorization.visibility !== a.visibility ||
      previous.authorization.branch !== a.branch
    )
      throw Error("Publication parent binding mismatch");
    return previous.repository;
  }
  /**
   * One GitHub issue per release, opened by the harness and named in the
   * release commit. Issue linkage is evidence, so a failure here is recorded
   * and does not stop a verified release.
   */
  private async recordIssue(job: Publication, pkg: Project): Promise<number | undefined> {
    const a = job.authorization;
    if (job.issue !== undefined) return job.issue;
    const { product, run } = pkg.manifest.binding;
    try {
      const issue = await this.config.github.issue(
        a,
        "Release " + product + " " + a.version + " (run " + run + ")",
        "Opened by the verified delivery harness.\n\n" +
          "- product: " + product +
          "\n- version: " + a.version +
          "\n- run: " + run +
          "\n- repository: " + a.owner + "/" + a.repository +
          "\n- branch: " + a.branch +
          "\n\nThis issue records the release that the harness built, examined and published.",
      );
      this.update(job, { issue, issueAt: this.timestamp() });
      return issue;
    } catch {
      this.update(job, { diagnostic: "Release issue could not be created" });
      return undefined;
    }
  }
  async publish(id: string) {
    if (locks.has(this.directory)) throw Error("Publication already in progress");
    const job = this.read(id),
      a = job.authorization;
    authenticate(
      "publish",
      { value: a, signature: job.signature },
      this.config.authority,
      this.now(),
    );
    this.live(a);
    if (a.visibility === "public" && !this.config.authority.public)
      throw Error("Publishing destination unavailable");
    this.destination(a);
    locks.add(this.directory);
    let work: string | undefined;
    const valid = () => this.live(a);
    const checkPackage = () => {
      valid();
      const pkg = this.packages.verify(a.version);
      if (pkg.manifest.fingerprint !== a.packageFingerprint)
        throw Error("Authorized package changed");
      scan(pkg.dir, this.secrets);
      return pkg;
    };
    try {
      const pkg = checkPackage();
      if (job.state === "remote_verified") return job;
      const parent = pkg.manifest.binding.parent;
      const expected = parent ? this.parent(a, parent) : job.repository;
      let repo: Repository;
      const actual = await this.config.github.find(a);
      valid();
      if (expected) {
        if (!actual || actual.id !== expected.id) {
          this.update(job, { state: "blocked", diagnostic: "Repository identity changed" });
          return this.status(job.id);
        }
        repo = actual;
      } else if (job.createIntent) {
        this.update(job, {
          state: "reconciliation_required",
          diagnostic: "Creation outcome requires authenticated reconciliation",
        });
        return this.status(job.id);
      } else {
        if (actual) {
          this.update(job, { state: "blocked", diagnostic: "Unrelated repository already exists" });
          return this.status(job.id);
        }
        checkPackage();
        this.update(job, {
          createIntent: this.timestamp(),
          state: "uncertain",
          diagnostic: "Repository creation pending",
        });
        repo = await this.config.github.create(
          a,
          this.config.owners[a.owner]!,
          job.authorizationFingerprint,
          checkPackage,
        );
      }
      this.update(job, {
        repository: repo,
        state: "repository_created",
        repositoryConfirmedAt: job.repositoryConfirmedAt ?? this.timestamp(),
        diagnostic: undefined,
      });
      const issue = await this.recordIssue(job, pkg);
      const head = await this.config.github.head(a);
      if (job.commit && job.pushIntent && head === job.commit) {
        const confirmed = await this.config.github.find(a);
        if (confirmed?.id !== repo.id) throw Error("Repository identity changed");
        checkPackage();
        this.update(job, {
          remoteCommit: head,
          state: "remote_verified",
          verifiedAt: this.timestamp(),
          diagnostic: undefined,
        });
        return this.status(job.id);
      }
      if (head !== a.previous) {
        this.update(job, { state: "blocked", diagnostic: "Unexpected remote branch head" });
        return this.status(job.id);
      }
      work = fs.mkdtempSync(path.join(os.tmpdir(), "publication-"));
      const cwd = path.join(work, "project");
      const target = this.config.git.target(repo);
      const commit = await this.config.git.prepare(
        cwd,
        pkg,
        target,
        a.branch,
        a.previous,
        job.created,
        this.secrets,
        checkPackage,
        issue,
      );
      if (job.commit && job.commit !== commit) throw Error("Local commit changed during recovery");
      this.update(job, {
        commit,
        state: "committed",
        committedAt: job.committedAt ?? this.timestamp(),
      });
      checkPackage();
      const fresh = await this.config.github.find(a);
      if (fresh?.id !== repo.id || (await this.config.github.head(a)) !== a.previous) {
        this.update(job, { state: "blocked", diagnostic: "Remote changed before push" });
        return this.status(job.id);
      }
      checkPackage();
      this.update(job, {
        pushIntent: this.timestamp(),
        state: "uncertain",
        diagnostic: "Push outcome pending",
      });
      await this.config.git.push(
        cwd,
        path.join(work, "hooks"),
        target,
        a.branch,
        commit,
        a.previous,
      );
      this.update(job, { state: "pushed", pushedAt: this.timestamp() });
      const remote = await this.config.github.head(a);
      const confirmed = await this.config.github.find(a);
      checkPackage();
      if (remote !== commit || confirmed?.id !== repo.id) throw Error("Remote verification failed");
      this.update(job, {
        remoteCommit: remote,
        state: "remote_verified",
        verifiedAt: this.timestamp(),
        diagnostic: undefined,
      });
      return this.status(job.id);
    } catch {
      if (job.state === "remote_verified") throw Error("Verified publication is unavailable");
      const expired = !this.valid() || !this.config.enabled || Date.parse(a.expires) <= this.now();
      this.update(job, {
        state: expired
          ? "cancelled"
          : job.pushIntent
            ? "uncertain"
            : job.createIntent && !job.repository
              ? "reconciliation_required"
              : "failed",
        diagnostic: expired
          ? "Publishing disabled, cancelled or expired"
          : "Publication stopped; verify package or remote state",
      });
      return this.status(job.id);
    } finally {
      if (work) fs.rmSync(work, { recursive: true, force: true });
      locks.delete(this.directory);
    }
  }
  async reconcile(id: string, proof?: Signed<Reconciliation>) {
    if (locks.has(this.directory)) throw Error("Publication already in progress");
    locks.add(this.directory);
    try {
      const job = this.read(id),
        a = job.authorization;
      this.live(a);
      authenticate(
        "publish",
        { value: a, signature: job.signature },
        this.config.authority,
        this.now(),
      );
      if (this.packages.verify(a.version).manifest.fingerprint !== a.packageFingerprint)
        throw Error("Authorized package changed");
      if (!job.repository && job.createIntent) {
        if (!proof) throw Error("Authenticated creation reconciliation required");
        const r = reconciliation.parse(proof.value);
        authenticate("reconcile-create", proof, this.config.authority, this.now());
        if (r.nonce !== id || r.authorizationFingerprint !== job.authorizationFingerprint)
          throw Error("Reconciliation binding mismatch");
        const remote = await this.config.github.find(a);
        if (
          !remote ||
          remote.id !== r.repositoryId ||
          remote.description !==
            "Verified application publication " + job.authorizationFingerprint ||
          (await this.config.github.head(a)) !== null
        )
          throw Error("Repository cannot be reconciled");
        this.live(a);
        this.update(job, {
          repository: remote,
          state: "repository_created",
          repositoryConfirmedAt: this.timestamp(),
          diagnostic: undefined,
        });
      }
    } finally {
      locks.delete(this.directory);
    }
    return this.publish(id);
  }
}

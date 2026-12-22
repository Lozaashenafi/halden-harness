import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { hash } from "../discovery/conversation-store.js";
import { oid, branch } from "./authorization.js";
import type { Repository } from "./github-client.js";
import type { Project } from "../packaging/builder.js";
import { scan, manifestFile } from "../packaging/files.js";

const exec = promisify(execFile);
const prePush = `#!/bin/sh
# Git supplies its advertised remote object for every attempted update.
IFS=' ' read -r local_ref local_oid remote_ref remote_oid || exit 1
[ "$local_oid" = "$VERIFIED_PUSH_COMMIT" ] &&
[ "$remote_ref" = "$VERIFIED_PUSH_REF" ] &&
[ "$remote_oid" = "$VERIFIED_PUSH_PREVIOUS" ] || exit 1
if IFS= read -r additional; then exit 1; fi
`;
export type GitTarget = { url: string; env: Record<string, string> };
export class GitClient {
  #token?: string;
  #targets = new WeakSet<GitTarget>();
  constructor(
    private options: {
      name: string;
      email: string;
      localRoot?: string;
      token?: string;
      executable?: string;
    },
  ) {
    if (
      !/^[A-Za-z0-9 ._-]{1,80}$/.test(options.name) ||
      !/^[A-Za-z0-9._+-]+@[A-Za-z0-9.-]+$/.test(options.email)
    )
      throw Error("Invalid Git commit identity");
    // A token may be absent for an anonymous remote; both at once is ambiguous.
    if ((options.localRoot && options.token) || (options.token && /\s/.test(options.token)))
      throw Error("Select one Git transport");
    this.#token = options.token;
    this.options = { ...options, token: undefined };
  }
  scanSecrets() {
    return this.#token ? [this.#token] : [];
  }
  private register(target: GitTarget) {
    Object.freeze(target.env);
    Object.freeze(target);
    this.#targets.add(target);
    return target;
  }
  private checkTarget(target: GitTarget) {
    if (!this.#targets.has(target)) throw Error("Untrusted Git destination");
  }
  /**
   * Sim Hours sandbox transport: a plain Git remote base URL from
   * SIMHOURS_GIT_REMOTE, with no GitHub API in front of it.
   */
  remoteTarget(url: string, token?: string): GitTarget {
    if (this.options.localRoot) {
      const root = fs.realpathSync(this.options.localRoot);
      const bare = path.resolve(url);
      if (bare === root || !bare.startsWith(root + path.sep))
        throw Error("Untrusted Git destination");
      if (fs.realpathSync(bare) !== bare || !fs.lstatSync(path.join(bare, "HEAD")).isFile())
        throw Error("Unsafe local Git repository");
      return this.register({ url: bare, env: {} });
    }
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      throw Error("Untrusted Git destination");
    }
    if (parsed.username || parsed.password || parsed.hash || parsed.search)
      throw Error("Untrusted Git destination");
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:")
      throw Error("Untrusted Git destination");
    const env: Record<string, string> = {};
    if (token) {
      env.GIT_CONFIG_COUNT = "1";
      env.GIT_CONFIG_KEY_0 = "http." + parsed.origin + ".extraHeader";
      env.GIT_CONFIG_VALUE_0 =
        "Authorization: Basic " + Buffer.from("x-access-token:" + token).toString("base64");
    }
    return this.register({ url: parsed.href, env });
  }
  /** Current commit of a branch on a plain remote, or null when it is empty. */
  async remoteHead(target: GitTarget, branchName: string): Promise<string | null> {
    this.checkTarget(target);
    const ref = "refs/heads/" + branch.parse(branchName);
    const out = await this.git(
      process.cwd(),
      ["ls-remote", "--heads", target.url, ref],
      target.env,
      target.url,
    );
    const line = out.split("\n").map((l) => l.trim()).filter(Boolean)[0];
    if (!line) return null;
    const [sha, name] = line.split("\t");
    if (name !== ref) throw Error("Remote branch mismatch");
    return oid.parse(sha);
  }
  target(repo: Repository): GitTarget {
    if (this.options.localRoot) {
      const root = fs.realpathSync(this.options.localRoot);
      const bare = path.join(root, String(repo.id) + ".git");
      if (fs.realpathSync(bare) !== bare || !fs.lstatSync(path.join(bare, "HEAD")).isFile())
        throw Error("Unsafe local Git repository");
      return this.register({ url: bare, env: {} });
    }
    const canonical = "https://github.com/" + repo.owner.login + "/" + repo.name + ".git";
    if (
      repo.clone_url !== canonical ||
      !/^https:\/\/github\.com\/[A-Za-z0-9-]+\/[a-z0-9_-]+\.git$/.test(canonical)
    )
      throw Error("Untrusted Git destination");
    return this.register({
      url: canonical,
      env: {
        GIT_CONFIG_COUNT: "1",
        GIT_CONFIG_KEY_0: "http." + canonical + ".extraHeader",
        GIT_CONFIG_VALUE_0:
          "Authorization: Basic " + Buffer.from("x-access-token:" + this.#token).toString("base64"),
      },
    });
  }
  private async git(
    cwd: string,
    args: string[],
    env: Record<string, string> = {},
    remoteUrl?: string,
  ) {
    try {
      return (
        await exec(
          this.options.executable ?? "git",
          [
            "-c",
            "core.hooksPath=/dev/null",
            "-c",
            "credential.helper=",
            "-c",
            "http.followRedirects=false",
            "-c",
            "protocol.allow=never",
            "-c",
            this.options.localRoot
              ? "protocol.file.allow=always"
              : remoteUrl?.startsWith("http:")
                ? "protocol.http.allow=always"
                : "protocol.https.allow=always",
            ...args,
          ],
          {
            cwd,
            env: {
              PATH: process.env.PATH ?? "/usr/bin:/bin",
              LANG: "C",
              GIT_CONFIG_NOSYSTEM: "1",
              GIT_CONFIG_GLOBAL: "/dev/null",
              GIT_TERMINAL_PROMPT: "0",
              ...env,
            },
            maxBuffer: 1024 * 1024,
            timeout: 20000,
          },
        )
      ).stdout;
    } catch {
      throw Error("Controlled Git command failed");
    }
  }
  async prepare(
    cwd: string,
    project: Project,
    target: GitTarget,
    branchName: string,
    previous: string | null,
    created: string,
    known: readonly string[] = [],
    valid: () => void = () => {},
    issue?: number,
  ) {
    this.checkTarget(target);
    const ref = "refs/heads/" + branch.parse(branchName);
    const files = [...Object.keys(project.manifest.inventory), manifestFile].sort();
    if (
      !files.every(
        (f) =>
          /^(?:[a-zA-Z0-9_.-]+\/)*[a-zA-Z0-9_.-]+$/.test(f) &&
          f.split("/").every((segment) => ![".", "..", ".git"].includes(segment)),
      )
    )
      throw Error("Unsafe Git file path");
    fs.mkdirSync(cwd, { mode: 0o700 });
    for (const name of files) {
      const from = path.join(project.dir, name),
        to = path.join(cwd, name);
      if (!fs.lstatSync(from).isFile()) throw Error("Unsafe Git source file");
      fs.mkdirSync(path.dirname(to), { recursive: true, mode: 0o700 });
      fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL);
    }
    scan(cwd, known);
    await this.git(cwd, [
      "init",
      "--template=",
      "--object-format=sha1",
      "--initial-branch",
      branchName,
    ]);
    if (previous) {
      oid.parse(previous);
      valid();
      await this.git(cwd, ["fetch", "--no-tags", target.url, ref], target.env, target.url);
      if ((await this.git(cwd, ["rev-parse", "FETCH_HEAD"])).trim() !== previous)
        throw Error("Remote parent changed");
    }
    await this.git(cwd, ["-c", "core.autocrlf=false", "add", "--", ...files]);
    const added = (await this.git(cwd, ["ls-files", "-z"])).split("\0").filter(Boolean).sort();
    if (JSON.stringify(added) !== JSON.stringify(files)) throw Error("Unexpected staged paths");
    const inventory = scan(cwd, known, true, true);
    const { [manifestFile]: manifestHash, ...tracked } = inventory;
    if (JSON.stringify(tracked) !== JSON.stringify(project.manifest.inventory))
      throw Error("Staged package changed");
    if (manifestHash !== hash(JSON.stringify(project.manifest, null, 2) + "\n"))
      throw Error("Staged manifest changed");
    for (const file of files)
      if (hash(await this.git(cwd, ["show", ":" + file])) !== inventory[file])
        throw Error("Git index content mismatch");
    const tree = oid.parse((await this.git(cwd, ["write-tree"])).trim());
    valid();
    const commit = oid.parse(
      (
        await this.git(
          cwd,
          [
            "commit-tree",
            tree,
            ...(previous ? ["-p", previous] : []),
            "-m",
            "Publish verified product " +
              project.manifest.binding.version +
              (issue ? " for issue #" + issue : ""),
            "-m",
            "Run " + project.manifest.binding.run.replace(/[^a-zA-Z0-9_-]/g, "_"),
          ],
          {
            GIT_AUTHOR_NAME: this.options.name,
            GIT_COMMITTER_NAME: this.options.name,
            GIT_AUTHOR_EMAIL: this.options.email,
            GIT_COMMITTER_EMAIL: this.options.email,
            GIT_AUTHOR_DATE: created,
            GIT_COMMITTER_DATE: created,
          },
        )
      ).trim(),
    );
    await this.git(cwd, ["update-ref", ref, commit]);
    await this.git(cwd, ["remote", "add", "origin", target.url]);
    return commit;
  }
  async push(
    cwd: string,
    hooks: string,
    target: GitTarget,
    branchName: string,
    commit: string,
    previous: string | null,
  ) {
    this.checkTarget(target);
    const ref = "refs/heads/" + branch.parse(branchName);
    oid.parse(commit);
    if (previous) oid.parse(previous);
    fs.mkdirSync(hooks, { mode: 0o700 });
    fs.writeFileSync(path.join(hooks, "pre-push"), prePush, { flag: "wx", mode: 0o700 });
    await this.git(
      cwd,
      ["-c", "core.hooksPath=" + hooks, "push", "--porcelain", target.url, commit + ":" + ref],
      {
        ...target.env,
        VERIFIED_PUSH_COMMIT: commit,
        VERIFIED_PUSH_REF: ref,
        VERIFIED_PUSH_PREVIOUS: previous ?? "0".repeat(40),
      },
      target.url,
    );
  }
}

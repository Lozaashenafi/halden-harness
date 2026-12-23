import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Packager, type Project } from "../packaging/builder.js";
import type { Artifacts } from "../implementation/builder.js";
import type { ReleaseGate } from "../examination/gate.js";
import { GitClient } from "./git-client.js";

/**
 * Sim Hours sandbox publication.
 *
 * The sandbox gives one plain Git remote in SIMHOURS_GIT_REMOTE and no GitHub
 * API. Each product becomes one repository under that base URL, and every
 * release is pushed as one commit, so the run record can show that the harness
 * built the product and that its commits are in the remote.
 */

export type RemoteRelease = { repoUrl: string; commit: string };

export function productSlug(product: string): string {
  const slug = product
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[-._]+/, "")
    .replace(/[-._]+$/, "");
  if (!slug || slug.length > 100 || slug === "." || slug === "..")
    throw Error("Invalid product name for the Git remote");
  return slug;
}

export function productRemoteUrl(base: string, product: string): string {
  const trimmed = base.trim().replace(/\/+$/, "");
  if (!trimmed) throw Error("SIMHOURS_GIT_REMOTE is empty");
  if (/\.git$/i.test(trimmed))
    throw Error("SIMHOURS_GIT_REMOTE must be a base URL, not one repository");
  return trimmed + "/" + productSlug(product) + ".git";
}

export type PushProjectOptions = {
  project: Project;
  remoteBase: string;
  token?: string;
  branchName?: string;
  now?: () => number;
  valid?: () => void;
  /** Test hook: a local bare repository instead of an http remote. */
  localRoot?: string;
};

export type PushReleaseOptions = Omit<PushProjectOptions, "project"> & {
  artifacts: Artifacts;
  gate: ReleaseGate;
  version: string;
};

/** Build and verify the examined package, then push the exact package as one commit. */
export async function pushReleaseToRemote(options: PushReleaseOptions): Promise<RemoteRelease> {
  const packager = new Packager(options.artifacts, options.gate);
  return pushProjectToRemote({
    ...options,
    // The workflow releases directly, so this is the first packaging step.
    // packageProduct verifies an existing package and builds a missing one.
    project: await packager.packageProduct(options.version),
  });
}

export async function pushProjectToRemote(options: PushProjectOptions): Promise<RemoteRelease> {
  const valid = options.valid ?? (() => true);
  const branchName = options.branchName ?? "main";
  const project = options.project;
  const repoUrl = productRemoteUrl(options.remoteBase, project.manifest.binding.product);
  const git = new GitClient(
    options.localRoot
      ? {
          name: "Verified Delivery Harness",
          email: "harness@simhours.invalid",
          localRoot: options.localRoot,
        }
      : {
          name: "Verified Delivery Harness",
          email: "harness@simhours.invalid",
          token: options.token ?? "",
        },
  );
  const target = options.localRoot
    ? git.remoteTarget(repoUrl.replace(/^file:\/\//, ""), undefined)
    : git.remoteTarget(repoUrl, options.token);
  const previous = await git.remoteHead(target, branchName);
  const parent = project.manifest.binding.parent;
  if (parent !== null && previous === null)
    throw Error("The first release is missing from the Git remote");
  if (parent === null && previous !== null)
    throw Error("The Git remote already holds a release this run did not build");
  valid();
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "sandbox-push-"));
  let commit: string;
  try {
    const cwd = path.join(work, "project");
    const hooks = path.join(work, "hooks");
    commit = await git.prepare(
      cwd,
      project,
      target,
      branchName,
      previous,
      new Date((options.now ?? Date.now)()).toISOString(),
      [],
      valid,
    );
    valid();
    await git.push(cwd, hooks, target, branchName, commit, previous);
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
  const confirmed = await git.remoteHead(target, branchName);
  if (confirmed !== commit) throw Error("Git remote did not confirm the release commit");
  return { repoUrl, commit };
}

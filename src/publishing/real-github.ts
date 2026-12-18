import { promisify } from "node:util";
import { execFile } from "node:child_process";
import { GitHubClient } from "./github-client.js";
import { GitClient } from "./git-client.js";
import { branch, owner, repository, type Authority } from "./authorization.js";
import type { PublishingConfig } from "./publisher.js";

const exec = promisify(execFile);

export type RealPublishingSettings = {
  enabled: boolean;
  owner: string;
  repository: string;
  visibility: "private" | "public";
  branch: string;
  ownerType: "personal" | "organization";
  credentialSource: "token" | "gh-cli" | "missing";
};

// Real GitHub mutations are disabled unless GITHUB_PUBLISH_ENABLED is exactly true.
// Credentials are never part of this summary object.
export function realPublishingSettings(
  env: NodeJS.ProcessEnv = process.env,
): RealPublishingSettings {
  const enabled = env.GITHUB_PUBLISH_ENABLED === "true";
  const visibility = env.GITHUB_VISIBILITY?.trim() || "private";
  const ownerType = env.GITHUB_OWNER_TYPE?.trim() || "personal";
  if (visibility !== "private" && visibility !== "public")
    throw Error("Invalid GitHub visibility");
  if (ownerType !== "personal" && ownerType !== "organization")
    throw Error("Invalid GitHub owner type");
  const token = env.GITHUB_TOKEN?.trim() || env.GH_TOKEN?.trim();
  const ghCli =
    env.GITHUB_USE_GH_CLI === "true" || env.GITHUB_CLI_CREDENTIAL === "true";
  return {
    enabled,
    owner: env.GITHUB_OWNER?.trim() ?? "",
    repository: env.GITHUB_REPOSITORY?.trim() ?? "",
    visibility,
    branch: env.GITHUB_BRANCH?.trim() || "main",
    ownerType,
    credentialSource: token ? "token" : ghCli ? "gh-cli" : "missing",
  };
}

export function validateRealPublishingSettings(settings: RealPublishingSettings) {
  if (!settings.enabled) return;
  if (!settings.owner || !settings.repository || !settings.branch)
    throw Error("Incomplete real publishing configuration");
  owner.parse(settings.owner);
  repository.parse(settings.repository);
  branch.parse(settings.branch);
  if (settings.credentialSource === "missing")
    throw Error("GitHub credential unavailable");
  if (settings.visibility === "public")
    throw Error("Public real publishing requires a separate approved configuration");
}

export async function resolveGitHubToken(
  settings: RealPublishingSettings,
  env: NodeJS.ProcessEnv = process.env,
): Promise<string> {
  if (settings.credentialSource === "token") {
    const token = env.GITHUB_TOKEN?.trim() || env.GH_TOKEN?.trim() || "";
    if (!token || /\s/.test(token)) throw Error("GitHub credential unavailable");
    return token;
  }
  if (settings.credentialSource === "gh-cli") {
    try {
      const result = await exec("gh", ["auth", "token"], {
        env: {
          PATH: process.env.PATH ?? "/usr/bin:/bin",
          LANG: "C",
          HOME: process.env.HOME ?? "",
          GH_CONFIG_DIR: process.env.GH_CONFIG_DIR ?? "",
        },
        timeout: 10000,
        maxBuffer: 16 * 1024,
      });
      const token = result.stdout.trim();
      if (!token || /\s/.test(token)) throw Error("GitHub credential unavailable");
      return token;
    } catch {
      throw Error("GitHub credential unavailable");
    }
  }
  throw Error("GitHub credential unavailable");
}

export type RealPublishingOptions = {
  env?: NodeJS.ProcessEnv;
  authority: Authority;
  commitName: string;
  commitEmail: string;
  send?: typeof fetch;
  now?: () => number;
  token?: string;
};

// Build the real transport behind explicit opt-in. The publisher still requires
// a valid signed authorization before any GitHub mutation.
export async function realPublishingConfig(
  options: RealPublishingOptions,
): Promise<PublishingConfig> {
  const env = options.env ?? process.env;
  const settings = realPublishingSettings(env);
  validateRealPublishingSettings(settings);
  if (!settings.enabled) throw Error("Real GitHub publishing is disabled");
  const token = options.token ?? (await resolveGitHubToken(settings, env));
  const github = new GitHubClient(token, options.send ?? fetch);
  const git = new GitClient({
    name: options.commitName,
    email: options.commitEmail,
    token,
  });
  if (!options.authority.owners.includes(settings.owner))
    throw Error("GitHub owner is not authorized");
  return {
    enabled: true,
    authority: options.authority,
    github,
    git,
    owners: { [settings.owner]: settings.ownerType },
    repositories: [settings.repository],
    now: options.now,
  };
}

export async function verifyRealGitHubIdentity(
  config: PublishingConfig,
  expectedOwner: string,
  kind: "organization" | "personal",
): Promise<string> {
  return config.github.verifyOwner(expectedOwner, kind);
}

import { z } from "zod";
import { branch, oid, owner, repository, type Claims } from "./authorization.js";

export const repoSchema = z.object({
  id: z.number().int().positive().safe(),
  name: repository,
  owner: z.object({ login: owner }),
  private: z.boolean(),
  visibility: z.enum(["private", "public"]),
  clone_url: z.string(),
  html_url: z.string(),
  archived: z.boolean().optional(),
  description: z.string().nullable().optional(),
});
export type Repository = z.infer<typeof repoSchema>;
type Destination = Pick<Claims, "owner" | "repository" | "visibility" | "branch">;

export class GitHubClient {
  #credential: string;
  constructor(
    credential: string,
    private send: typeof fetch = fetch,
  ) {
    if (!credential.trim() || /\s/.test(credential)) throw Error("GitHub credential unavailable");
    this.#credential = credential;
  }
  scanSecrets() {
    return [this.#credential];
  }
  private async request(route: string, body?: unknown) {
    const response = await this.send(new URL(route, "https://api.github.com"), {
      method: body ? "POST" : "GET",
      redirect: "error",
      signal: AbortSignal.timeout(8000),
      headers: {
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2026-03-10",
        Authorization: "Bearer " + this.#credential,
        "Content-Type": "application/json",
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (response.status === 404) return { status: 404, value: null };
    if (![200, 201, 409].includes(response.status)) throw Error("GitHub request failed");
    const text = await response.text();
    if (Buffer.byteLength(text) > 128 * 1024) throw Error("GitHub response too large");
    return { status: response.status, value: JSON.parse(text) };
  }
  private route(d: Destination) {
    return "/repos/" + owner.parse(d.owner) + "/" + repository.parse(d.repository);
  }
  validate(d: Destination, raw: unknown) {
    const parsed = repoSchema.parse(raw);
    const expected =
      "https://github.com/" + parsed.owner.login + "/" + repository.parse(d.repository);
    if (
      parsed.owner.login.toLowerCase() !== owner.parse(d.owner).toLowerCase() ||
      parsed.name !== d.repository ||
      parsed.archived ||
      parsed.visibility !== d.visibility ||
      parsed.private !== (d.visibility === "private") ||
      parsed.clone_url !== expected + ".git" ||
      parsed.html_url !== expected
    )
      throw Error("GitHub repository identity mismatch");
    return parsed;
  }
  async account() {
    const result = await this.request("/user");
    return z.object({ login: owner }).parse(result.value).login;
  }
  async verifyOwner(expected: string, kind: "organization" | "personal" = "personal") {
    const normalized = owner.parse(expected).toLowerCase();
    const login = await this.account();
    if (kind === "personal") {
      if (login.toLowerCase() !== normalized)
        throw Error("GitHub authenticated account does not match approved owner");
      return login;
    }
    const result = await this.request("/user/orgs");
    const orgs = z.array(z.object({ login: owner })).parse(result.value);
    if (!orgs.some((org) => org.login.toLowerCase() === normalized))
      throw Error("GitHub authenticated account does not match approved owner");
    return login;
  }
  async find(d: Destination) {
    const result = await this.request(this.route(d));
    return result.status === 404 ? undefined : this.validate(d, result.value);
  }
  async create(
    d: Destination,
    kind: "organization" | "personal",
    marker: string,
    valid: () => void = () => {},
  ) {
    const route =
      kind === "organization" ? "/orgs/" + owner.parse(d.owner) + "/repos" : "/user/repos";
    if (kind === "personal") {
      const me = await this.request("/user");
      if (
        z.object({ login: owner }).parse(me.value).login.toLowerCase() !==
        owner.parse(d.owner).toLowerCase()
      )
        throw Error("GitHub personal owner mismatch");
    }
    valid();
    const result = await this.request(route, {
      name: repository.parse(d.repository),
      private: d.visibility === "private",
      auto_init: false,
      description: "Verified application publication " + marker,
    });
    if (result.status !== 201) throw Error("GitHub creation not confirmed");
    return this.validate(d, result.value);
  }
  /**
   * One issue per release, created by the harness. A repeated call returns the
   * existing issue number, so a retried publication does not open a second one.
   */
  async issue(d: Destination, title: string, body: string): Promise<number> {
    const clean = z.string().trim().min(1).max(200).parse(title);
    const text = z.string().max(4000).parse(body);
    const listed = await this.request(this.route(d) + "/issues?state=all&per_page=100");
    if (listed.status !== 404)
      for (const entry of z
        .array(z.object({ number: z.number().int().positive().safe(), title: z.string() }).passthrough())
        .parse(listed.value))
        if (entry.title === clean) return entry.number;
    const created = await this.request(this.route(d) + "/issues", { title: clean, body: text });
    if (created.status !== 201) throw Error("GitHub issue creation not confirmed");
    return z
      .object({ number: z.number().int().positive().safe(), title: z.string() })
      .parse(created.value).number;
  }
  async head(d: Destination) {
    const result = await this.request(this.route(d) + "/git/ref/heads/" + branch.parse(d.branch));
    if (result.status === 404) return null;
    if (
      result.status === 409 &&
      z.object({ message: z.string() }).parse(result.value).message === "Git Repository is empty."
    )
      return null;
    const ref = z
      .object({ ref: z.string(), object: z.object({ type: z.literal("commit"), sha: oid }) })
      .parse(result.value);
    if (ref.ref !== "refs/heads/" + d.branch) throw Error("GitHub reference mismatch");
    return ref.object.sha;
  }
}

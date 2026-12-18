import { createPublicKey, verify, type KeyObject } from "node:crypto";
import { z } from "zod";

export const owner = z.string().regex(/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/);
export const repository = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,62}$/);
export const branch = z
  .string()
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,49}$/)
  .refine((v) => v !== "HEAD");
export const oid = z.string().regex(/^[a-f0-9]{40}$/);
const fingerprint = z.string().regex(/^[a-f0-9]{64}$/);
export const claims = z.strictObject({
  schema: z.literal(1),
  issuer: z.string().min(1).max(100),
  nonce: z.string().regex(/^[a-zA-Z0-9_-]{16,96}$/),
  run: z.string().min(1).max(256),
  product: z.string().min(1).max(256),
  version: z.string().regex(/^[1-9]\d*\.0\.0$/),
  packageFingerprint: fingerprint,
  owner,
  repository,
  visibility: z.enum(["private", "public"]),
  branch,
  previous: oid.nullable(),
  actions: z.union([
    z.tuple([z.literal("create"), z.literal("push")]),
    z.tuple([z.literal("push")]),
  ]),
  expires: z.iso.datetime(),
});
export type Claims = z.infer<typeof claims>;
export const reconciliation = z.strictObject({
  schema: z.literal(1),
  issuer: claims.shape.issuer,
  nonce: claims.shape.nonce,
  authorizationFingerprint: fingerprint,
  repositoryId: z.number().int().positive().safe(),
  expires: z.iso.datetime(),
});
export type Reconciliation = z.infer<typeof reconciliation>;
export type Signed<T> = { value: T; signature: string };
export function signingBytes(
  purpose: "publish" | "reconcile-create",
  value: Claims | Reconciliation,
) {
  const parsed = purpose === "publish" ? claims.parse(value) : reconciliation.parse(value);
  return Buffer.from(JSON.stringify(["halden-harness", purpose, parsed]));
}
export type Authority = {
  issuer: string;
  key: KeyObject | string;
  owners: readonly string[];
  public?: boolean;
};
export function authenticate<T extends Claims | Reconciliation>(
  purpose: "publish" | "reconcile-create",
  signed: Signed<T>,
  authority: Authority,
  now: number,
) {
  const bytes = signingBytes(purpose, signed.value);
  const key = typeof authority.key === "string" ? createPublicKey(authority.key) : authority.key;
  if (
    key.type !== "public" ||
    key.asymmetricKeyType !== "ed25519" ||
    signed.value.issuer !== authority.issuer ||
    Date.parse(signed.value.expires) <= now ||
    !/^[A-Za-z0-9_-]{86}$/.test(signed.signature) ||
    !verify(null, bytes, key, Buffer.from(signed.signature, "base64url"))
  )
    throw Error("Invalid or expired publication authorization");
}

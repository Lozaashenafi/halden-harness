import { createHmac, timingSafeEqual } from "node:crypto";
import type { IncomingHttpHeaders } from "node:http";

// Standard Webhooks header names. Sim Hours signs every call with these.
export const WEBHOOK_ID_HEADER = "webhook-id";
export const WEBHOOK_TIMESTAMP_HEADER = "webhook-timestamp";
export const WEBHOOK_SIGNATURE_HEADER = "webhook-signature";

export type AuthFailure = {
  status: number;
  code: string;
};

export type AuthConfig = {
  // The whsec_... signing secret that Sim Hours shows once.
  signingSecret: string;
  maxSignatureAgeSeconds: number;
};

function headerValue(
  headers: IncomingHttpHeaders,
  name: string,
): string | undefined {
  const value = headers[name];

  if (Array.isArray(value)) {
    return value[0];
  }

  return value;
}

/** Read and trim the webhook-id header value. */
export function getWebhookId(headers: IncomingHttpHeaders): string | undefined {
  const value = headerValue(headers, WEBHOOK_ID_HEADER)?.trim();
  return value && value.length > 0 ? value : undefined;
}

/**
 * Standard Webhooks secrets start with "whsec_" and hold base64 data.
 * The HMAC key is the decoded bytes. A secret without the prefix is used
 * as raw UTF-8 text, which keeps local tests and development simple.
 */
export function decodeSigningSecret(secret: string): Buffer {
  if (!secret.startsWith("whsec_")) {
    return Buffer.from(secret, "utf8");
  }

  const encoded = secret.slice("whsec_".length);

  if (encoded.length === 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) {
    throw new Error("Signing secret has an invalid whsec_ value.");
  }

  const key = Buffer.from(encoded, "base64");

  if (key.length === 0) {
    throw new Error("Signing secret has an invalid whsec_ value.");
  }

  return key;
}

/**
 * Build the Standard Webhooks v1 signature value (base64, no "v1," prefix).
 * Signed content: "<webhook-id>.<webhook-timestamp>.<raw body>".
 */
export function buildWebhookSignature(
  secret: string,
  webhookId: string,
  timestamp: string,
  rawBody: Buffer,
): string {
  const key = decodeSigningSecret(secret);
  const signedContent = Buffer.concat([
    Buffer.from(`${webhookId}.${timestamp}.`, "utf8"),
    rawBody,
  ]);

  return createHmac("sha256", key).update(signedContent).digest("base64");
}

function parseSignatureCandidates(header: string): Buffer[] {
  const candidates: Buffer[] = [];

  for (const rawToken of header.trim().split(/\s+/)) {
    if (rawToken.length === 0) {
      continue;
    }

    const separator = rawToken.indexOf(",");

    if (separator <= 0) {
      continue;
    }

    const version = rawToken.slice(0, separator).trim();
    const value = rawToken.slice(separator + 1).trim();

    if (version !== "v1" || value.length === 0) {
      continue;
    }

    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(value)) {
      continue;
    }

    const buffer = Buffer.from(value, "base64");

    if (buffer.length === 32) {
      candidates.push(buffer);
    }
  }

  return candidates;
}

/**
 * Verify the Standard Webhooks headers and the request signature.
 *
 * Headers:
 *   webhook-id: unique id for this call (used for deduplication)
 *   webhook-timestamp: unix seconds
 *   webhook-signature: "v1,<base64 HMAC-SHA256>"
 *
 * The signed content is "<webhook-id>.<webhook-timestamp>.<raw body>".
 * Timestamps more than the allowed age from now are rejected.
 */
export function checkWebhookSignature(
  headers: IncomingHttpHeaders,
  rawBody: Buffer,
  config: AuthConfig,
  nowMs: number = Date.now(),
): AuthFailure | null {
  const webhookId = getWebhookId(headers);
  const timestamp = headerValue(headers, WEBHOOK_TIMESTAMP_HEADER)?.trim();
  const signatureHeader = headerValue(
    headers,
    WEBHOOK_SIGNATURE_HEADER,
  )?.trim();

  if (!webhookId) {
    return { status: 401, code: "missing_webhook_id" };
  }

  if (!timestamp) {
    return { status: 401, code: "missing_webhook_timestamp" };
  }

  if (!signatureHeader) {
    return { status: 401, code: "missing_webhook_signature" };
  }

  if (!/^\d+$/.test(timestamp)) {
    return { status: 401, code: "invalid_timestamp" };
  }

  const timestampSeconds = Number(timestamp);

  if (!Number.isSafeInteger(timestampSeconds)) {
    return { status: 401, code: "invalid_timestamp" };
  }

  const nowSeconds = Math.floor(nowMs / 1000);

  if (Math.abs(nowSeconds - timestampSeconds) > config.maxSignatureAgeSeconds) {
    return { status: 401, code: "stale_timestamp" };
  }

  const candidates = parseSignatureCandidates(signatureHeader);

  if (candidates.length === 0) {
    return { status: 401, code: "invalid_signature" };
  }

  const expected = Buffer.from(
    buildWebhookSignature(
      config.signingSecret,
      webhookId,
      timestamp,
      rawBody,
    ),
    "base64",
  );

  const matched = candidates.some(
    (candidate) =>
      candidate.length === expected.length &&
      timingSafeEqual(candidate, expected),
  );

  if (!matched) {
    return { status: 401, code: "invalid_signature" };
  }

  return null;
}

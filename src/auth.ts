import { createHmac, timingSafeEqual } from "node:crypto";
import type { IncomingHttpHeaders } from "node:http";

export const TIMESTAMP_HEADER = "x-simhours-timestamp";
export const SIGNATURE_HEADER = "x-simhours-signature";

export type AuthFailure = {
  status: number;
  code: string;
  header?: string;
};

export type AuthConfig = {
  registrationSecret: string;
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

function timingSafeEquals(left: string, right: string): boolean {
  const leftBuffer = Buffer.from(left, "utf8");
  const rightBuffer = Buffer.from(right, "utf8");

  if (leftBuffer.length !== rightBuffer.length) {
    return false;
  }

  return timingSafeEqual(leftBuffer, rightBuffer);
}

/**
 * Check the Authorization header against the registration secret.
 */
export function checkBearerToken(
  headers: IncomingHttpHeaders,
  registrationSecret: string,
): AuthFailure | null {
  const authorization = headerValue(headers, "authorization");

  if (!authorization) {
    return { status: 401, code: "missing_authorization", header: "Bearer" };
  }

  const match = /^Bearer\s+(.+)$/i.exec(authorization.trim());

  if (!match) {
    return { status: 401, code: "invalid_authorization", header: "Bearer" };
  }

  const token = match[1].trim();

  if (!timingSafeEquals(token, registrationSecret)) {
    return { status: 401, code: "invalid_token", header: "Bearer" };
  }

  return null;
}

export function buildSignature(
  secret: string,
  timestamp: string,
  rawBody: Buffer,
): string {
  return createHmac("sha256", secret)
    .update(`${timestamp}.`)
    .update(rawBody)
    .digest("hex");
}

/**
 * Check the timestamp freshness and the HMAC-SHA256 request signature.
 *
 * The signed message is "<timestamp>.<raw request body>".
 */
export function checkSignature(
  headers: IncomingHttpHeaders,
  rawBody: Buffer,
  config: AuthConfig,
  nowMs: number = Date.now(),
): AuthFailure | null {
  const timestamp = headerValue(headers, TIMESTAMP_HEADER)?.trim();

  if (!timestamp) {
    return { status: 401, code: "missing_timestamp" };
  }

  if (!/^\d+$/.test(timestamp)) {
    return { status: 401, code: "invalid_timestamp" };
  }

  const timestampSeconds = Number(timestamp);
  const nowSeconds = Math.floor(nowMs / 1000);

  if (
    !Number.isSafeInteger(timestampSeconds) ||
    Math.abs(nowSeconds - timestampSeconds) > config.maxSignatureAgeSeconds
  ) {
    return { status: 401, code: "stale_timestamp" };
  }

  const provided = headerValue(headers, SIGNATURE_HEADER)?.trim();

  if (!provided) {
    return { status: 401, code: "missing_signature" };
  }

  const signature = provided.toLowerCase().startsWith("sha256=")
    ? provided.slice("sha256=".length)
    : provided;

  if (!/^[0-9a-f]{64}$/i.test(signature)) {
    return { status: 401, code: "invalid_signature" };
  }

  const expected = buildSignature(config.registrationSecret, timestamp, rawBody);
  const providedBuffer = Buffer.from(signature, "hex");
  const expectedBuffer = Buffer.from(expected, "hex");

  if (
    providedBuffer.length !== expectedBuffer.length ||
    !timingSafeEqual(providedBuffer, expectedBuffer)
  ) {
    return { status: 401, code: "invalid_signature" };
  }

  return null;
}

import { z } from "zod";
import type { OrderStatusResult, SubmitOrderResult } from "../types/order.js";

export const CONTRACT_VERSION = "1";
export const HARNESS_NAME = "halden-harness";
export const HARNESS_VERSION = "1.0.0";
export const REPO_URL = "https://github.com/Lozaashenafi/halden-harness";

/**
 * MCP tool metadata for the describe tool.
 *
 * The Factory contract response uses the fields from DescribeResult below,
 * not this metadata object.
 */
export const DESCRIBE_TOOL = {
  name: "describe",
  description:
    "Return the Factory contract v1 description of this harness: contract version, name, version, repo URL, harnesses, and models.",
};

/** Zod schema used by the MCP server to validate describe input. */
export const describeInputSchema = z.object({}).strict();

export type DescribeResult = {
  contract_version: "1";
  name: string;
  version: string;
  repo_url: string;
  harnesses: string[];
  models: string[];
};

export function describeHarness(): DescribeResult {
  return {
    contract_version: CONTRACT_VERSION,
    name: HARNESS_NAME,
    version: HARNESS_VERSION,
    repo_url: REPO_URL,
    harnesses: [HARNESS_NAME],
    models: [],
  };
}

const worldSchema = z
  .object({
    mcp_url: z.string().trim().min(1).max(2048),
    factory_token: z.string().min(1).max(4096),
    app_token: z.string().min(1).max(4096),
    webhook_secret: z.string().min(1).max(4096).optional(),
    inbound_url: z.string().trim().min(1).max(2048).optional(),
    inbound_secret: z.string().min(1).max(4096).optional(),
    expires_at: z.string().trim().min(1).max(256),
  })
  .strict();

const submitOrderBaseFields = {
  order_id: z.string().trim().min(1).max(256),
  run_id: z.string().trim().min(1).max(256),
  client_name: z.string().trim().min(1).max(500),
  request_text: z.string().min(1).max(100000),
  world: worldSchema,
  virtual_now: z.string().trim().min(1).max(256),
  model_gateway: z.record(z.string(), z.unknown()).optional(),
};

/**
 * Factory contract v1 submit_order input.
 *
 * product_id is required when kind is "change". For "new_product" it is
 * optional and defaults to order_id.
 */
export const submitOrderInputSchema = z.discriminatedUnion("kind", [
  z
    .object({
      ...submitOrderBaseFields,
      kind: z.literal("new_product"),
      product_id: z.string().trim().min(1).max(256).optional(),
    })
    .strict(),
  z
    .object({
      ...submitOrderBaseFields,
      kind: z.literal("change"),
      product_id: z.string().trim().min(1).max(256),
    })
    .strict(),
]);

export type SubmitOrderInput = z.infer<typeof submitOrderInputSchema>;

export const SUBMIT_ORDER_TOOL = {
  name: "submit_order",
  description:
    "Accept a Factory contract v1 order (new_product or change), store it, start background processing, and return an immediate acknowledgment. A repeated order_id returns the original acknowledgment and starts no new work.",
};

/** Zod schema used by the MCP server to validate order_status input. */
export const orderStatusInputSchema = z
  .object({
    order_id: z.string().trim().min(1).max(256),
  })
  .strict();

export const ORDER_STATUS_TOOL = {
  name: "order_status",
  description:
    "Return the current state of an order: state (queued, discovering, building, testing, deploying, live, failed), with optional stage, note and release.",
};

export const DELIVER_TOOL = {
  name: "deliver",
  description:
    "Accept one delivery for a live product and return its first result. A repeated request_id returns the first result and changes nothing.",
};

/** Factory contract v1 deliver input. */
export const deliverInputSchema = z
  .object({
    product_id: z.string().trim().min(1).max(256),
    request_id: z.string().trim().min(1).max(256),
    kind: z.string().trim().min(1).max(256),
    virtual_now: z.string().trim().min(1).max(256),
    payload: z.json(),
  })
  .strict();

export type { OrderStatusResult, SubmitOrderResult };

import { z } from "zod";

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

export const SUBMIT_ORDER_TOOL = {
  name: "submit_order",
  description:
    "Accept a delivery order, store it, start background processing, and return an immediate acknowledgment. Repeated order_id or request_id values return the original acknowledgment.",
};

/** Zod schema used by the MCP server to validate submit_order input. */
export const submitOrderInputSchema = z
  .object({
    order_id: z.string().trim().min(1).max(128),
    request_id: z.string().trim().min(1).max(128),
    customer_name: z.string().trim().min(1).max(200),
    delivery_address: z.string().trim().min(1).max(500),
    items: z
      .array(
        z
          .object({
            name: z.string().trim().min(1).max(200),
            quantity: z.number().int().min(1).max(1000),
          })
          .strict(),
      )
      .min(1)
      .max(100),
    notes: z.string().trim().max(1000).optional(),
  })
  .strict();

export const ORDER_STATUS_TOOL = {
  name: "order_status",
  description:
    "Return the current persisted status of an order, including timestamps and any stored processing error.",
};

/** Zod schema used by the MCP server to validate order_status input. */
export const orderStatusInputSchema = z
  .object({
    order_id: z.string().trim().min(1).max(128),
  })
  .strict();

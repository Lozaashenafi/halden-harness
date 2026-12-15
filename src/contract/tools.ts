import { z } from "zod";

export const HARNESS_NAME = "halden-harness";
export const HARNESS_VERSION = "1.0.0";

export type ToolDescription = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
};

/**
 * Tool catalog for the Factory contract.
 *
 * Only tools that are implemented and callable are listed here.
 * submit_order, order_status, and deliver are added in later steps.
 */
export const SUPPORTED_TOOLS: ToolDescription[] = [
  {
    name: "describe",
    description:
      "Return the harness name and version. Also list the Factory contract tools this harness currently supports, with each tool's description and input schema.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
];

export const DESCRIBE_TOOL = SUPPORTED_TOOLS[0];

/** Zod schema used by the MCP server to validate describe input. */
export const describeInputSchema = z.object({}).strict();

export type DescribeResult = {
  name: string;
  version: string;
  tools: ToolDescription[];
};

export function describeHarness(): DescribeResult {
  return {
    name: HARNESS_NAME,
    version: HARNESS_VERSION,
    tools: SUPPORTED_TOOLS,
  };
}

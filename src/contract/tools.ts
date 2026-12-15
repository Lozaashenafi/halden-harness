import { z } from "zod";

export const CONTRACT_VERSION = "1";
export const HARNESS_NAME = "halden-harness";
export const HARNESS_VERSION = "1.0.0";
export const REPO_URL = "https://github.com/Lozaashenafi/halden-harness";

/**
 * MCP tool metadata for the describe tool.
 *
 * The Factory contract response uses the fields from DefineResult below,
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

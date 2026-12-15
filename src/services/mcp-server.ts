import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  DESCRIBE_TOOL,
  HARNESS_NAME,
  HARNESS_VERSION,
  describeHarness,
  describeInputSchema,
} from "../contract/tools.js";

/**
 * Build an MCP server that exposes only the implemented Factory tools.
 * A new server is created for each HTTP request because the front door
 * runs in stateless mode.
 */
export function createHarnessMcpServer(): McpServer {
  const server = new McpServer({
    name: HARNESS_NAME,
    version: HARNESS_VERSION,
  });

  server.registerTool(
    DESCRIBE_TOOL.name,
    {
      title: "Describe harness",
      description: DESCRIBE_TOOL.description,
      inputSchema: describeInputSchema,
    },
    async () => {
      const result = describeHarness();

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(result),
          },
        ],
      };
    },
  );

  return server;
}

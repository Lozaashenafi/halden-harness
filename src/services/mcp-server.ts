import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { DeliveryManager } from "../core/delivery-handler.js";
import type { OrderManager } from "../core/order-manager.js";
import {
  DELIVER_TOOL,
  DESCRIBE_TOOL,
  HARNESS_NAME,
  HARNESS_VERSION,
  ORDER_STATUS_TOOL,
  SUBMIT_ORDER_TOOL,
  deliverInputSchema,
  describeHarness,
  describeInputSchema,
  orderStatusInputSchema,
  submitOrderInputSchema,
} from "../contract/tools.js";

/**
 * Build an MCP server that exposes the implemented Factory contract tools.
 * A new server is created for each HTTP request because the front door
 * runs in stateless mode. The managers are shared by all requests.
 */
export function createHarnessMcpServer(
  orderManager: Pick<OrderManager,"submitOrder"|"getOrderStatus">,
  deliveryManager: Pick<DeliveryManager,"deliver">,
): McpServer {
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

  server.registerTool(
    SUBMIT_ORDER_TOOL.name,
    {
      title: "Submit order",
      description: SUBMIT_ORDER_TOOL.description,
      inputSchema: submitOrderInputSchema,
    },
    async (args) => {
      const input = submitOrderInputSchema.parse(args);
      const acknowledgment = orderManager.submitOrder(input);

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(acknowledgment),
          },
        ],
      };
    },
  );

  server.registerTool(
    ORDER_STATUS_TOOL.name,
    {
      title: "Order status",
      description: ORDER_STATUS_TOOL.description,
      inputSchema: orderStatusInputSchema,
    },
    async (args) => {
      const input = orderStatusInputSchema.parse(args);
      const status = orderManager.getOrderStatus(input.order_id);

      if (!status) {
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify({ state: "failed", note: "Order not found." }),
            },
          ],
        };
      }

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(status),
          },
        ],
      };
    },
  );

  server.registerTool(
    DELIVER_TOOL.name,
    {
      title: "Deliver request",
      description: DELIVER_TOOL.description,
      inputSchema: deliverInputSchema,
    },
    async (args) => {
      const input = deliverInputSchema.parse(args);
      const result = await deliveryManager.deliver(input);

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

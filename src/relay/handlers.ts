import {
  deliverInputSchema,
  describeHarness,
  orderStatusInputSchema,
  submitOrderInputSchema,
} from "../contract/tools.js";

export type RelayHandlerContext = {
  orderManager: any;
  deliveryManager: any;
  describe?: () => unknown;
  handleWebhook?: (event: {
    webhookId?: string;
    type?: string;
    data?: unknown;
  }) => Promise<unknown>;
};

export async function executeRelayHarnessTool(
  tool: string | undefined,
  args: unknown,
  context: RelayHandlerContext,
): Promise<unknown> {
  if (typeof tool !== "string" || tool.trim().length === 0) {
    throw new Error("Relay call item is missing a tool name.");
  }

  switch (tool) {
    case "describe": {
      const describe = context.describe ?? describeHarness;
      return describe();
    }
    case "submit_order": {
      const input = submitOrderInputSchema.parse(args ?? {});
      return context.orderManager.submitOrder(input);
    }
    case "order_status": {
      const input = orderStatusInputSchema.parse(args ?? {});
      const status = context.orderManager.getOrderStatus(input.order_id);
      if (!status) {
        return { state: "failed", note: "Order not found." };
      }
      return status;
    }
    case "deliver": {
      const input = deliverInputSchema.parse(args ?? {});
      return context.deliveryManager.deliver(input);
    }
    default:
      throw new Error(`Unsupported relay tool: ${tool}`);
  }
}

export async function handleRelayCallItem(
  item: { tool?: string; args?: unknown; request?: unknown },
  context: RelayHandlerContext,
): Promise<unknown> {
  const args = item.args !== undefined ? item.args : item.request;
  return executeRelayHarnessTool(item.tool, args, context);
}
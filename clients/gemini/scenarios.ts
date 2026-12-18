import type { OrderInput } from "../../src/types/order.js";

// Fictional client data only. The world binding and credentials are held by
// the trusted local adapter, not by the external Gemini client.
export const discoveryInstruction = [
  "Discover the permitted MCP tools, then submit the one pre-bound fictional library order using no arguments.",
  "Use only the order provided by the trusted adapter. Do not invent or change its order ID or fields, and do not request credentials.",
].join(" ");

export const deliveryInstruction = [
  "Poll the fictional order status, then request one supported copy.request delivery with fictional data,",
  "submit the same delivery again to test duplicate handling, report the results, and finish with a plain-text summary.",
].join(" ");

export function fictionalLibraryOrder(world: OrderInput["world"]): OrderInput {
  return {
    run_id: "gemini-integration-run",
    order_id: "gemini-library-order",
    kind: "new_product",
    client_name: "Fictional Fern Library",
    request_text: "Fulfil fictional book reservations.",
    virtual_now: "2026-01-02T12:00:00Z",
    world,
  };
}

export function fictionalDeliveries(productId: string) {
  const base = {
    product_id: productId,
    kind: "copy.request",
    virtual_now: "2026-01-02T12:00:00Z",
  };
  return [
    { ...base, request_id: "gemini-delivery-1", payload: { isbn: "Fictional Title", reservation: "gemini-hold-1", stock: 2 } },
    { ...base, request_id: "gemini-delivery-2", payload: { isbn: "Fictional Title", reservation: "gemini-hold-2", stock: 1 } },
  ];
}

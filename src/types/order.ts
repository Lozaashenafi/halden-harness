export type OrderKind = "new_product" | "change";

export type WorldContext = {
  mcp_url: string;
  factory_token: string;
  app_token: string;
  webhook_secret?: string;
  inbound_url?: string;
  inbound_secret?: string;
  expires_at: string;
};

export type ModelGateway = Record<string, unknown>;

type OrderInputBase = {
  order_id: string;
  run_id: string;
  client_name: string;
  request_text: string;
  world: WorldContext;
  virtual_now: string;
  model_gateway?: ModelGateway;
};

export type NewProductOrderInput = OrderInputBase & {
  kind: "new_product";
  product_id?: string;
};

export type ChangeOrderInput = OrderInputBase & {
  kind: "change";
  product_id: string;
};

export type OrderInput = NewProductOrderInput | ChangeOrderInput;

/** States defined by Factory contract v1 for order_status. */
export type OrderState =
  | "queued"
  | "discovering"
  | "building"
  | "testing"
  | "deploying"
  | "live"
  | "failed";

/** Factory contract v1 submit_order output. */
export type SubmitOrderResult = {
  accepted: boolean;
  product_id?: string;
  message?: string;
};

/** Factory contract v1 order_status output. */
export type OrderStatusResult = {
  state: OrderState;
  stage?: string;
  note?: string;
  release?: string;
};

export type OrderStatusUpdate = Partial<OrderStatusResult>;

export type OrderRecord = {
  order: OrderInput;
  /** For new_product this defaults to order_id. For change it is required. */
  product_id: string;
  state: OrderState;
  stage?: string;
  note?: string;
  release?: string;
  acknowledgment: SubmitOrderResult;
  created_at: string;
  updated_at: string;
};

export type OrderProcessorContext = {
  updateStatus: (update: OrderStatusUpdate) => void;
};

export type OrderProcessor = (
  order: OrderInput,
  context: OrderProcessorContext,
) => void | Promise<void>;

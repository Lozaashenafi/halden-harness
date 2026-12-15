export type OrderItem = {
  name: string;
  quantity: number;
};

export type OrderInput = {
  order_id: string;
  request_id: string;
  customer_name: string;
  delivery_address: string;
  items: OrderItem[];
  notes?: string;
};

export type OrderStatus =
  | "accepted"
  | "processing"
  | "completed"
  | "failed";

export type SubmitOrderResult = {
  order_id: string;
  request_id: string;
  status: "accepted";
};

export type OrderError = {
  message: string;
};

export type OrderRecord = {
  order: OrderInput;
  status: OrderStatus;
  acknowledgment: SubmitOrderResult;
  created_at: string;
  updated_at: string;
  error?: OrderError;
};

export type OrderStatusResult = {
  order_id: string;
  request_id: string;
  status: OrderStatus;
  created_at: string;
  updated_at: string;
  error?: OrderError;
};

export type OrderProcessor = (order: OrderInput) => void | Promise<void>;

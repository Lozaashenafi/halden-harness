/**
 * Types for the real Factory world MCP tools.
 * These are production types and do not import simulator code.
 */

export type WorldPerson = {
  id: string;
  name?: string;
  role?: string;
};

export type WorldView = {
  brief?: string;
  client_name?: string;
  people?: WorldPerson[];
  virtual_time?: string;
  phase?: string;
};

export type WorldKitPart = {
  name: string;
  list_price: number;
};

export type WorldOrderLine = {
  line_id?: string;
  name?: string;
  price_paid?: number;
  remaining?: number;
  refunded?: number;
  credited?: number;
  final_sale?: boolean;
  kit_parts?: WorldKitPart[];
  already_refunded?: number;
};

export type WorldOrder = {
  order_id: string;
  order_number?: string;
  customer_id?: string;
  customer_email?: string;
  customer_name?: string;
  gift?: boolean;
  delivered_at?: string;
  shipping_fee?: number;
  open_dispute?: boolean;
  lines?: WorldOrderLine[];
  already_refunded?: number;
  shipping_line?: WorldOrderLine;
  amounts_minor?: boolean;
};

export type WorldTicket = {
  ticket_id: string;
  order_id?: string;
  customer_id?: string;
  customer_email?: string;
  order_number?: string;
  subject?: string;
  message?: string;
  request_type?: string;
  condition?: string;
  incomplete_items?: string[];
  returned_items?: string[];
  replacement_declined?: boolean;
};

export type WorldBuildRelease = {
  version: string;
  product_id?: string;
  repo_url?: string;
  commit_sha?: string;
  image_digest?: string;
  webhook_url?: string;
  endpoints?: Record<string, string>;
  notes?: string;
};

export type WorldBuildCompleteResult = {
  order_id?: string;
  product_id?: string;
  version?: string;
  seq?: number;
  repeat?: boolean;
};

export type WorldChangeLiveResult = {
  order_id?: string;
  version?: string;
  seq?: number;
};

export type WorldApprovalRequestResult = {
  approval_id?: string;
  status?: string;
};

export type WorldReplacementResult = {
  replacement_id?: string;
  status?: string;
};

export type WorldReturnsResult = {
  count?: number;
  returns?: number;
};

/**
 * Shared simulator types.
 *
 * These types describe the local Sim Hours replacement only.
 * They are not Factory contract v1 schemas.
 */

export type SimPerson = {
  id: string;
  name: string;
  role: string;
};

export type WorldKitPart = {
  name: string;
  list_price: number;
};

export type WorldOrderLine = {
  line_id: string;
  name: string;
  price_paid: number;
  final_sale?: boolean;
  kit_parts?: WorldKitPart[];
  already_refunded?: number;
};

export type WorldOrder = {
  order_id: string;
  order_number: string;
  customer_email: string;
  customer_name: string;
  gift: boolean;
  delivered_at: string;
  shipping_fee: number;
  customer_id?: string;
  shipping_used?: number;
  open_dispute: boolean;
  lines: WorldOrderLine[];
  already_refunded?: number;
};

export type WorldTicket = {
  ticket_id: string;
  customer_email: string;
  order_number?: string;
  subject?: string;
  message: string;
  request_type?: "refund" | "credit" | "exchange" | "replacement" | "cash_refund";
  condition?: "unused" | "defective" | "damaged" | "worn";
  returned_items?: string[];
  replacement_declined?: boolean;
};

export type ApprovalRecord = {
  approval_id: string;
  ticket_id?: string;
  channel: string;
  amount: number;
  summary: string;
  status: "pending" | "approved" | "rejected";
  decision?: "approved" | "rejected";
  decided_by?: string;
  created_at?: string;
};

export type MoneyAction = {
  id: string;
  order_id: string;
  amount: number;
  idempotency_key: string;
  ticket_id?: string;
  at?: string;
};

export type ServiceState = {
  orders: Record<string, WorldOrder>;
  orderNumberToId: Record<string, string>;
  tickets: Record<string, WorldTicket>;
  customerReturns: Record<string, string[]>;
  outOfStockItems: string[];
  refunds: MoneyAction[];
  credits: MoneyAction[];
  exchanges: Array<{
    id: string;
    order_id: string;
    items?: string[];
    idempotency_key: string;
    at?: string;
  }>;
  replacements: Array<{
    id: string;
    order_id: string;
    items?: string[];
    status: string;
    idempotency_key: string;
    at?: string;
  }>;
  labels: Array<{
    id: string;
    order_id: string;
    mode: string;
    idempotency_key: string;
    at?: string;
  }>;
  approvals: Record<string, ApprovalRecord>;
  teamchatPosts: Array<{
    channel: string;
    text: string;
    idempotency_key: string;
    at?: string;
  }>;
  helpdeskReplies: Array<{
    ticket_id: string;
    body: string;
    idempotency_key?: string;
    at?: string;
  }>;
  helpdeskNotes: Array<{
    ticket_id: string;
    note: string;
    idempotency_key?: string;
    at?: string;
  }>;
  helpdeskStatus: Record<string, string>;
  idempotency: Record<string, unknown>;
  actionLog: Array<Record<string, unknown>>;
  duplicateIdempotencyCalls: number;
};

export type WorldCall = {
  tool: string;
  role: "factory" | "app";
  args: Record<string, unknown>;
  ok: boolean;
  at: string;
};

export type BuildRelease = {
  order_id: string;
  product_id: string;
  version: string;
  repo_url?: string;
  commit_sha?: string;
  image_digest?: string;
  webhook_url?: string;
  endpoints?: Record<string, string>;
  notes?: string;
};

export type ChangeLiveReport = {
  order_id: string;
  version: string;
  commit_sha?: string;
  endpoints?: Record<string, string>;
};

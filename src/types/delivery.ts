import type { OrderInput } from "./order.js";

export type DeliveryStatus =
  | "accepted"
  | "processing"
  | "delivered"
  | "failed";

export type DeliveryError = {
  message: string;
};

export type DeliveryAuditOutcome =
  | "started"
  | "completed"
  | "skipped"
  | "failed";

export type DeliveryAuditEntry = {
  at: string;
  stage: string;
  action: string;
  outcome: DeliveryAuditOutcome;
  detail?: string;
};

export type DeliveryContext = {
  order: OrderInput;
  deadline_at: string;
  practice: boolean;
  client_info?: Record<string, unknown>;
  services?: unknown;
  mold?: unknown;
  release?: unknown;
  change_orders?: unknown;
  approval_granted?: boolean;
};

/**
 * External workflow steps for a delivery.
 *
 * Required integrations: discoverServices, createMold, recordRelease,
 * and deliverOrder. Other steps run only when an adapter is configured.
 * A missing required adapter makes the delivery fail instead of
 * pretending that the step succeeded.
 */
export type DeliveryIntegrations = {
  gatherClientInfo?: (
    context: DeliveryContext,
  ) => Promise<Record<string, unknown> | undefined> | Record<string, unknown> | undefined;
  discoverServices?: (context: DeliveryContext) => Promise<unknown> | unknown;
  createMold?: (context: DeliveryContext) => Promise<unknown> | unknown;
  recordRelease?: (context: DeliveryContext) => Promise<unknown> | unknown;
  applyChangeOrders?: (context: DeliveryContext) => Promise<unknown> | unknown;
  requestApproval?: (context: DeliveryContext) => Promise<boolean> | boolean;
  deliverOrder?: (context: DeliveryContext) => Promise<unknown> | unknown;
};

export type RefundContext = {
  order: OrderInput;
  delivery_error: string;
  at: string;
};

export type RefundDecision = {
  refund: boolean;
  amount?: number;
  reason?: string;
};

export type RefundPolicy = (
  context: RefundContext,
) => Promise<RefundDecision> | RefundDecision;

export type RefundProvider = (
  context: RefundContext,
  decision: RefundDecision,
) => Promise<unknown> | unknown;

export type DeliveryRefund = {
  decision: RefundDecision;
  applied: boolean;
  error?: string;
};

export type DeliveryResult = {
  order_id: string;
  request_id: string;
  status: DeliveryStatus;
  created_at: string;
  updated_at: string;
  delivered_at?: string;
  error?: DeliveryError;
};

export type DeliveryRecord = DeliveryResult & {
  deadline_at: string;
  audit: DeliveryAuditEntry[];
  refund?: DeliveryRefund;
  services?: unknown;
  mold?: unknown;
  release?: unknown;
  change_orders?: unknown;
  approval_granted?: boolean;
};

export type DeliverOutcome =
  | { ok: true; result: DeliveryResult }
  | { ok: false; error: "order_not_found" | "order_not_ready" };

/** Factory contract v1 deliver input. */
export type DeliverInput = {
  product_id: string;
  request_id: string;
  kind: string;
  virtual_now: string;
  payload: unknown;
};

export type DeliverStatus = "handled" | "deferred" | "rejected";

/** Factory contract v1 deliver output. */
export type DeliverResult = {
  request_id: string;
  status: DeliverStatus;
  served_by_version?: string;
  summary?: string;
};

export type DeliveryHandlerResult = Omit<DeliverResult, "request_id">;

export type DeliveryHandler = (
  input: DeliverInput,
) => Promise<DeliveryHandlerResult> | DeliveryHandlerResult;

export type DeliveryRecord = {
  result: DeliverResult;
  /** SHA-256 of canonical input; absent only on pre-M6 persisted rows. */
  request_fingerprint?: string;
  product_id: string;
  kind: string;
  virtual_now: string;
  created_at: string;
  updated_at: string;
};

/**
 * Refund policy types for the generic refund utility.
 *
 * Refund decisions are product logic, not part of Factory contract v1.
 * The order value is kept as unknown so the utility is not tied to the
 * factory order shape.
 */
export type RefundContext = {
  order: unknown;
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

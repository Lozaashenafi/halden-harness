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

export type RelayItemKind = "call" | "health" | "webhook" | "probe";

export type RelayConfig = {
  relayKey: string;
  key: string;
  relayUrl: string;
  url: string;
  waitSeconds: number;
  waitS: number;
  wait_s: number;
};

export type RelayItem = {
  message_id: string;
  run_id?: string;
  kind: RelayItemKind;
  tool?: string;
  args?: unknown;
  webhook_id?: string;
  type?: string;
  data?: unknown;
  in_reply_to?: string;
  request?: unknown;
  sent_wall_ms?: number;
  deadline?: number;
  deadline_ms?: number;
  deadline_s?: number;
  deadline_at?: string;
  raw?: unknown;
};

export type RelayReply = {
  message_id: string;
  output?: unknown;
  error?: unknown;
};

export type RelayWebhookSendParams = {
  run_id: string;
  webhook_id: string;
  type: string;
  data?: unknown;
  in_reply_to?: string;
};

export type RelayHandlerContext = {
  orderManager: any;
  deliveryManager: any;
  describe?: () => unknown;
  active?: () => { b: { run: string } } | undefined;
  hasRun?: (run: string) => boolean;
  handleWebhook?: (event: {
    runId?: string;
    webhookId?: string;
    type?: string;
    data?: unknown;
  }) => Promise<unknown>;
};

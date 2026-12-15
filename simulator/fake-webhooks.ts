import { buildWebhookSignature } from "../src/auth.js";
import type { FakeWorld } from "./fake-world.js";

export type WebhookAttempt = {
  attempt: number;
  status: number;
  ms: number;
  ok: boolean;
};

export type WebhookSendResult = {
  webhookId: string;
  type: string;
  eventKey: string;
  body: string;
  attempts: WebhookAttempt[];
  finalStatus: number;
  succeeded: boolean;
};

export type SendWebhookOptions = {
  webhookId?: string;
  secret?: string;
  timestamp?: number;
  retryDelaysMs?: number[];
};

export type FakeWebhookServiceOptions = {
  world?: FakeWorld;
  secret: string;
};

/**
 * Local fake webhook sender.
 *
 * It signs events with Standard Webhooks headers and retries a failed
 * delivery with the same webhook-id and body. The contract retry delays are
 * +5 s, +30 s and +2 min. Local tests use shorter delays by default.
 */
export class FakeWebhookService {
  readonly secret: string;
  readonly world?: FakeWorld;
  sent: Array<{ webhookId: string; type: string; data: unknown; attempts: WebhookAttempt[] }> = [];
  private counter = 0;

  constructor(options: FakeWebhookServiceOptions) {
    this.secret = options.secret;
    this.world = options.world;
  }

  nextWebhookId(prefix = "wh-event"): string {
    this.counter += 1;
    return `${prefix}-${this.counter}`;
  }

  async sendApprovalDecided(
    targetUrl: string,
    data: {
      approval_id: string;
      subject: string;
      amount: number;
      decision: "approved" | "rejected";
      by: string;
      event_id?: string;
    },
    options: SendWebhookOptions = {},
  ): Promise<WebhookSendResult> {
    if (this.world) {
      const approval = this.world.live.approvals[data.approval_id];
      if (approval) {
        approval.status = data.decision;
        approval.decision = data.decision;
        approval.decided_by = data.by;
      }
    }
    return this.send(targetUrl, "approval.decided", data, options);
  }

  async sendRefundSettled(
    targetUrl: string,
    data: {
      refund_id: string;
      order_id: string;
      amount: number;
      status: string;
      event_id?: string;
    },
    options: SendWebhookOptions = {},
  ): Promise<WebhookSendResult> {
    return this.send(targetUrl, "refund.settled", data, options);
  }

  async send(
    targetUrl: string,
    type: string,
    data: Record<string, unknown>,
    options: SendWebhookOptions = {},
  ): Promise<WebhookSendResult> {
    const webhookId = options.webhookId ?? this.nextWebhookId();
    const body = JSON.stringify({
      type,
      timestamp: new Date().toISOString(),
      data,
    });
    const retryDelaysMs = options.retryDelaysMs ?? [50, 100];
    const attempts: WebhookAttempt[] = [];
    let finalStatus = 0;

    for (let index = 0; index <= retryDelaysMs.length; index += 1) {
      const attemptNumber = index + 1;
      const timestamp = String(
        options.timestamp ?? Math.floor(Date.now() / 1000),
      );
      const secret = options.secret ?? this.secret;
      const started = Date.now();

      let status = 0;
      try {
        const response = await fetch(targetUrl, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
            "webhook-id": webhookId,
            "webhook-timestamp": timestamp,
            "webhook-signature": `v1,${buildWebhookSignature(
              secret,
              webhookId,
              timestamp,
              Buffer.from(body, "utf8"),
            )}`,
          },
          body,
        });
        status = response.status;
        await response.text();
      } catch {
        status = 0;
      }

      const ok = status >= 200 && status < 300;
      attempts.push({ attempt: attemptNumber, status, ms: Date.now() - started, ok });
      finalStatus = status;

      if (ok) {
        break;
      }

      if (index < retryDelaysMs.length && retryDelaysMs[index]! > 0) {
        await new Promise((resolve) => setTimeout(resolve, retryDelaysMs[index]));
      }
    }

    const succeeded = finalStatus >= 200 && finalStatus < 300;
    this.sent.push({ webhookId, type, data, attempts });

    return {
      webhookId,
      type,
      eventKey: this.eventKey(type, data),
      body,
      attempts,
      finalStatus,
      succeeded,
    };
  }

  eventKey(type: string, data: Record<string, unknown>): string {
    if (type === "approval.decided") {
      return `approval:${String(data.approval_id ?? "")}:${String(data.decision ?? "")}`;
    }
    if (type === "refund.settled") {
      return `refund:${String(data.refund_id ?? "")}:${String(data.status ?? "")}:${String(data.amount ?? "")}`;
    }
    return `${type}:${JSON.stringify(data)}`;
  }
}

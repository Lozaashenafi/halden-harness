import type {
  DeliveryRefund,
  RefundContext,
  RefundDecision,
  RefundPolicy,
  RefundProvider,
} from "../types/delivery.js";

/**
 * Applies a configured refund policy to a failed delivery.
 *
 * Without a policy, no refund is granted and the decision says so.
 * Without a provider, a refund decision is recorded but not applied.
 * The engine never reports a refund as applied unless the provider
 * completes without an error.
 */
export class RefundEngine {
  private readonly policy?: RefundPolicy;
  private readonly provider?: RefundProvider;

  constructor(options: {
    policy?: RefundPolicy;
    provider?: RefundProvider;
  } = {}) {
    this.policy = options.policy;
    this.provider = options.provider;
  }

  async evaluate(context: RefundContext): Promise<DeliveryRefund> {
    if (!this.policy) {
      return {
        decision: {
          refund: false,
          reason: "No refund policy is configured.",
        },
        applied: false,
      };
    }

    let decision: RefundDecision;

    try {
      decision = await this.policy(context);
    } catch (error) {
      return {
        decision: {
          refund: false,
          reason: "Refund policy failed.",
        },
        applied: false,
        error: safeMessage(error, "Refund policy failed."),
      };
    }

    if (!decision.refund) {
      return { decision, applied: false };
    }

    if (!this.provider) {
      return {
        decision,
        applied: false,
        error: "Refund provider is not configured.",
      };
    }

    try {
      await this.provider(context, decision);
      return { decision, applied: true };
    } catch (error) {
      return {
        decision,
        applied: false,
        error: safeMessage(error, "Refund provider failed."),
      };
    }
  }
}

function safeMessage(error: unknown, fallback: string): string {
  const raw =
    error instanceof Error && error.message.length > 0 ? error.message : fallback;
  const singleLine = raw.replace(/\s+/g, " ").trim();
  return (singleLine || fallback).slice(0, 300);
}

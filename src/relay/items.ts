import type { RelayItem, RelayItemKind } from "./types.js";

const VALID_KINDS: readonly RelayItemKind[] = ["call", "health", "webhook", "probe"];

export function isRelayItemKind(value: unknown): value is RelayItemKind {
  return typeof value === "string" && VALID_KINDS.includes(value as RelayItemKind);
}

export function parseRelayItem(value: unknown): RelayItem {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Relay item must be an object.");
  }

  const raw = value as Record<string, unknown>;
  const messageId = raw.message_id;

  if (typeof messageId !== "string" || messageId.trim().length === 0) {
    throw new Error("Relay item message_id must be a non-empty string.");
  }

  const kindRaw = raw.kind;
  if (!isRelayItemKind(kindRaw)) {
    throw new Error("Relay item kind must be call, health, webhook, or probe.");
  }

  const item: RelayItem = {
    message_id: messageId,
    kind: kindRaw,
    raw: value,
  };

  if (typeof raw.run_id === "string") item.run_id = raw.run_id;

  if (typeof raw.tool === "string") item.tool = raw.tool;
  if (raw.args !== undefined) item.args = raw.args;
  if (typeof raw.webhook_id === "string") item.webhook_id = raw.webhook_id;
  if (typeof raw.type === "string") item.type = raw.type;
  if (raw.data !== undefined) item.data = raw.data;
  if (typeof raw.in_reply_to === "string") item.in_reply_to = raw.in_reply_to;
  if (raw.request !== undefined) item.request = raw.request;

  if (typeof raw.sent_wall_ms === "number" && Number.isFinite(raw.sent_wall_ms)) {
    item.sent_wall_ms = raw.sent_wall_ms;
  }

  if (typeof raw.deadline === "number" && Number.isFinite(raw.deadline)) {
    item.deadline = raw.deadline;
  }
  if (typeof raw.deadline_ms === "number" && Number.isFinite(raw.deadline_ms)) {
    item.deadline_ms = raw.deadline_ms;
  }
  if (typeof raw.deadline_s === "number" && Number.isFinite(raw.deadline_s)) {
    item.deadline_s = raw.deadline_s;
  }
  if (typeof raw.deadline_at === "string") item.deadline_at = raw.deadline_at;

  return item;
}

export function relayItemDeadlineMs(item: RelayItem, now: number = Date.now()): number | undefined {
  if (typeof item.deadline === "number") {
    return item.deadline > 1e12 ? item.deadline : item.deadline + (item.sent_wall_ms ?? now);
  }

  if (typeof item.deadline_at === "string") {
    const parsed = Date.parse(item.deadline_at);
    if (Number.isFinite(parsed)) return parsed;
  }

  const base = item.sent_wall_ms ?? now;

  if (typeof item.deadline_ms === "number") {
    return item.deadline_ms > 1e12 ? item.deadline_ms : base + item.deadline_ms;
  }

  if (typeof item.deadline_s === "number") {
    return base + item.deadline_s * 1000;
  }

  return undefined;
}

export function isRelayItemExpired(item: RelayItem, now: number = Date.now()): boolean {
  const deadline = relayItemDeadlineMs(item, now);
  return typeof deadline === "number" && now > deadline;
}
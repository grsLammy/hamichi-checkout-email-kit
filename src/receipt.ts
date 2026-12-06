import { applyCheckoutEmailEvent, type ApplyCheckoutEmailOptions, type ApplyCheckoutEmailResult } from "./events.ts";
import type { BuyerRecord } from "./buyer.ts";
import { createMemoryIdempotencyStore, receiptClaimKey, type IdempotencyStore } from "./idempotency.ts";

export const DEFAULT_LEASE_MS = 60_000;

export type SendReceiptResult =
  | { kind: "sent"; buyer: BuyerRecord }
  | { kind: "already_sent"; sessionId: string }
  | { kind: "in_progress"; sessionId: string }
  | { kind: "missing_email"; buyer: BuyerRecord };

/**
 * Call your mail provider exactly once per Checkout Session.
 * `send` is provider-agnostic: pass Resend, Nodemailer, SES, or a no-op for tests.
 * If `send` throws, the claim is released so Stripe's retry (or yours) can try again.
 * Key anything `send` writes by `buyer.sessionId`.
 */
export type SendReceiptClaimResult = Exclude<SendReceiptResult, { kind: "missing_email" }>;

export async function sendReceiptOnce(options: {
  buyer: BuyerRecord & { email: string };
  send: (buyer: BuyerRecord) => Promise<void>;
  store?: IdempotencyStore;
  /** How long a claim is held before another instance may take over. Default 60s. */
  leaseMs?: number;
}): Promise<SendReceiptClaimResult>;
export async function sendReceiptOnce(options: {
  buyer: BuyerRecord;
  send: (buyer: BuyerRecord) => Promise<void>;
  store?: IdempotencyStore;
  /** How long a claim is held before another instance may take over. Default 60s. */
  leaseMs?: number;
}): Promise<SendReceiptResult>;
export async function sendReceiptOnce(options: {
  buyer: BuyerRecord;
  send: (buyer: BuyerRecord) => Promise<void>;
  store?: IdempotencyStore;
  leaseMs?: number;
}): Promise<SendReceiptResult> {
  if (!options.buyer.email) return { kind: "missing_email", buyer: options.buyer };

  const store = options.store ?? createMemoryIdempotencyStore();
  const key = receiptClaimKey(options.buyer.sessionId);
  const leaseMs = options.leaseMs ?? DEFAULT_LEASE_MS;
  const claim = await store.claim(key, leaseMs);
  if (claim === "duplicate") return { kind: "already_sent", sessionId: options.buyer.sessionId };
  if (claim === "in_progress") return { kind: "in_progress", sessionId: options.buyer.sessionId };

  try {
    await options.send(options.buyer);
    await store.complete(key);
    return { kind: "sent", buyer: options.buyer };
  } catch (error) {
    await store.release(key);
    throw error;
  }
}

export type HandleCheckoutEmailResult =
  | ApplyCheckoutEmailResult
  | { kind: "sent"; buyer: BuyerRecord; eventId: string }
  | { kind: "already_sent"; sessionId: string; eventId: string; buyer: BuyerRecord }
  | { kind: "in_progress"; sessionId: string; eventId: string };

export interface HandleCheckoutEmailOptions extends ApplyCheckoutEmailOptions {
  event: unknown;
  send: (buyer: BuyerRecord) => Promise<void>;
  store?: IdempotencyStore;
  leaseMs?: number;
}

/**
 * After you have verified the webhook signature (the Webhook Kit does that),
 * pass the Event here. This resolves the buyer, waits for async payments, and
 * sends the receipt once per Checkout Session, including when
 * `checkout.session.completed` and `checkout.session.async_payment_succeeded`
 * both arrive, or when Stripe retries.
 */
export async function handleCheckoutEmail(options: HandleCheckoutEmailOptions): Promise<HandleCheckoutEmailResult> {
  const { event, send, store, leaseMs, ...resolve } = options;
  const applied = await applyCheckoutEmailEvent(event, resolve);
  if (applied.kind !== "ready") return applied;

  const sent = await sendReceiptOnce({
    buyer: applied.buyer,
    send,
    ...(store ? { store } : {}),
    ...(leaseMs !== undefined ? { leaseMs } : {}),
  });
  // "ready" already requires buyer.email, so sendReceiptOnce cannot return missing_email here.
  if (sent.kind === "sent") return { kind: "sent", buyer: sent.buyer, eventId: applied.eventId };
  if (sent.kind === "already_sent") {
    return { kind: "already_sent", sessionId: sent.sessionId, eventId: applied.eventId, buyer: applied.buyer };
  }
  return { kind: "in_progress", sessionId: sent.sessionId, eventId: applied.eventId };
}

/**
 * HTTP status to answer Stripe (or your own retrying caller).
 * Non-2xx makes Stripe retry in live mode, for up to three days.
 *
 * `missing_email` with a next step returns 500 so a fetch you add later can run
 * on the retry. `missing_email` with `next: "none"` returns 200: retrying will
 * not invent an address that isn't on the Session, Customer, invoice or charge.
 */
export function httpStatusFor(result: HandleCheckoutEmailResult): 200 | 400 | 409 | 500 {
  switch (result.kind) {
    case "invalid_event":
    case "thin_event_not_supported":
      return 400;
    case "in_progress":
      return 409;
    case "unknown_payment_status":
      return 500;
    case "missing_email":
      return result.next === "none" ? 200 : 500;
    default:
      return 200;
  }
}

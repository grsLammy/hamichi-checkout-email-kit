import { nextEmailStep, paymentDecision, resolveBuyer, type BuyerRecord, type EmailNextStep, type ResolveBuyerOptions } from "./buyer.ts";
import { isObject, num, str, type JsonObject } from "./json.ts";

export type CheckoutEmailEventType =
  | "checkout.session.completed"
  | "checkout.session.async_payment_succeeded"
  | "checkout.session.async_payment_failed";

export interface CheckoutEmailEvent {
  id: string;
  type: CheckoutEmailEventType;
  /** Seconds. Distinct events can share a value, so this is NOT a reliable order. */
  created: number;
  apiVersion: string | null;
  livemode: boolean;
  session: JsonObject;
}

export type ParseEventResult =
  | { ok: true; event: CheckoutEmailEvent }
  | { ok: false; reason: "invalid_event" | "thin_event_not_supported" }
  | { ok: false; reason: "ignored"; eventType: string };

const HANDLED: ReadonlySet<string> = new Set([
  "checkout.session.completed",
  "checkout.session.async_payment_succeeded",
  "checkout.session.async_payment_failed",
]);

/**
 * Read a classic `/v1` webhook Event. Thin events (`object: "v2.core.event"`)
 * have no `data.object` and are rejected so you notice.
 */
export function parseCheckoutEmailEvent(value: unknown): ParseEventResult {
  if (!isObject(value)) return { ok: false, reason: "invalid_event" };
  if (typeof value.object === "string" && value.object.startsWith("v2.")) {
    return { ok: false, reason: "thin_event_not_supported" };
  }
  const id = str(value.id);
  const type = str(value.type);
  const created = num(value.created);
  const data = value.data;
  if (!id || !type || created === null || !isObject(data) || !isObject(data.object)) {
    return { ok: false, reason: "invalid_event" };
  }
  if (!HANDLED.has(type)) return { ok: false, reason: "ignored", eventType: type };
  return {
    ok: true,
    event: {
      id,
      type: type as CheckoutEmailEventType,
      created,
      apiVersion: str(value.api_version),
      livemode: value.livemode === true,
      session: data.object,
    },
  };
}

export type ApplyCheckoutEmailResult =
  | { kind: "invalid_event" }
  | { kind: "thin_event_not_supported" }
  | { kind: "ignored"; eventType: string }
  | { kind: "awaiting_async_payment"; buyer: BuyerRecord; eventId: string }
  | { kind: "unknown_payment_status"; buyer: BuyerRecord; eventId: string }
  | { kind: "async_payment_failed"; buyer: BuyerRecord; eventId: string }
  | { kind: "missing_email"; buyer: BuyerRecord; eventId: string; next: EmailNextStep }
  | { kind: "ready"; buyer: BuyerRecord & { email: string }; eventId: string };

export type ApplyCheckoutEmailOptions = Omit<ResolveBuyerOptions, "session">;

/**
 * Turn a verified Stripe Event into a BuyerRecord and a payment decision.
 * Does not send mail and does not claim idempotency. Call `sendReceiptOnce`
 * (or `handleCheckoutEmail`) when the result is `ready`.
 */
export async function applyCheckoutEmailEvent(event: unknown, options: ApplyCheckoutEmailOptions = {}): Promise<ApplyCheckoutEmailResult> {
  const parsed = parseCheckoutEmailEvent(event);
  if (!parsed.ok) {
    if (parsed.reason === "ignored") return { kind: "ignored", eventType: parsed.eventType };
    return { kind: parsed.reason };
  }

  const resolveOptions: ResolveBuyerOptions = { session: parsed.event.session, ...options };
  const buyer = await resolveBuyer(resolveOptions);
  if (!buyer) return { kind: "invalid_event" };

  if (parsed.event.type === "checkout.session.async_payment_failed") {
    return { kind: "async_payment_failed", buyer, eventId: parsed.event.id };
  }

  const decision = paymentDecision(parsed.event.session);
  if (decision === "wait_for_async_payment") {
    return { kind: "awaiting_async_payment", buyer, eventId: parsed.event.id };
  }
  if (decision === "unknown_payment_status") {
    return { kind: "unknown_payment_status", buyer, eventId: parsed.event.id };
  }
  if (!buyer.email) {
    return { kind: "missing_email", buyer, eventId: parsed.event.id, next: nextEmailStep(buyer) };
  }
  return { kind: "ready", buyer: { ...buyer, email: buyer.email }, eventId: parsed.event.id };
}

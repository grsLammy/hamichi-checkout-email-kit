export { resolveBuyer, paymentDecision, nextEmailStep } from "./buyer.ts";
export type {
  BuyerRecord,
  CustomerKind,
  EmailNextStep,
  EmailSource,
  PaymentDecision,
  PostalAddress,
  ResolveBuyerOptions,
} from "./buyer.ts";
export { applyCheckoutEmailEvent, parseCheckoutEmailEvent } from "./events.ts";
export type {
  ApplyCheckoutEmailOptions,
  ApplyCheckoutEmailResult,
  CheckoutEmailEvent,
  CheckoutEmailEventType,
  ParseEventResult,
} from "./events.ts";
export { createMemoryIdempotencyStore, receiptClaimKey } from "./idempotency.ts";
export type { ClaimResult, IdempotencyStore, MemoryIdempotencyOptions } from "./idempotency.ts";
export { handleCheckoutEmail, sendReceiptOnce, httpStatusFor, DEFAULT_LEASE_MS } from "./receipt.ts";
export type { HandleCheckoutEmailOptions, HandleCheckoutEmailResult, SendReceiptResult } from "./receipt.ts";

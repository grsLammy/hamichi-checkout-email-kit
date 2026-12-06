import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createMemoryIdempotencyStore, receiptClaimKey } from "../src/idempotency.ts";
import { handleCheckoutEmail, httpStatusFor, sendReceiptOnce } from "../src/receipt.ts";
import { checkoutSessionEvent } from "../src/testing.ts";
import type { BuyerRecord } from "../src/buyer.ts";

function paidBuyer(overrides: Partial<BuyerRecord> = {}): BuyerRecord {
  return {
    sessionId: "cs_test_1",
    email: "buyer@example.com",
    emailSource: "customer_details",
    name: "Test Buyer",
    phone: null,
    address: null,
    shippingAddress: null,
    customerId: null,
    customerKind: "guest",
    customerCreation: "if_required",
    paymentLinkId: null,
    mode: "payment",
    paymentStatus: "paid",
    sessionStatus: "complete",
    amountTotal: 1900,
    currency: "usd",
    clientReferenceId: "order_42",
    invoiceId: null,
    paymentIntentId: "pi_test_1",
    consentPromotions: null,
    ...overrides,
  };
}

describe("sendReceiptOnce", () => {
  it("sends once, then reports already_sent for the same session", async () => {
    const store = createMemoryIdempotencyStore();
    const sent: string[] = [];
    const send = async (buyer: BuyerRecord) => {
      sent.push(buyer.email ?? "");
    };
    const first = await sendReceiptOnce({ buyer: paidBuyer(), send, store });
    const second = await sendReceiptOnce({ buyer: paidBuyer(), send, store });
    assert.equal(first.kind, "sent");
    assert.equal(second.kind, "already_sent");
    assert.deepEqual(sent, ["buyer@example.com"]);
  });

  it("does not claim or send when the email is missing", async () => {
    const store = createMemoryIdempotencyStore();
    let calls = 0;
    const result = await sendReceiptOnce({
      buyer: paidBuyer({ email: null, emailSource: null }),
      send: async () => {
        calls += 1;
      },
      store,
    });
    assert.equal(result.kind, "missing_email");
    assert.equal(calls, 0);
    const later = await sendReceiptOnce({
      buyer: paidBuyer(),
      send: async () => {
        calls += 1;
      },
      store,
    });
    assert.equal(later.kind, "sent");
    assert.equal(calls, 1);
  });

  it("releases the claim when send throws, so a retry can send", async () => {
    const store = createMemoryIdempotencyStore();
    await assert.rejects(
      sendReceiptOnce({
        buyer: paidBuyer(),
        store,
        send: async () => {
          throw new Error("smtp down");
        },
      }),
      /smtp down/,
    );
    const sent: string[] = [];
    const retry = await sendReceiptOnce({
      buyer: paidBuyer(),
      store,
      send: async (buyer) => {
        sent.push(buyer.sessionId);
      },
    });
    assert.equal(retry.kind, "sent");
    assert.deepEqual(sent, ["cs_test_1"]);
  });

  it("reports in_progress while a live lease is held", async () => {
    const store = createMemoryIdempotencyStore();
    await store.claim(receiptClaimKey("cs_test_1"), 10_000);
    const result = await sendReceiptOnce({ buyer: paidBuyer(), store, send: async () => {}, leaseMs: 10_000 });
    assert.equal(result.kind, "in_progress");
  });

  it("evicts the oldest completed keys when the store is full", async () => {
    const store = createMemoryIdempotencyStore({ maxEntries: 1 });
    await store.claim("old", 1_000);
    await store.complete("old");
    await store.claim("new", 1_000);
    await store.complete("new");
    // "old" was dropped so a later claim can proceed; "new" may also be dropped if it is done.
    assert.equal(await store.claim("old", 1_000), "claimed");
  });

  it("lets a new worker claim after the lease expires", async () => {
    let now = 1_000;
    const store = createMemoryIdempotencyStore({ now: () => now });
    await store.claim("checkout-email:receipt:cs_test_1", 500);
    now = 2_000;
    const result = await sendReceiptOnce({ buyer: paidBuyer(), store, send: async () => {}, leaseMs: 500 });
    assert.equal(result.kind, "sent");
  });
});

describe("handleCheckoutEmail", () => {
  it("sends on completed, and not again on async_payment_succeeded for the same session", async () => {
    const store = createMemoryIdempotencyStore();
    const sent: string[] = [];
    const send = async (buyer: BuyerRecord) => {
      sent.push(buyer.sessionId);
    };
    const first = await handleCheckoutEmail({
      event: checkoutSessionEvent({ type: "checkout.session.completed", payment_status: "paid", eventId: "evt_1" }),
      store,
      send,
    });
    const second = await handleCheckoutEmail({
      event: checkoutSessionEvent({ type: "checkout.session.async_payment_succeeded", payment_status: "paid", eventId: "evt_2" }),
      store,
      send,
    });
    assert.equal(first.kind, "sent");
    assert.equal(second.kind, "already_sent");
    assert.deepEqual(sent, ["cs_test_1"]);
  });

  it("does not send on unpaid completed or on async_payment_failed", async () => {
    const store = createMemoryIdempotencyStore();
    let calls = 0;
    const send = async () => {
      calls += 1;
    };
    const waiting = await handleCheckoutEmail({
      event: checkoutSessionEvent({ payment_status: "unpaid" }),
      store,
      send,
    });
    const failed = await handleCheckoutEmail({
      event: checkoutSessionEvent({ type: "checkout.session.async_payment_failed", payment_status: "unpaid", eventId: "evt_fail" }),
      store,
      send,
    });
    assert.equal(waiting.kind, "awaiting_async_payment");
    assert.equal(failed.kind, "async_payment_failed");
    assert.equal(calls, 0);
  });

  it("maps outcomes to Stripe-facing status codes", async () => {
    assert.equal(httpStatusFor({ kind: "sent", buyer: paidBuyer(), eventId: "e" }), 200);
    assert.equal(httpStatusFor({ kind: "already_sent", sessionId: "cs", eventId: "e", buyer: paidBuyer() }), 200);
    assert.equal(httpStatusFor({ kind: "awaiting_async_payment", buyer: paidBuyer(), eventId: "e" }), 200);
    assert.equal(httpStatusFor({ kind: "async_payment_failed", buyer: paidBuyer(), eventId: "e" }), 200);
    assert.equal(httpStatusFor({ kind: "ignored", eventType: "charge.succeeded" }), 200);
    assert.equal(httpStatusFor({ kind: "in_progress", sessionId: "cs", eventId: "e" }), 409);
    assert.equal(httpStatusFor({ kind: "invalid_event" }), 400);
    assert.equal(httpStatusFor({ kind: "thin_event_not_supported" }), 400);
    assert.equal(httpStatusFor({ kind: "unknown_payment_status", buyer: paidBuyer(), eventId: "e" }), 500);
    assert.equal(httpStatusFor({ kind: "missing_email", buyer: paidBuyer({ email: null }), eventId: "e", next: "fetch_customer" }), 500);
    assert.equal(httpStatusFor({ kind: "missing_email", buyer: paidBuyer({ email: null }), eventId: "e", next: "none" }), 200);
  });

  it("reports in_progress when another worker already claimed the session", async () => {
    const store = createMemoryIdempotencyStore();
    await store.claim(receiptClaimKey("cs_test_1"), 60_000);
    const result = await handleCheckoutEmail({
      event: checkoutSessionEvent(),
      store,
      send: async () => {},
    });
    assert.equal(result.kind, "in_progress");
    assert.equal(httpStatusFor(result), 409);
  });

  it("propagates send failures so the caller can answer 500", async () => {
    await assert.rejects(
      handleCheckoutEmail({
        event: checkoutSessionEvent(),
        store: createMemoryIdempotencyStore(),
        send: async () => {
          throw new Error("provider 429");
        },
      }),
      /provider 429/,
    );
  });
});

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { applyCheckoutEmailEvent, parseCheckoutEmailEvent } from "../src/events.ts";
import { checkoutSessionEvent, customerObject } from "../src/testing.ts";

describe("parseCheckoutEmailEvent", () => {
  it("parses a completed event and ignores other types", () => {
    const parsed = parseCheckoutEmailEvent(checkoutSessionEvent());
    assert.equal(parsed.ok, true);
    if (parsed.ok) {
      assert.equal(parsed.event.type, "checkout.session.completed");
      assert.equal(parsed.event.session.id, "cs_test_1");
      assert.equal(parsed.event.livemode, false);
    }
    const other = parseCheckoutEmailEvent({
      id: "evt_pi",
      object: "event",
      type: "payment_intent.succeeded",
      created: 1,
      data: { object: { id: "pi_1" } },
    });
    assert.deepEqual(other, { ok: false, reason: "ignored", eventType: "payment_intent.succeeded" });
  });

  it("rejects thin events and malformed payloads", () => {
    assert.deepEqual(parseCheckoutEmailEvent({ object: "v2.core.event", id: "evt_thin", type: "x", created: 1, data: {} }), {
      ok: false,
      reason: "thin_event_not_supported",
    });
    assert.deepEqual(parseCheckoutEmailEvent(null), { ok: false, reason: "invalid_event" });
    assert.deepEqual(parseCheckoutEmailEvent({ id: "evt", type: "checkout.session.completed", created: 1, data: {} }), {
      ok: false,
      reason: "invalid_event",
    });
  });
});

describe("applyCheckoutEmailEvent", () => {
  it("returns ready with the buyer email on a paid completed session", async () => {
    const result = await applyCheckoutEmailEvent(checkoutSessionEvent());
    assert.equal(result.kind, "ready");
    if (result.kind === "ready") {
      assert.equal(result.buyer.email, "buyer@example.com");
      assert.equal(result.eventId, "evt_test_checkout_1");
    }
  });

  it("waits on unpaid completed sessions and fulfills async_payment_succeeded", async () => {
    const waiting = await applyCheckoutEmailEvent(
      checkoutSessionEvent({ payment_status: "unpaid", type: "checkout.session.completed" }),
    );
    assert.equal(waiting.kind, "awaiting_async_payment");
    const paid = await applyCheckoutEmailEvent(
      checkoutSessionEvent({
        eventId: "evt_async",
        type: "checkout.session.async_payment_succeeded",
        payment_status: "paid",
      }),
    );
    assert.equal(paid.kind, "ready");
  });

  it("reports async_payment_failed even when the session still has an email", async () => {
    const result = await applyCheckoutEmailEvent(
      checkoutSessionEvent({ type: "checkout.session.async_payment_failed", payment_status: "unpaid" }),
    );
    assert.equal(result.kind, "async_payment_failed");
    if (result.kind === "async_payment_failed") assert.equal(result.buyer.email, "buyer@example.com");
  });

  it("fails closed on an unknown payment_status", async () => {
    const result = await applyCheckoutEmailEvent(checkoutSessionEvent({ payment_status: "mystery" }));
    assert.equal(result.kind, "unknown_payment_status");
  });

  it("returns missing_email with a next step, and uses fetch hooks to fill it", async () => {
    const missing = await applyCheckoutEmailEvent(
      checkoutSessionEvent({
        customer: "cus_123",
        customer_email: null,
        customer_details: { email: null },
      }),
    );
    assert.equal(missing.kind, "missing_email");
    if (missing.kind === "missing_email") assert.equal(missing.next, "fetch_customer");

    const fetched = await applyCheckoutEmailEvent(
      checkoutSessionEvent({
        customer: "cus_123",
        customer_email: null,
        customer_details: { email: null },
      }),
      { fetchCustomer: async () => customerObject({ email: "from-api@example.com" }) },
    );
    assert.equal(fetched.kind, "ready");
    if (fetched.kind === "ready") {
      assert.equal(fetched.buyer.email, "from-api@example.com");
      assert.equal(fetched.buyer.emailSource, "customer");
    }
  });

  it("ignores unrelated events and rejects thin ones", async () => {
    assert.deepEqual(await applyCheckoutEmailEvent({ id: "e", type: "charge.succeeded", created: 1, data: { object: { id: "ch" } } }), {
      kind: "ignored",
      eventType: "charge.succeeded",
    });
    assert.deepEqual(await applyCheckoutEmailEvent({ object: "v2.core.event" }), { kind: "thin_event_not_supported" });
  });

  it("treats a session without an id as invalid", async () => {
    const result = await applyCheckoutEmailEvent(checkoutSessionEvent({ session: { object: "checkout.session", payment_status: "paid" } }));
    assert.equal(result.kind, "invalid_event");
  });
});

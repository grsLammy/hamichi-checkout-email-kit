import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { resolveBuyer } from "../src/buyer.ts";
import { handleCheckoutEmail, sendReceiptOnce } from "../src/receipt.ts";
import { createMemoryIdempotencyStore } from "../src/idempotency.ts";
import {
  chargeObject,
  checkoutSession,
  customerObject,
  invoiceObject,
  paymentIntentObject,
} from "../src/testing.ts";
import type { BuyerRecord } from "../src/buyer.ts";

/**
 * A cut-down but messy Checkout Session, closer to what Stripe actually sends:
 * extra unused fields, nulls, empty strings, and expandable ids mixed with objects.
 */
function messyGuestPaymentLinkSession(overrides: Record<string, unknown> = {}) {
  return {
    id: "cs_live_guest_plink",
    object: "checkout.session",
    adaptive_pricing: { enabled: false },
    after_expiration: null,
    allow_promotion_codes: false,
    amount_subtotal: 2500,
    amount_total: 2500,
    automatic_tax: { enabled: false, status: null },
    billing_address_collection: "auto",
    cancel_url: "https://example.com/cancel",
    client_reference_id: "order_plink_7",
    client_secret: null,
    collected_information: {
      shipping_details: null,
    },
    consent: { promotions: "opt_out" },
    consent_collection: { promotions: "auto" },
    created: 1_800_000_100,
    currency: "usd",
    currency_conversion: null,
    custom_fields: [],
    custom_text: { after_submit: null, shipping_address: null, submit: null, terms_of_service_acceptance: null },
    customer: null,
    customer_creation: "if_required",
    customer_details: {
      email: "typed@example.com",
      name: "Guest Buyer",
      phone: null,
      tax_exempt: "none",
      tax_ids: [],
      address: { line1: null, line2: null, city: null, state: null, postal_code: null, country: "US" },
    },
    customer_email: "prefill@example.com",
    expires_at: 1_800_003_700,
    invoice: null,
    invoice_creation: { enabled: false },
    livemode: true,
    locale: "auto",
    metadata: { sku: "desk-mat" },
    mode: "payment",
    payment_intent: "pi_live_guest_1",
    payment_link: "plink_live_1",
    payment_method_collection: "if_required",
    payment_method_types: ["card", "link"],
    payment_status: "paid",
    recovered_from: null,
    status: "complete",
    submit_type: "auto",
    success_url: "https://example.com/success?session_id={CHECKOUT_SESSION_ID}",
    total_details: { amount_discount: 0, amount_shipping: 0, amount_tax: 0 },
    ui_mode: "hosted",
    url: null,
    ...overrides,
  };
}

function messyEvent(session: Record<string, unknown>, overrides: Record<string, unknown> = {}) {
  return {
    id: "evt_live_guest_1",
    object: "event",
    api_version: "2026-11-18.endive",
    created: 1_800_000_110,
    livemode: true,
    pending_webhooks: 1,
    request: { id: "req_1", idempotency_key: "key_1" },
    type: "checkout.session.completed",
    data: { object: session, previous_attributes: null },
    ...overrides,
  };
}

describe("messy Stripe Checkout Session payloads", () => {
  it("treats a guest Payment Link with customer: null as a guest and prefers customer_details.email over the prefill", async () => {
    const buyer = await resolveBuyer({ session: messyGuestPaymentLinkSession() });
    assert.equal(buyer?.customerKind, "guest");
    assert.equal(buyer?.customerId, null);
    assert.equal(buyer?.paymentLinkId, "plink_live_1");
    assert.equal(buyer?.email, "typed@example.com");
    assert.equal(buyer?.emailSource, "customer_details");
    assert.equal(buyer?.consentPromotions, "opt_out");
    assert.equal(buyer?.amountTotal, 2500);
    assert.equal(buyer?.clientReferenceId, "order_plink_7");
    assert.deepEqual(buyer?.address, {
      line1: null,
      line2: null,
      city: null,
      state: null,
      postalCode: null,
      country: "US",
    });
  });

  it("does not invent an email when every source is missing or blank", async () => {
    const buyer = await resolveBuyer({
      session: messyGuestPaymentLinkSession({
        customer: null,
        customer_email: "   ",
        customer_details: { email: "", name: "", phone: null, address: null },
        invoice: null,
        payment_intent: null,
        payment_status: "paid",
      }),
    });
    assert.equal(buyer?.email, null);
    assert.equal(buyer?.emailSource, null);
    assert.equal(buyer?.customerKind, "guest");

    const result = await handleCheckoutEmail({
      event: messyEvent(
        messyGuestPaymentLinkSession({
          customer: null,
          customer_email: null,
          customer_details: { email: "  " },
          invoice: null,
          payment_intent: null,
        }),
      ),
      send: async () => {
        throw new Error("must not send");
      },
    });
    assert.equal(result.kind, "missing_email");
    if (result.kind === "missing_email") assert.equal(result.next, "none");
  });

  it("waits on async payment, then sends once when async_payment_succeeded arrives, including a duplicate delivery", async () => {
    const store = createMemoryIdempotencyStore();
    const sent: string[] = [];
    const send = async (buyer: BuyerRecord) => {
      sent.push(buyer.email ?? "");
    };

    const pendingSession = messyGuestPaymentLinkSession({
      payment_status: "unpaid",
      status: "complete",
      payment_intent: "pi_async_1",
    });
    const waiting = await handleCheckoutEmail({
      event: messyEvent(pendingSession, { id: "evt_completed_unpaid" }),
      store,
      send,
    });
    assert.equal(waiting.kind, "awaiting_async_payment");
    assert.deepEqual(sent, []);

    const paidSession = messyGuestPaymentLinkSession({
      payment_status: "paid",
      status: "complete",
      payment_intent: "pi_async_1",
    });
    const succeeded = await handleCheckoutEmail({
      event: messyEvent(paidSession, {
        id: "evt_async_succeeded",
        type: "checkout.session.async_payment_succeeded",
      }),
      store,
      send,
      leaseMs: 15_000,
    });
    assert.equal(succeeded.kind, "sent");

    const duplicate = await handleCheckoutEmail({
      event: messyEvent(paidSession, {
        id: "evt_async_succeeded_retry",
        type: "checkout.session.async_payment_succeeded",
      }),
      store,
      send,
    });
    assert.equal(duplicate.kind, "already_sent");
    assert.deepEqual(sent, ["typed@example.com"]);
  });
});

describe("remaining source branches", () => {
  it("treats unknown customer_creation, unknown promotions, and non-finite amounts as missing", async () => {
    const buyer = await resolveBuyer({
      session: checkoutSession({
        customer_creation: null,
        consent: { promotions: "maybe_later" },
        amount_total: Number.NaN,
        currency: "eur",
        client_reference_id: "ref_custom",
        customer_details: { email: "buyer@example.com" },
      }),
    });
    assert.equal(buyer?.customerCreation, null);
    assert.equal(buyer?.consentPromotions, null);
    assert.equal(buyer?.amountTotal, null);
    assert.equal(buyer?.currency, "eur");
    assert.equal(buyer?.clientReferenceId, "ref_custom");

    const infinite = await resolveBuyer({
      session: checkoutSession({
        amount_total: Number.POSITIVE_INFINITY,
        customer_details: { email: "buyer@example.com" },
      }),
    });
    assert.equal(infinite?.amountTotal, null);
  });

  it("sends through handleCheckoutEmail when no store or leaseMs is passed", async () => {
    const sent: string[] = [];
    const result = await handleCheckoutEmail({
      event: messyEvent(messyGuestPaymentLinkSession({ id: "cs_default_store" })),
      send: async (buyer) => {
        sent.push(buyer.sessionId);
      },
    });
    assert.equal(result.kind, "sent");
    assert.deepEqual(sent, ["cs_default_store"]);
  });

  it("uses an in-memory store when sendReceiptOnce is not given one", async () => {
    const sent: string[] = [];
    const result = await sendReceiptOnce({
      buyer: {
        sessionId: "cs_nostore",
        email: "buyer@example.com",
        emailSource: "customer_details",
        name: null,
        phone: null,
        address: null,
        shippingAddress: null,
        customerId: null,
        customerKind: "guest",
        customerCreation: null,
        paymentLinkId: null,
        mode: "payment",
        paymentStatus: "paid",
        sessionStatus: "complete",
        amountTotal: 100,
        currency: "usd",
        clientReferenceId: null,
        invoiceId: null,
        paymentIntentId: null,
        consentPromotions: null,
      },
      send: async (buyer) => {
        sent.push(buyer.sessionId);
      },
    });
    assert.equal(result.kind, "sent");
    assert.deepEqual(sent, ["cs_nostore"]);
  });

  it("covers test helper defaults and explicit overrides", () => {
    const session = checkoutSession({
      object: "checkout.session",
      amount_total: 4200,
      currency: "gbp",
      client_reference_id: "order_explicit",
    });
    assert.equal(session.amount_total, 4200);
    assert.equal(session.currency, "gbp");
    assert.equal(session.client_reference_id, "order_explicit");

    const defaults = checkoutSession();
    assert.equal(defaults.amount_total, 1900);
    assert.equal(defaults.currency, "usd");
    assert.equal(defaults.client_reference_id, "order_42");

    const customer = customerObject();
    assert.equal(customer.email, "cus@example.com");
    assert.equal(customer.name, "Saved Customer");
    const named = customerObject({ email: "custom@example.com", name: "Custom Name" });
    assert.equal(named.email, "custom@example.com");
    assert.equal(named.name, "Custom Name");

    const invoice = invoiceObject();
    assert.equal(invoice.customer_email, "invoice@example.com");
    const invoiceOverride = invoiceObject({ customer_email: "other-in@example.com" });
    assert.equal(invoiceOverride.customer_email, "other-in@example.com");

    const charge = chargeObject();
    assert.equal(charge.billing_details.email, "charge@example.com");
    const chargeOverride = chargeObject({ email: "other-ch@example.com" });
    assert.equal(chargeOverride.billing_details.email, "other-ch@example.com");

    const pi = paymentIntentObject();
    assert.equal(pi.latest_charge, "ch_test_1");
    const piOverride = paymentIntentObject({ latestCharge: "ch_explicit" });
    assert.equal(piOverride.latest_charge, "ch_explicit");
  });
});

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { nextEmailStep, paymentDecision, resolveBuyer } from "../src/buyer.ts";
import { chargeObject, checkoutSession, customerObject, invoiceObject, paymentIntentObject } from "../src/testing.ts";

describe("paymentDecision", () => {
  it("maps every documented payment_status and fails closed on others", () => {
    assert.equal(paymentDecision({ payment_status: "paid" }), "fulfill");
    assert.equal(paymentDecision({ payment_status: "no_payment_required" }), "fulfill");
    assert.equal(paymentDecision({ payment_status: "unpaid" }), "wait_for_async_payment");
    assert.equal(paymentDecision({}), "unknown_payment_status");
    assert.equal(paymentDecision({ payment_status: "pending" }), "unknown_payment_status");
    assert.equal(paymentDecision(null), "unknown_payment_status");
  });
});

describe("resolveBuyer", () => {
  it("returns null when the session has no id", async () => {
    assert.equal(await resolveBuyer({ session: null }), null);
    assert.equal(await resolveBuyer({ session: { customer_details: { email: "a@x.com" } } }), null);
    assert.equal(await resolveBuyer({ session: "cs_1" }), null);
  });

  it("prefers customer_details.email over a prefill, including when the prefill is null", async () => {
    const buyer = await resolveBuyer({
      session: checkoutSession({
        customer_email: null,
        customer_details: { email: "buyer@example.com", name: "Test Buyer" },
      }),
    });
    assert.equal(buyer?.email, "buyer@example.com");
    assert.equal(buyer?.emailSource, "customer_details");
    assert.equal(buyer?.customerKind, "guest");
    assert.equal(buyer?.customerId, null);
  });

  it("does not let a prefill win over the details field", async () => {
    const buyer = await resolveBuyer({
      session: checkoutSession({
        customer_email: "prefill@example.com",
        customer_details: { email: "buyer@example.com" },
      }),
    });
    assert.equal(buyer?.email, "buyer@example.com");
    assert.equal(buyer?.emailSource, "customer_details");
  });

  it("falls back to customer_email only when details are missing or blank", async () => {
    const fromNullDetails = await resolveBuyer({
      session: checkoutSession({ customer_email: "prefill@example.com", customer_details: null }),
    });
    assert.deepEqual([fromNullDetails?.email, fromNullDetails?.emailSource], ["prefill@example.com", "customer_email"]);

    const fromBlank = await resolveBuyer({
      session: checkoutSession({ customer_email: "prefill@example.com", customer_details: { email: "   " } }),
    });
    assert.equal(fromBlank?.email, "prefill@example.com");
  });

  it("trims emails and treats whitespace as missing", async () => {
    const buyer = await resolveBuyer({
      session: checkoutSession({ customer_email: null, customer_details: { email: "  buyer@example.com  " } }),
    });
    assert.equal(buyer?.email, "buyer@example.com");
  });

  it("does not invent an address when every source is empty", async () => {
    const buyer = await resolveBuyer({
      session: checkoutSession({
        customer: "cus_123",
        invoice: "in_123",
        payment_intent: "pi_123",
        customer_email: null,
        customer_details: { email: null },
        payment_status: "paid",
      }),
    });
    assert.equal(buyer?.email, null);
    assert.equal(buyer?.emailSource, null);
    assert.equal(buyer?.customerId, "cus_123");
    assert.equal(buyer?.customerKind, "customer");
    assert.equal(nextEmailStep(buyer!), "fetch_customer");
  });

  it("reads an expanded Customer on the session, then a provided Customer, then a fetch", async () => {
    const expanded = await resolveBuyer({
      session: checkoutSession({
        customer: customerObject({ email: "expanded@example.com" }),
        customer_email: null,
        customer_details: { email: null },
      }),
    });
    assert.deepEqual([expanded?.email, expanded?.emailSource, expanded?.customerId], ["expanded@example.com", "customer", "cus_test_1"]);

    const provided = await resolveBuyer({
      session: checkoutSession({ customer: "cus_9", customer_email: null, customer_details: null }),
      customer: customerObject({ id: "cus_9", email: "provided@example.com" }),
    });
    assert.equal(provided?.email, "provided@example.com");

    let fetchedId: string | undefined;
    const fetched = await resolveBuyer({
      session: checkoutSession({ customer: "cus_8", customer_email: null, customer_details: null }),
      fetchCustomer: async (id) => {
        fetchedId = id;
        return customerObject({ id, email: "fetched@example.com" });
      },
    });
    assert.deepEqual([fetchedId, fetched?.email, fetched?.emailSource], ["cus_8", "fetched@example.com", "customer"]);
  });

  it("does not call fetchCustomer when details already have an email, or when the Customer is expanded", async () => {
    let calls = 0;
    const fetchCustomer = async () => {
      calls += 1;
      return customerObject();
    };
    await resolveBuyer({
      session: checkoutSession({ customer: "cus_1", customer_details: { email: "buyer@example.com" } }),
      fetchCustomer,
    });
    await resolveBuyer({
      session: checkoutSession({
        customer: customerObject({ email: "expanded@example.com" }),
        customer_email: null,
        customer_details: null,
      }),
      fetchCustomer,
    });
    assert.equal(calls, 0);
  });

  it("reads invoice.customer_email, then fetches the invoice, then a charge / PaymentIntent", async () => {
    const fromInvoice = await resolveBuyer({
      session: checkoutSession({
        customer: null,
        invoice: invoiceObject({ customer_email: "invoice@example.com" }),
        customer_email: null,
        customer_details: null,
      }),
    });
    assert.deepEqual([fromInvoice?.email, fromInvoice?.emailSource, fromInvoice?.invoiceId], ["invoice@example.com", "invoice", "in_test_1"]);

    const fetchedInvoice = await resolveBuyer({
      session: checkoutSession({
        customer: null,
        invoice: "in_9",
        customer_email: null,
        customer_details: null,
      }),
      fetchInvoice: async (id) => invoiceObject({ id, customer_email: "fetched-in@example.com" }),
    });
    assert.equal(fetchedInvoice?.email, "fetched-in@example.com");

    const fromCharge = await resolveBuyer({
      session: checkoutSession({
        customer: null,
        invoice: null,
        payment_intent: paymentIntentObject({ latestCharge: chargeObject({ email: "charge@example.com" }) }),
        customer_email: null,
        customer_details: null,
      }),
    });
    assert.equal(fromCharge?.email, "charge@example.com");
    assert.equal(fromCharge?.emailSource, "charge");

    const fromReceiptEmail = await resolveBuyer({
      session: checkoutSession({ customer: null, invoice: null, customer_email: null, customer_details: null, payment_intent: "pi_9" }),
      fetchCharge: async () => paymentIntentObject({ receiptEmail: "pi@example.com", latestCharge: null }),
    });
    assert.equal(fromReceiptEmail?.email, "pi@example.com");
  });

  it("marks Payment Link one-time Sessions with no Customer as guests", async () => {
    const buyer = await resolveBuyer({
      session: checkoutSession({
        customer: null,
        customer_creation: "if_required",
        payment_link: "plink_123",
        customer_email: null,
        customer_details: { email: "guest@example.com", name: "Guest" },
      }),
    });
    assert.equal(buyer?.customerKind, "guest");
    assert.equal(buyer?.paymentLinkId, "plink_123");
    assert.equal(buyer?.email, "guest@example.com");
    assert.equal(buyer?.customerCreation, "if_required");
  });

  it("records a saved or Checkout-created Customer without guessing which", async () => {
    const buyer = await resolveBuyer({
      session: checkoutSession({
        customer: "cus_saved",
        customer_creation: "always",
        customer_details: { email: "buyer@example.com" },
      }),
    });
    assert.equal(buyer?.customerKind, "customer");
    assert.equal(buyer?.customerId, "cus_saved");
    assert.equal(buyer?.customerCreation, "always");
  });

  it("reads name, phone, billing address, shipping (preferring collected_information), and promotional consent", async () => {
    const buyer = await resolveBuyer({
      session: checkoutSession({
        customer_details: {
          email: "buyer@example.com",
          name: "Ada Buyer",
          phone: " +15551212 ",
          address: { line1: "1 Main", city: "Manila", country: "PH", postal_code: "1000" },
        },
        collected_information: {
          shipping_details: {
            name: "Ada Ship",
            address: { line1: "2 Harbor", city: "Cebu", country: "PH", postal_code: "6000" },
          },
        },
        shipping_details: {
          name: "Legacy",
          address: { line1: "old" },
        },
        consent: { promotions: "opt_in" },
      }),
    });
    assert.equal(buyer?.name, "Ada Buyer");
    assert.equal(buyer?.phone, "+15551212");
    assert.deepEqual(buyer?.address, { line1: "1 Main", line2: null, city: "Manila", state: null, postalCode: "1000", country: "PH" });
    assert.deepEqual(buyer?.shippingAddress, { line1: "2 Harbor", line2: null, city: "Cebu", state: null, postalCode: "6000", country: "PH" });
    assert.equal(buyer?.consentPromotions, "opt_in");
  });

  it("falls back to individual_name, business_name, then shipping name", async () => {
    const individual = await resolveBuyer({
      session: checkoutSession({ customer_details: { email: "a@x.com", individual_name: "Indy" } }),
    });
    assert.equal(individual?.name, "Indy");
    const business = await resolveBuyer({
      session: checkoutSession({
        customer_details: { email: "a@x.com" },
        collected_information: { business_name: "Acme Inc" },
      }),
    });
    assert.equal(business?.name, "Acme Inc");
    const shipping = await resolveBuyer({
      session: checkoutSession({
        customer_details: { email: "a@x.com" },
        shipping_details: { name: "Ship Name" },
      }),
    });
    assert.equal(shipping?.name, "Ship Name");
  });

  it("treats an address with only blank fields as missing", async () => {
    const buyer = await resolveBuyer({
      session: checkoutSession({
        customer_details: { email: "buyer@example.com", address: { line1: "  ", city: null, country: "" } },
      }),
    });
    assert.equal(buyer?.address, null);
  });

  it("reads invoice.customer.email and charge.receipt_email when earlier charge fields are empty", async () => {
    const fromInvoiceCustomer = await resolveBuyer({
      session: checkoutSession({
        customer: null,
        invoice: invoiceObject({ customer_email: null, customer: customerObject({ email: "on-cus@example.com" }) }),
        customer_email: null,
        customer_details: null,
      }),
    });
    assert.equal(fromInvoiceCustomer?.email, "on-cus@example.com");

    const fromReceipt = await resolveBuyer({
      session: checkoutSession({
        customer: null,
        invoice: null,
        customer_email: null,
        customer_details: null,
        payment_intent: chargeObject({ email: null, receiptEmail: "receipt@example.com" }),
      }),
    });
    assert.equal(fromReceipt?.email, "receipt@example.com");

    const none = await resolveBuyer({
      session: checkoutSession({
        customer: null,
        invoice: null,
        customer_email: null,
        customer_details: null,
        payment_intent: paymentIntentObject({ receiptEmail: null, latestCharge: null }),
      }),
    });
    assert.equal(none?.email, null);
  });

  it("sets nextEmailStep from the first available id", () => {
    assert.equal(nextEmailStep({ email: "a@x.com" } as never), "none");
    assert.equal(nextEmailStep({ email: null, customerId: "cus_1", invoiceId: "in_1", paymentIntentId: "pi_1" } as never), "fetch_customer");
    assert.equal(nextEmailStep({ email: null, customerId: null, invoiceId: "in_1", paymentIntentId: "pi_1" } as never), "fetch_invoice");
    assert.equal(nextEmailStep({ email: null, customerId: null, invoiceId: null, paymentIntentId: "pi_1" } as never), "fetch_charge");
    assert.equal(nextEmailStep({ email: null, customerId: null, invoiceId: null, paymentIntentId: null } as never), "none");
  });
});

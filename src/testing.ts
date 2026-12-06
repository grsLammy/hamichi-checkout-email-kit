/**
 * Test helpers: trimmed, real-shape Checkout Session events.
 * Shapes are cut down to the fields this kit reads (checked against the Stripe
 * API reference on 2026-11-22). They are not full Stripe objects.
 */

export interface CheckoutSessionFixture {
  id?: string;
  object?: string;
  amount_total?: number | null;
  currency?: string | null;
  client_reference_id?: string | null;
  customer?: unknown;
  customer_creation?: "always" | "if_required" | null;
  customer_email?: string | null;
  customer_details?: unknown;
  collected_information?: unknown;
  consent?: unknown;
  invoice?: unknown;
  mode?: "payment" | "subscription" | "setup";
  payment_intent?: unknown;
  payment_link?: unknown;
  payment_status?: string | null;
  shipping_details?: unknown;
  status?: string | null;
}

export function checkoutSession(options: CheckoutSessionFixture = {}) {
  const customerEmail = options.customer_email === undefined ? null : options.customer_email;
  const customerDetails =
    options.customer_details === undefined
      ? { email: "buyer@example.com", name: "Test Buyer" }
      : options.customer_details;
  return {
    id: options.id ?? "cs_test_1",
    object: options.object ?? "checkout.session",
    amount_total: options.amount_total === undefined ? 1900 : options.amount_total,
    currency: options.currency === undefined ? "usd" : options.currency,
    client_reference_id: options.client_reference_id === undefined ? "order_42" : options.client_reference_id,
    customer: options.customer === undefined ? null : options.customer,
    customer_creation: options.customer_creation === undefined ? "if_required" : options.customer_creation,
    customer_email: customerEmail,
    customer_details: customerDetails,
    mode: options.mode ?? "payment",
    payment_intent: options.payment_intent === undefined ? "pi_test_1" : options.payment_intent,
    payment_link: options.payment_link === undefined ? null : options.payment_link,
    payment_status: options.payment_status ?? "paid",
    status: options.status ?? "complete",
    ...(options.collected_information !== undefined ? { collected_information: options.collected_information } : {}),
    ...(options.consent !== undefined ? { consent: options.consent } : {}),
    ...(options.invoice !== undefined ? { invoice: options.invoice } : {}),
    ...(options.shipping_details !== undefined ? { shipping_details: options.shipping_details } : {}),
  };
}

export interface CheckoutEventOptions extends CheckoutSessionFixture {
  eventId?: string;
  type?: "checkout.session.completed" | "checkout.session.async_payment_succeeded" | "checkout.session.async_payment_failed";
  created?: number;
  livemode?: boolean;
  apiVersion?: string;
  session?: Record<string, unknown>;
}

export function checkoutSessionEvent(options: CheckoutEventOptions = {}) {
  const { eventId, type, created, livemode, apiVersion, session, ...sessionOptions } = options;
  return {
    id: eventId ?? "evt_test_checkout_1",
    object: "event",
    api_version: apiVersion ?? "2026-11-18.endive",
    type: type ?? "checkout.session.completed",
    created: created ?? 1_800_000_000,
    livemode: livemode ?? false,
    data: { object: session ?? checkoutSession(sessionOptions) },
  };
}

export function customerObject(options: { id?: string; email?: string | null; name?: string | null } = {}) {
  return {
    id: options.id ?? "cus_test_1",
    object: "customer",
    email: options.email === undefined ? "cus@example.com" : options.email,
    name: options.name === undefined ? "Saved Customer" : options.name,
  };
}

export function invoiceObject(options: { id?: string; customer_email?: string | null; customer?: unknown } = {}) {
  return {
    id: options.id ?? "in_test_1",
    object: "invoice",
    customer_email: options.customer_email === undefined ? "invoice@example.com" : options.customer_email,
    customer: options.customer === undefined ? "cus_test_1" : options.customer,
  };
}

export function chargeObject(options: { id?: string; email?: string | null; receiptEmail?: string | null } = {}) {
  return {
    id: options.id ?? "ch_test_1",
    object: "charge",
    billing_details: { email: options.email === undefined ? "charge@example.com" : options.email },
    receipt_email: options.receiptEmail === undefined ? null : options.receiptEmail,
  };
}

export function paymentIntentObject(options: { id?: string; receiptEmail?: string | null; latestCharge?: unknown } = {}) {
  return {
    id: options.id ?? "pi_test_1",
    object: "payment_intent",
    receipt_email: options.receiptEmail === undefined ? null : options.receiptEmail,
    latest_charge: options.latestCharge === undefined ? "ch_test_1" : options.latestCharge,
  };
}

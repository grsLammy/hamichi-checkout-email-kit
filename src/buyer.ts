import {
  expandableId,
  expandableObject,
  isObject,
  num,
  str,
  trimmed,
  type JsonObject,
} from "./json.ts";

/**
 * Where the email was taken from, in the order this kit tries them.
 * `customer_email` is only the address you prefilled when creating the Session.
 * After the payment flow is complete, Stripe documents `customer_details.email`
 * and, if a Customer exists, the `customer` attribute.
 * https://docs.stripe.com/api/checkout/sessions/object
 */
export type EmailSource = "customer_details" | "customer_email" | "customer" | "invoice" | "charge";

/**
 * Guest checkouts have no Customer (`customer: null`). That is the default for
 * one-time Payment Links and for `payment` mode Sessions with
 * `customer_creation: "if_required"` (unless post-purchase invoices are on).
 * https://docs.stripe.com/payments/checkout/guest-customers
 * https://docs.stripe.com/payment-links/post-payment
 *
 * Stripe does not record whether a present Customer was passed in at create
 * time or created by Checkout, so this kit does not guess.
 */
export type CustomerKind = "guest" | "customer";

export type PaymentDecision = "fulfill" | "wait_for_async_payment" | "unknown_payment_status";

export interface PostalAddress {
  line1: string | null;
  line2: string | null;
  city: string | null;
  state: string | null;
  postalCode: string | null;
  country: string | null;
}

export interface BuyerRecord {
  sessionId: string;
  email: string | null;
  emailSource: EmailSource | null;
  name: string | null;
  phone: string | null;
  address: PostalAddress | null;
  shippingAddress: PostalAddress | null;
  customerId: string | null;
  customerKind: CustomerKind;
  /** Raw `customer_creation` from the Session, or null if absent. */
  customerCreation: "always" | "if_required" | null;
  paymentLinkId: string | null;
  mode: string | null;
  paymentStatus: string | null;
  sessionStatus: string | null;
  amountTotal: number | null;
  currency: string | null;
  clientReferenceId: string | null;
  invoiceId: string | null;
  paymentIntentId: string | null;
  consentPromotions: "opt_in" | "opt_out" | null;
}

/**
 * `payment_status` is `paid`, `unpaid` or `no_payment_required`.
 * `unpaid` on `checkout.session.completed` means a delayed method (bank debit etc.):
 * wait for `checkout.session.async_payment_succeeded`. Anything unknown fails closed.
 * https://docs.stripe.com/checkout/fulfillment
 */
export function paymentDecision(session: unknown): PaymentDecision {
  if (!isObject(session)) return "unknown_payment_status";
  const status = session.payment_status;
  if (status === "paid" || status === "no_payment_required") return "fulfill";
  if (status === "unpaid") return "wait_for_async_payment";
  return "unknown_payment_status";
}

export type EmailNextStep = "fetch_customer" | "fetch_invoice" | "fetch_charge" | "none";

/** What to try next when the Session itself has no email. */
export function nextEmailStep(buyer: BuyerRecord): EmailNextStep {
  if (buyer.email) return "none";
  if (buyer.customerId) return "fetch_customer";
  if (buyer.invoiceId) return "fetch_invoice";
  if (buyer.paymentIntentId) return "fetch_charge";
  return "none";
}

export interface ResolveBuyerOptions {
  session: unknown;
  /** Already-retrieved Customer, or an expanded `session.customer`. */
  customer?: unknown;
  /** Already-retrieved Invoice, or an expanded `session.invoice`. */
  invoice?: unknown;
  /**
   * Already-retrieved Charge, or a PaymentIntent whose `latest_charge` may be
   * expanded. Used only when earlier sources have no email.
   */
  charge?: unknown;
  /** Called only when the email is still missing and `session.customer` is an id. */
  fetchCustomer?: (customerId: string) => Promise<unknown>;
  /** Called only when the email is still missing and `session.invoice` is an id. */
  fetchInvoice?: (invoiceId: string) => Promise<unknown>;
  /** Called only when the email is still missing and `session.payment_intent` is an id. */
  fetchCharge?: (paymentIntentId: string) => Promise<unknown>;
}

/**
 * Build a BuyerRecord from a Checkout Session, without inventing an address.
 * Returns null if `session` has no id.
 */
export async function resolveBuyer(options: ResolveBuyerOptions): Promise<BuyerRecord | null> {
  if (!isObject(options.session)) return null;
  const session = options.session;
  const sessionId = str(session.id);
  if (!sessionId) return null;

  const details = isObject(session.customer_details) ? session.customer_details : null;
  const collected = isObject(session.collected_information) ? session.collected_information : null;
  const consent = isObject(session.consent) ? session.consent : null;
  const customerCreation =
    session.customer_creation === "always" || session.customer_creation === "if_required"
      ? session.customer_creation
      : null;
  const promotions =
    consent?.promotions === "opt_in" || consent?.promotions === "opt_out" ? consent.promotions : null;

  const customerId = expandableId(session.customer);
  const invoiceId = expandableId(session.invoice);
  const paymentIntentId = expandableId(session.payment_intent);

  const record: BuyerRecord = {
    sessionId,
    email: null,
    emailSource: null,
    name: nameFrom(details, collected, session),
    phone: details ? trimmed(details.phone) : null,
    address: addressFrom(details && isObject(details.address) ? details.address : null),
    shippingAddress: shippingAddressFrom(session, collected),
    customerId,
    customerKind: customerId ? "customer" : "guest",
    customerCreation,
    paymentLinkId: expandableId(session.payment_link),
    mode: str(session.mode),
    paymentStatus: str(session.payment_status),
    sessionStatus: str(session.status),
    amountTotal: num(session.amount_total),
    currency: str(session.currency),
    clientReferenceId: trimmed(session.client_reference_id),
    invoiceId,
    paymentIntentId,
    consentPromotions: promotions,
  };

  const detailsEmail = details ? trimmed(details.email) : null;
  if (detailsEmail) {
    record.email = detailsEmail;
    record.emailSource = "customer_details";
    return record;
  }

  const prefilled = trimmed(session.customer_email);
  if (prefilled) {
    record.email = prefilled;
    record.emailSource = "customer_email";
    return record;
  }

  const fromCustomer = emailFromCustomer(options.customer) ?? emailFromCustomer(expandableObject(session.customer));
  if (fromCustomer) {
    record.email = fromCustomer;
    record.emailSource = "customer";
    return record;
  }
  if (options.fetchCustomer && customerId && !expandableObject(session.customer) && options.customer === undefined) {
    const fetched = emailFromCustomer(await options.fetchCustomer(customerId));
    if (fetched) {
      record.email = fetched;
      record.emailSource = "customer";
      return record;
    }
  }

  const fromInvoice = emailFromInvoice(options.invoice) ?? emailFromInvoice(expandableObject(session.invoice));
  if (fromInvoice) {
    record.email = fromInvoice;
    record.emailSource = "invoice";
    return record;
  }
  if (options.fetchInvoice && invoiceId && !expandableObject(session.invoice) && options.invoice === undefined) {
    const fetched = emailFromInvoice(await options.fetchInvoice(invoiceId));
    if (fetched) {
      record.email = fetched;
      record.emailSource = "invoice";
      return record;
    }
  }

  const fromCharge = emailFromChargeLike(options.charge) ?? emailFromChargeLike(expandableObject(session.payment_intent));
  if (fromCharge) {
    record.email = fromCharge;
    record.emailSource = "charge";
    return record;
  }
  if (options.fetchCharge && paymentIntentId && options.charge === undefined) {
    const fetched = emailFromChargeLike(await options.fetchCharge(paymentIntentId));
    if (fetched) {
      record.email = fetched;
      record.emailSource = "charge";
      return record;
    }
  }

  return record;
}

function nameFrom(details: JsonObject | null, collected: JsonObject | null, session: JsonObject): string | null {
  const shipping = shippingDetails(session, collected);
  return (
    (details ? trimmed(details.name) : null) ??
    (details ? trimmed(details.individual_name) : null) ??
    (collected ? trimmed(collected.individual_name) : null) ??
    (details ? trimmed(details.business_name) : null) ??
    (collected ? trimmed(collected.business_name) : null) ??
    (shipping ? trimmed(shipping.name) : null)
  );
}

function shippingDetails(session: JsonObject, collected: JsonObject | null): JsonObject | null {
  // Prefer collected_information.shipping_details; Stripe plans to drop the top-level field.
  // https://docs.stripe.com/changelog/acacia/2025-02-24/checkout-sessions-collected-info
  if (collected && isObject(collected.shipping_details)) return collected.shipping_details;
  if (isObject(session.shipping_details)) return session.shipping_details;
  return null;
}

function shippingAddressFrom(session: JsonObject, collected: JsonObject | null): PostalAddress | null {
  const details = shippingDetails(session, collected);
  return addressFrom(details && isObject(details.address) ? details.address : null);
}

function addressFrom(value: JsonObject | null): PostalAddress | null {
  if (!value) return null;
  const address: PostalAddress = {
    line1: trimmed(value.line1),
    line2: trimmed(value.line2),
    city: trimmed(value.city),
    state: trimmed(value.state),
    postalCode: trimmed(value.postal_code),
    country: trimmed(value.country),
  };
  if (!address.line1 && !address.line2 && !address.city && !address.state && !address.postalCode && !address.country) {
    return null;
  }
  return address;
}

function emailFromCustomer(value: unknown): string | null {
  return isObject(value) ? trimmed(value.email) : null;
}

function emailFromInvoice(value: unknown): string | null {
  if (!isObject(value)) return null;
  return trimmed(value.customer_email) ?? emailFromCustomer(value.customer);
}

function emailFromChargeLike(value: unknown): string | null {
  if (!isObject(value)) return null;
  if (isObject(value.billing_details)) {
    const billing = trimmed(value.billing_details.email);
    if (billing) return billing;
  }
  const receipt = trimmed(value.receipt_email);
  if (receipt) return receipt;
  const latest = value.latest_charge;
  if (isObject(latest) && latest !== value) return emailFromChargeLike(latest);
  return null;
}

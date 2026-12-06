# Hamichi Checkout Email Kit

Find the buyer on a Stripe Checkout Session, then send a receipt or download link once.

`customer_email` is only the address you prefilled. The address the buyer typed is on `customer_details.email`. A one-time Payment Link often has `customer: null` as well: that is a guest checkout, not a missing buyer.

Zero runtime dependencies. Node 22.18+. Tested with `node --test`. No network calls unless you pass a fetch hook.

The same kit is also [free on Gumroad](https://hamichidev.gumroad.com/l/mvzxua). More from Hamichi: [hamichi.dev](https://hamichi.dev).

If you also need webhook signatures, subscription access, or Gumroad pings, those are in the paid kits and the [Hamichi Payments Pack](https://hamichidev.gumroad.com/l/gkdtaa).

## Install

```bash
npm install @hamichi/checkout-email-kit
```

## Quick start

```ts
import {
  handleCheckoutEmail,
  httpStatusFor,
  createMemoryIdempotencyStore,
} from "@hamichi/checkout-email-kit";

const store = createMemoryIdempotencyStore(); // use the Postgres example when you run more than one server

// After you have verified the Stripe signature:
const result = await handleCheckoutEmail({
  event, // the parsed Event
  store,
  send: async (buyer) => {
    await mailer.send({ to: buyer.email, subject: "Your receipt", sessionId: buyer.sessionId });
  },
  fetchCustomer: (id) => stripe.customers.retrieve(id), // optional, only used when the Session has no email
});

return res.status(httpStatusFor(result)).json({ kind: result.kind });
```

`send` is called only when the Session is paid (or `no_payment_required`) and an email was found. Key anything it writes by `buyer.sessionId`. If it throws, the claim is released so a retry can finish the job.

To resolve a Session you already have, without sending mail:

```ts
import { resolveBuyer, paymentDecision } from "@hamichi/checkout-email-kit";

if (paymentDecision(session) !== "fulfill") return;
const buyer = await resolveBuyer({ session });
if (!buyer?.email) {
  // nextEmailStep(buyer) is fetch_customer, fetch_invoice, fetch_charge, or none
  return;
}
```

## What it is

- `resolveBuyer()`: a `BuyerRecord` with the email, where it came from, name, phone, addresses, and whether this Session has a Customer or is a guest.
- `applyCheckoutEmailEvent()`: the same, from a verified `checkout.session.completed`, `checkout.session.async_payment_succeeded`, or `checkout.session.async_payment_failed` event, plus the payment decision.
- `sendReceiptOnce()` / `handleCheckoutEmail()`: your `send` function runs once per Checkout Session. You pass the mailer.
- Storage interface with an in-memory version for tests, plus a Postgres example for production.
- An Express-style route that runs after signature verification.

## What it is not

- Not a webhook signature checker. Verify first (the Hamichi Webhook Kit does), then pass the Event here.
- Not a Stripe client. It never calls Stripe unless you pass `fetchCustomer`, `fetchInvoice`, or `fetchCharge`.
- Not a mail provider. `send` is a hook. Resend, Nodemailer, SES, or a no-op for tests all work.
- Not a decision about who gets access. That is the Hamichi Billing Kit's job.
- Not for thin events (`v2.core.event`). Those are rejected with a 400 so you notice.

## Where the email comes from

The kit tries these sources, in order, and stops at the first non-empty trimmed value. It never invents an address.

| Order | Source | When it is set |
|---|---|---|
| 1 | `customer_details.email` | After a completed (or expired) Session. This is the usual buyer address. |
| 2 | `customer_email` | Only what you prefilled when creating the Session. Often null. |
| 3 | `customer.email` | If `session.customer` is expanded, you passed a Customer, or `fetchCustomer` ran. |
| 4 | `invoice.customer_email` | If the Session has an invoice and you passed or fetched it. |
| 5 | Charge `billing_details.email` or `receipt_email` | If you passed a Charge, or a PaymentIntent whose `latest_charge` is expanded, or `fetchCharge` ran. |

Checked against Stripe's docs on 22 November 2026:

- `customer_email` is the create-time prefill. After the payment flow is complete, Stripe points you at `customer_details` and, if a Customer exists, the `customer` attribute. ([Checkout Session object](https://docs.stripe.com/api/checkout/sessions/object))
- If you pass an existing Customer that already has a valid email, Checkout prefills it and the buyer cannot edit it. If that Customer has no email, Checkout writes the address entered during the Session onto the Customer.
- One-time Payment Links, and `payment` mode Sessions with `customer_creation: if_required` (the default, unless post-purchase invoices are on), often finish with `customer: null`. Stripe groups those as guest customers. The receipt address is still on `customer_details.email`. ([guest customers](https://docs.stripe.com/payments/checkout/guest-customers), [Payment Links after payment](https://docs.stripe.com/payment-links/post-payment))
- The kit records `customerKind: "guest"` or `"customer"` from whether a Customer id is present. Stripe does not say whether a present Customer was passed in at create time or created by Checkout, so the kit does not guess.
- Fulfill when `payment_status` is not `unpaid`. Listen for both `checkout.session.completed` and `checkout.session.async_payment_succeeded`. A completed event with `payment_status: unpaid` is a delayed payment method. ([fulfill orders](https://docs.stripe.com/checkout/fulfillment))
- Shipping details live on `collected_information.shipping_details` since API version `2025-02-24`. The kit reads that first, then the legacy `shipping_details` field. ([changelog](https://docs.stripe.com/changelog/acacia/2025-02-24/checkout-sessions-collected-info))

`BuyerRecord.emailSource` tells you which row in the table was used.

## One send per Session

`checkout.session.completed` and `checkout.session.async_payment_succeeded` are different Event objects. Either one can arrive more than once. The claim key is the Checkout Session id, not the Event id, so those deliveries share one send.

The in-memory store is for one process. With several servers, use `examples/postgres-store.ts`. A crashed worker's claim expires (default 60 seconds) so a retry can take over.

`httpStatusFor()` is the status to answer Stripe:

- 200: sent, already sent, waiting for async payment, async payment failed, ignored event, or missing email with no further source to fetch
- 400: invalid event or a thin event
- 409: another worker holds a live claim
- 500: unknown `payment_status`, missing email when a Customer / invoice / PaymentIntent id is still unfetched, or your `send` threw (the Express example maps a thrown `send` to 500)

## Known limits

- If every source is empty and there is no id left to fetch, the kit cannot produce an email. Alert on `missing_email` with `next: "none"`. Do not invent an address.
- Fetch hooks run only when earlier sources are empty. They are how you call Stripe. This kit does not bundle a Stripe client.
- Stripe's own receipt emails are a Dashboard setting, or `payment_intent_data.receipt_email` at Session create time. This kit is for the mail you send (a license, a download, a custom receipt).
- `customer_details` addresses are not present on Sessions in `setup` mode.

## Using an AI coding tool

`AGENTS.md` (and `CLAUDE.md`, which imports it) tells Claude Code, Cursor, Codex and Copilot to call this kit instead of rewriting it, which edge cases are already handled, and to run the tests before and after a change.

If you install the package from npm, copy the "Rule one" section from this repo's `AGENTS.md` into your project's own `AGENTS.md`, or rely on the copy shipped in the package.

`TEST_YOUR_HANDLER.md` lists the Checkout Sessions to run any receipt sender against, and who should get an email.

## Development

```bash
npm ci
npm test            # 44 tests
npm run verify      # typecheck + lint + coverage gate + CommonJS load check
```

## Support

support@hamichi.dev. Include the `kind` you got, the Session id, and `emailSource` or `next` (not the whole Event; it has customer data).

License: MIT. See `LICENSE`.

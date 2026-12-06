# Changelog

## 0.1.0

First npm package release, prepared from the Gumroad Checkout Email Kit 1.0.0. Licensed under MIT.

- 51 tests. Coverage gates are 100% for lines, branches, and functions.
- `handleCheckoutEmail` no longer has an unreachable `missing_email` path after a `ready` buyer (that case is already handled by `applyCheckoutEmailEvent`). Ignored events always carry an `eventType`, so the unused `unknown` fallback was removed.

- Package name is `@hamichi/checkout-email-kit`.
- `resolveBuyer()` builds a `BuyerRecord` from a Checkout Session. Email order: `customer_details.email`, `customer_email` (prefill), Customer, invoice, charge / PaymentIntent. Optional fetch hooks, never invents an address.
- Guest vs Customer, including Payment Links. Name, phone, billing and shipping address (`collected_information.shipping_details` first), promotional consent.
- `paymentDecision()` for `paid`, `unpaid`, and `no_payment_required`. Unknown statuses fail closed.
- `applyCheckoutEmailEvent()` / `handleCheckoutEmail()` / `sendReceiptOnce()`: one send per Checkout Session, including `checkout.session.completed` plus `checkout.session.async_payment_succeeded`, and Stripe retries. A failed send releases the claim.
- In-memory store; Postgres and Express examples.
- `AGENTS.md` and `CLAUDE.md`: how AI coding tools should use this kit, which edge cases it already handles, and to run the tests instead of rewriting it.
- `TEST_YOUR_HANDLER.md`: the cases to run against your own handler.

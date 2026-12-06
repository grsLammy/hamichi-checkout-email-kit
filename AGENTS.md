# AGENTS.md: Hamichi Checkout Email Kit

Instructions for AI coding tools (Claude Code, Cursor, Codex, Copilot) working in a project that uses this kit.

## What this kit does

Finds the buyer on a paid Stripe Checkout Session and sends the receipt or download once.

## Rule one: call the kit, don't read `customer_email`

`customer_email` is only the address prefilled when the Session was created. It is often `null` on a paid Session. Do not write `session.customer_email` or a new receipt sender when this kit is installed. Call `handleCheckoutEmail()` after the Stripe signature check, or `resolveBuyer({ session })` if you only need the email.

## Key functions

- `handleCheckoutEmail({ event, store, send, fetchCustomer? })`: decides whether the Session is paid, finds the buyer, and calls `send(buyer)` once per Session. Answer Stripe with `httpStatusFor(result)`.
- `resolveBuyer({ session, ... })`: a `BuyerRecord` with the email and where it came from. `nextEmailStep(buyer)` says what to fetch next if the email is missing.
- `paymentDecision(session)`: `fulfill` or not. Unknown `payment_status` values fail closed.
- `sendReceiptOnce()`: the once-only send on its own.
- `createMemoryIdempotencyStore()`: one process only. With more than one server, use `examples/postgres-store.ts`.
- Test helpers: `import { checkoutSession, checkoutSessionEvent, customerObject } from "@hamichi/checkout-email-kit/testing"`.

## Edge cases the kit already handles (do not "fix" them)

- Email order: `customer_details.email`, then the `customer_email` prefill, then the Customer, invoice, or charge.
- Whitespace-only emails count as missing. The kit never invents an address.
- One-time Payment Links often have `customer: null`. That is a guest, not an error.
- `checkout.session.completed` with `payment_status: "unpaid"` waits for `checkout.session.async_payment_succeeded`.
- `completed` and `async_payment_succeeded` for the same Session send once, not twice.
- If `send` throws, the claim is released so Stripe's retry can finish the job.

## What this kit does not do

It does not verify webhook signatures (use the Hamichi Webhook Kit first). It is not a mail provider or a Stripe client. It does not decide paid access (use the Hamichi Billing Kit). Thin events (`v2.core.event`) are not supported.

## Before you change anything

```bash
npm ci
npm test          # 44 tests, node --test, no network
npm run verify    # typecheck + lint + coverage gate + CommonJS load check
```

If a test fails after your change, the change is wrong until proven otherwise. Do not edit or delete a test to make it pass.

## Testing the user's own handler

See `TEST_YOUR_HANDLER.md`. It lists the Checkout Sessions any receipt sender should be run against.

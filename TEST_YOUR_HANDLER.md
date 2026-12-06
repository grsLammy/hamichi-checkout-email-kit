# Test your own receipt sender

Your AI will probably write `session.customer_email`. On a paid Checkout Session that is often `null`. These are the Sessions to run your receipt code against.

Build them with `checkoutSession()` and `checkoutSessionEvent()` from `@hamichi/checkout-email-kit/testing`.

| Session | Expected |
|---|---|
| `customer_email: null`, `customer_details.email: "buyer@example.com"` | Receipt to buyer@example.com |
| `customer_email: "prefill@example.com"`, `customer_details.email: "typed@example.com"` | Receipt to typed@example.com. The typed address wins |
| `customer_details.email: "   "` | Treated as missing, not sent to a blank address |
| `customer: null` on a one-time Payment Link | A guest. Still a paid buyer |
| Every email source empty | No send, and a next step. Never a made-up address |
| `payment_status: "unpaid"` on `completed` | No send until `async_payment_succeeded` |
| `completed`, then `async_payment_succeeded` for the same Session | One receipt, not two |
| The same event delivered twice | One receipt |
| Your mailer throws on the first try | Stripe's retry sends it. Not lost, not doubled |
| `payment_status: "something_new"` | No send (fail closed) |

The kit's own suite (`npm test`, 44 tests) covers these and more.

## Prompt for your AI tool

> Read TEST_YOUR_HANDLER.md. Write a node:test file that runs each row through my Checkout receipt code using checkoutSessionEvent() from @hamichi/checkout-email-kit/testing, and asserts who got an email and how many times. Do not change the expected results. Run it and report which rows fail.

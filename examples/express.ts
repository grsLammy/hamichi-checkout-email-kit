/**
 * Express-style route that runs AFTER signature verification.
 * Verify the webhook first (the Hamichi Webhook Kit does that, or Stripe's
 * constructEvent). Then pass the parsed Event here.
 *
 *   app.post("/webhooks/stripe", express.raw({ type: "application/json" }), async (req, res) => {
 *     const event = verifySomehow(req.body, req.header("stripe-signature"));
 *     await checkoutEmailRoute({ store, fetchCustomer, send })(event, res);
 *   });
 *
 * `send` is your mailer. This example just records the address; swap in Resend,
 * Nodemailer or SES. Do not add a mail SDK to this kit.
 */
import { handleCheckoutEmail, httpStatusFor, type IdempotencyStore } from "../src/index.ts";
import type { BuyerRecord } from "../src/buyer.ts";

export interface CheckoutEmailRouteOptions {
  store: IdempotencyStore;
  send: (buyer: BuyerRecord) => Promise<void>;
  fetchCustomer?: (customerId: string) => Promise<unknown>;
  fetchInvoice?: (invoiceId: string) => Promise<unknown>;
  fetchCharge?: (paymentIntentId: string) => Promise<unknown>;
  log?: (message: string, extra?: unknown) => void;
}

interface Reply {
  status(code: number): Reply;
  json(body: unknown): unknown;
}

export function checkoutEmailRoute(options: CheckoutEmailRouteOptions) {
  return async (event: unknown, res: Reply): Promise<void> => {
    try {
      const result = await handleCheckoutEmail({
        event,
        store: options.store,
        send: options.send,
        ...(options.fetchCustomer ? { fetchCustomer: options.fetchCustomer } : {}),
        ...(options.fetchInvoice ? { fetchInvoice: options.fetchInvoice } : {}),
        ...(options.fetchCharge ? { fetchCharge: options.fetchCharge } : {}),
      });
      if (result.kind === "missing_email") {
        options.log?.("checkout email missing", { sessionId: result.buyer.sessionId, next: result.next });
      }
      if (result.kind === "unknown_payment_status") {
        options.log?.("checkout email unknown payment_status", { sessionId: result.buyer.sessionId });
      }
      res.status(httpStatusFor(result)).json({ kind: result.kind });
    } catch (cause) {
      options.log?.("checkout email failed", cause);
      res.status(500).json({ kind: "error" });
    }
  };
}

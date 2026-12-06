import { describe, it, before } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { checkoutEmailRoute } from "../examples/express.ts";
import { createPostgresIdempotencyStore, loadBuyer, saveBuyer, type Queryable } from "../examples/postgres-store.ts";
import { createMemoryIdempotencyStore, receiptClaimKey } from "../src/idempotency.ts";
import { handleCheckoutEmail, sendReceiptOnce } from "../src/receipt.ts";
import { checkoutSessionEvent } from "../src/testing.ts";
import type { BuyerRecord } from "../src/buyer.ts";

function fakeRes() {
  const res = { code: 0, body: undefined as unknown, status(c: number) { res.code = c; return res; }, json(b: unknown) { res.body = b; } };
  return res;
}

describe("express example", () => {
  it("sends a receipt and answers 200, then 200 already_sent on a retry", async () => {
    const store = createMemoryIdempotencyStore();
    const sent: string[] = [];
    const route = checkoutEmailRoute({ store, send: async (buyer) => { sent.push(buyer.email ?? ""); } });
    const res1 = fakeRes();
    await route(checkoutSessionEvent({ eventId: "evt_1" }), res1);
    assert.equal(res1.code, 200);
    assert.deepEqual(res1.body, { kind: "sent" });
    const res2 = fakeRes();
    await route(checkoutSessionEvent({ eventId: "evt_2", type: "checkout.session.async_payment_succeeded" }), res2);
    assert.equal(res2.code, 200);
    assert.deepEqual(res2.body, { kind: "already_sent" });
    assert.deepEqual(sent, ["buyer@example.com"]);
  });

  it("answers 200 and logs when an unpaid session must wait", async () => {
    const logs: string[] = [];
    const route = checkoutEmailRoute({
      store: createMemoryIdempotencyStore(),
      send: async () => {},
      log: (m) => void logs.push(m),
    });
    const res = fakeRes();
    await route(checkoutSessionEvent({ payment_status: "unpaid" }), res);
    assert.equal(res.code, 200);
    assert.deepEqual(res.body, { kind: "awaiting_async_payment" });
    assert.deepEqual(logs, []);
  });

  it("answers 500 and logs when the email is missing but a Customer id is present", async () => {
    const logs: string[] = [];
    const route = checkoutEmailRoute({
      store: createMemoryIdempotencyStore(),
      send: async () => {},
      log: (m) => void logs.push(m),
    });
    const res = fakeRes();
    await route(checkoutSessionEvent({ customer: "cus_123", customer_email: null, customer_details: { email: null } }), res);
    assert.equal(res.code, 500);
    assert.deepEqual(res.body, { kind: "missing_email" });
    assert.equal(logs[0], "checkout email missing");
  });

  it("answers 500 when send throws", async () => {
    const logs: string[] = [];
    const route = checkoutEmailRoute({
      store: createMemoryIdempotencyStore(),
      send: async () => { throw new Error("nope"); },
      log: (m) => void logs.push(m),
    });
    const res = fakeRes();
    await route(checkoutSessionEvent(), res);
    assert.equal(res.code, 500);
    assert.deepEqual(res.body, { kind: "error" });
    assert.equal(logs[0], "checkout email failed");
  });
});

describe("postgres example (PGlite)", () => {
  let db: Queryable;
  before(async () => {
    const pg = new PGlite();
    await pg.exec(readFileSync(new URL("../examples/schema.sql", import.meta.url), "utf8"));
    db = { query: async (t, p) => { const r = await pg.query<Record<string, unknown>>(t, p ?? []); return { rows: r.rows, rowCount: r.affectedRows ?? r.rows.length }; } };
  });

  it("claims once, completes, and treats a second claim as a duplicate", async () => {
    const store = createPostgresIdempotencyStore(db);
    const sent: string[] = [];
    const first = await handleCheckoutEmail({
      event: checkoutSessionEvent({ eventId: "evt_pg_1" }),
      store,
      send: async (buyer: BuyerRecord) => {
        sent.push(buyer.sessionId);
        await saveBuyer(db, buyer);
      },
    });
    const second = await handleCheckoutEmail({
      event: checkoutSessionEvent({ eventId: "evt_pg_2", type: "checkout.session.async_payment_succeeded" }),
      store,
      send: async (buyer: BuyerRecord) => {
        sent.push(buyer.sessionId);
      },
    });
    assert.equal(first.kind, "sent");
    assert.equal(second.kind, "already_sent");
    assert.deepEqual(sent, ["cs_test_1"]);
    assert.deepEqual(await loadBuyer(db, "cs_test_1"), {
      email: "buyer@example.com",
      emailSource: "customer_details",
      customerKind: "guest",
    });
    assert.equal(await loadBuyer(db, "cs_missing"), null);
  });

  it("releases a failed send so a retry can complete the claim", async () => {
    const store = createPostgresIdempotencyStore(db);
    const sessionId = "cs_retry";
    await assert.rejects(
      sendReceiptOnce({
        buyer: {
          sessionId,
          email: "retry@example.com",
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
          amountTotal: 1,
          currency: "usd",
          clientReferenceId: null,
          invoiceId: null,
          paymentIntentId: null,
          consentPromotions: null,
        },
        store,
        send: async () => { throw new Error("boom"); },
      }),
      /boom/,
    );
    const retried = await sendReceiptOnce({
      buyer: {
        sessionId,
        email: "retry@example.com",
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
        amountTotal: 1,
        currency: "usd",
        clientReferenceId: null,
        invoiceId: null,
        paymentIntentId: null,
        consentPromotions: null,
      },
      store,
      send: async () => {},
    });
    assert.equal(retried.kind, "sent");
  });

  it("parallel writers cannot send twice for the same session", async () => {
    const store = createPostgresIdempotencyStore(db);
    const sessionId = "cs_race";
    const key = receiptClaimKey(sessionId);
    const sent: number[] = [];
    const send = async () => {
      sent.push(1);
    };
    const buyer = {
      sessionId,
      email: "race@example.com",
      emailSource: "customer_details" as const,
      name: null,
      phone: null,
      address: null,
      shippingAddress: null,
      customerId: null,
      customerKind: "guest" as const,
      customerCreation: null,
      paymentLinkId: null,
      mode: "payment",
      paymentStatus: "paid",
      sessionStatus: "complete",
      amountTotal: 1,
      currency: "usd",
      clientReferenceId: null,
      invoiceId: null,
      paymentIntentId: null,
      consentPromotions: null,
    };
    const results = await Promise.all([
      sendReceiptOnce({ buyer, store, send }),
      sendReceiptOnce({ buyer, store, send }),
      sendReceiptOnce({ buyer, store, send }),
    ]);
    const kinds = results.map((r) => r.kind).sort();
    assert.equal(sent.length, 1);
    assert.ok(kinds.includes("sent"));
    assert.equal(kinds.filter((k) => k === "sent").length, 1);
    void key;
  });
});

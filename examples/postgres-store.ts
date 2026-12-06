/**
 * Postgres-backed idempotency store, safe across many instances. Works with `pg`
 * (Pool or Client), or anything with the same `query(text, params)` shape.
 * No driver is bundled.
 *
 *   import pg from "pg";
 *   const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
 *   const store = createPostgresIdempotencyStore(pool);
 *
 * Claims use INSERT ... ON CONFLICT DO UPDATE ... WHERE (lease expired), judged
 * by the database clock.
 */
import type { BuyerRecord } from "../src/buyer.ts";
import type { ClaimResult, IdempotencyStore } from "../src/idempotency.ts";

export interface Queryable {
  query(text: string, params?: unknown[]): Promise<{ rows: Record<string, unknown>[]; rowCount: number | null }>;
}

export function createPostgresIdempotencyStore(db: Queryable): IdempotencyStore {
  return {
    async claim(key, leaseMs): Promise<ClaimResult> {
      const claimed = await db.query(
        `INSERT INTO checkout_email_claims (key, state, locked_until)
         VALUES ($1, 'processing', now() + ($2::bigint * interval '1 millisecond'))
         ON CONFLICT (key) DO UPDATE
           SET state = 'processing', locked_until = EXCLUDED.locked_until, updated_at = now()
           WHERE checkout_email_claims.state = 'processing' AND checkout_email_claims.locked_until < now()
         RETURNING key`,
        [key, leaseMs],
      );
      if (claimed.rowCount === 1) return "claimed";
      const existing = await db.query(`SELECT state FROM checkout_email_claims WHERE key = $1`, [key]);
      return existing.rows[0]?.state === "done" ? "duplicate" : "in_progress";
    },
    async complete(key) {
      await db.query(
        `UPDATE checkout_email_claims SET state = 'done', locked_until = NULL, updated_at = now() WHERE key = $1`,
        [key],
      );
    },
    async release(key) {
      await db.query(`DELETE FROM checkout_email_claims WHERE key = $1 AND state = 'processing'`, [key]);
    },
  };
}

export async function saveBuyer(db: Queryable, buyer: BuyerRecord): Promise<void> {
  await db.query(
    `INSERT INTO checkout_buyers (
       session_id, email, email_source, name, phone, customer_id, customer_kind,
       payment_link_id, mode, payment_status, amount_total, currency,
       client_reference_id, invoice_id, payment_intent_id
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
     ON CONFLICT (session_id) DO UPDATE SET
       email = EXCLUDED.email, email_source = EXCLUDED.email_source, name = EXCLUDED.name,
       phone = EXCLUDED.phone, customer_id = EXCLUDED.customer_id, customer_kind = EXCLUDED.customer_kind,
       payment_link_id = EXCLUDED.payment_link_id, mode = EXCLUDED.mode, payment_status = EXCLUDED.payment_status,
       amount_total = EXCLUDED.amount_total, currency = EXCLUDED.currency,
       client_reference_id = EXCLUDED.client_reference_id, invoice_id = EXCLUDED.invoice_id,
       payment_intent_id = EXCLUDED.payment_intent_id, updated_at = now()`,
    [
      buyer.sessionId,
      buyer.email,
      buyer.emailSource,
      buyer.name,
      buyer.phone,
      buyer.customerId,
      buyer.customerKind,
      buyer.paymentLinkId,
      buyer.mode,
      buyer.paymentStatus,
      buyer.amountTotal,
      buyer.currency,
      buyer.clientReferenceId,
      buyer.invoiceId,
      buyer.paymentIntentId,
    ],
  );
}

export async function loadBuyer(db: Queryable, sessionId: string): Promise<{ email: string | null; emailSource: string | null; customerKind: string } | null> {
  const result = await db.query(
    `SELECT email, email_source, customer_kind FROM checkout_buyers WHERE session_id = $1`,
    [sessionId],
  );
  const row = result.rows[0];
  if (!row) return null;
  return {
    email: row.email === null || row.email === undefined ? null : String(row.email),
    emailSource: row.email_source === null || row.email_source === undefined ? null : String(row.email_source),
    customerKind: String(row.customer_kind),
  };
}

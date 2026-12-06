-- Postgres schema for examples/postgres-store.ts. Run once (it is idempotent).

-- Receipt claims: one key per Checkout Session. A crashed worker's lease expires.
CREATE TABLE IF NOT EXISTS checkout_email_claims (
  key          text PRIMARY KEY,
  state        text NOT NULL CHECK (state IN ('processing', 'done')),
  locked_until timestamptz,
  updated_at   timestamptz NOT NULL DEFAULT now()
);

-- Optional: persist the BuyerRecord so support can see how the email was resolved.
CREATE TABLE IF NOT EXISTS checkout_buyers (
  session_id           text PRIMARY KEY,
  email                text,
  email_source         text,
  name                 text,
  phone                text,
  customer_id          text,
  customer_kind        text NOT NULL,
  payment_link_id      text,
  mode                 text,
  payment_status       text,
  amount_total         bigint,
  currency             text,
  client_reference_id  text,
  invoice_id           text,
  payment_intent_id    text,
  updated_at           timestamptz NOT NULL DEFAULT now()
);

-- Sponsor invoices, paid online through Stripe (card, Apple Pay, Google Pay).
-- An invoice can be one payment or split into 2–4 payments, each with its own due date.
CREATE TABLE IF NOT EXISTS biz_invoices (
  id TEXT PRIMARY KEY, number TEXT, account_id TEXT NOT NULL, agreement_id TEXT,
  title TEXT, note TEXT, total_cents INTEGER NOT NULL,
  to_name TEXT, to_email TEXT,
  status TEXT NOT NULL DEFAULT 'open',          -- open | paid | void
  created_by TEXT, created_by_name TEXT, created_at TEXT, sent_at TEXT, paid_at TEXT, voided_at TEXT
);
CREATE INDEX IF NOT EXISTS biz_invoices_acct ON biz_invoices(account_id);
CREATE TABLE IF NOT EXISTS biz_invoice_payments (
  id TEXT PRIMARY KEY, invoice_id TEXT NOT NULL, seq INTEGER NOT NULL, amount_cents INTEGER NOT NULL, due TEXT,
  status TEXT NOT NULL DEFAULT 'due',           -- due | paid
  method TEXT, stripe_session TEXT, stripe_pi TEXT, paid_at TEXT, marked_by TEXT
);
CREATE INDEX IF NOT EXISTS biz_invoice_payments_inv ON biz_invoice_payments(invoice_id, seq);
-- Pay links (only the hash is stored).
CREATE TABLE IF NOT EXISTS biz_invoice_tokens (token_hash TEXT PRIMARY KEY, invoice_id TEXT NOT NULL, created_at TEXT);

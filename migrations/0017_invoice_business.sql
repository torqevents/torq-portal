-- Invoices for anyone (with or without a Business Manager account), packages, tax and fee, full billing details.
ALTER TABLE biz_invoices ADD COLUMN business TEXT;
ALTER TABLE biz_invoices ADD COLUMN package TEXT;
ALTER TABLE biz_invoices ADD COLUMN subtotal_cents INTEGER;
ALTER TABLE biz_invoices ADD COLUMN tax_cents INTEGER DEFAULT 0;
ALTER TABLE biz_invoices ADD COLUMN fee_cents INTEGER DEFAULT 0;
ALTER TABLE biz_invoices ADD COLUMN to_phone TEXT;
ALTER TABLE biz_invoices ADD COLUMN to_address TEXT;   -- JSON: {line1, line2, city, state, zip}
-- Invoice numbers are never reused, even after a delete.
CREATE TABLE IF NOT EXISTS biz_invoice_seq (year INTEGER PRIMARY KEY, n INTEGER NOT NULL);

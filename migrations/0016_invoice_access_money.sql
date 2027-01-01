-- Who sold each invoice (their sales total only counts money the customer actually paid).
ALTER TABLE biz_invoices ADD COLUMN sold_by TEXT;
ALTER TABLE biz_invoices ADD COLUMN sold_by_name TEXT;
CREATE INDEX IF NOT EXISTS biz_invoices_sold ON biz_invoices(sold_by);
-- Who can see the company's money. Only the super admin can add or remove people.
CREATE TABLE IF NOT EXISTS money_access (user_id TEXT PRIMARY KEY, name TEXT, granted_by TEXT, granted_at TEXT);

-- Sponsorship agreements: made in Business Manager, signed online by TorqEvents and the sponsor.
-- Once sent, the agreement text is frozen and fingerprinted (SHA-256) so it can't change after signing.
CREATE TABLE IF NOT EXISTS biz_agreements (
  id TEXT PRIMARY KEY, account_id TEXT NOT NULL, number TEXT, status TEXT NOT NULL DEFAULT 'draft', -- draft | sent | signed | void | signed_external
  title TEXT, fields TEXT, doc_html TEXT, doc_hash TEXT, note TEXT,
  created_by TEXT, created_by_name TEXT, created_at TEXT, updated_at TEXT, sent_at TEXT,
  torq_name TEXT, torq_title TEXT, torq_email TEXT, torq_sig TEXT, torq_signed_at TEXT, torq_ip TEXT, torq_ua TEXT, torq_geo TEXT,
  signer_name TEXT, signer_title TEXT, signer_email TEXT, sponsor_sig TEXT, sponsor_signed_at TEXT, sponsor_ip TEXT, sponsor_ua TEXT, sponsor_geo TEXT,
  code_hash TEXT, code_expires TEXT, code_tries INTEGER DEFAULT 0, codes_sent INTEGER DEFAULT 0, code_verified_at TEXT,
  voided_at TEXT, void_reason TEXT
);
CREATE INDEX IF NOT EXISTS biz_agreements_acct ON biz_agreements(account_id);
-- Signing/viewing links (only the hash is stored). A link opened from the sponsor's portal gets its own short-lived token.
CREATE TABLE IF NOT EXISTS biz_agreement_tokens (token_hash TEXT PRIMARY KEY, agreement_id TEXT NOT NULL, expires TEXT NOT NULL, source TEXT);
-- Audit trail: every step with time, IP, device and approximate location. Rows are never edited or deleted.
CREATE TABLE IF NOT EXISTS biz_agreement_events (id INTEGER PRIMARY KEY AUTOINCREMENT, agreement_id TEXT NOT NULL, at TEXT NOT NULL, event TEXT NOT NULL, actor TEXT, ip TEXT, ua TEXT, geo TEXT, detail TEXT);
CREATE INDEX IF NOT EXISTS biz_agreement_events_a ON biz_agreement_events(agreement_id, id);
-- Sponsor logos for the website and flyers: the main logo (transparent background) and a white version.
CREATE TABLE IF NOT EXISTS biz_logos (account_id TEXT NOT NULL, kind TEXT NOT NULL, name TEXT, type TEXT, size INTEGER, data TEXT, uploaded_by TEXT, uploaded_at TEXT, PRIMARY KEY (account_id, kind));
CREATE TABLE IF NOT EXISTS biz_logo_requests (account_id TEXT PRIMARY KEY, requested_at TEXT, requested_by TEXT, sent_to TEXT);

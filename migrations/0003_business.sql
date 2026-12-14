-- TORQ Business Manager: sponsor accounts, their logins, and the leads TORQ assigns to them.
CREATE TABLE IF NOT EXISTS biz_accounts (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  package TEXT NOT NULL DEFAULT 'turbo',          -- ignition | turbo | redline | custom
  price_cents INTEGER,
  status TEXT NOT NULL DEFAULT 'active',          -- active | paused | ended
  shows_included INTEGER,
  features TEXT,                                  -- JSON list: booth, offer, social, results, leads
  starts_on TEXT, ends_on TEXT,
  website TEXT, logo_url TEXT, notes TEXT,
  created_by TEXT, created_at TEXT, updated_at TEXT
);
CREATE TABLE IF NOT EXISTS biz_users (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  name TEXT,
  pass_hash TEXT, pass_salt TEXT,
  invited_at TEXT, activated_at TEXT, last_login TEXT,
  onboarded INTEGER DEFAULT 0,
  disabled INTEGER DEFAULT 0,
  created_at TEXT
);
CREATE INDEX IF NOT EXISTS biz_users_account ON biz_users (account_id);
CREATE TABLE IF NOT EXISTS biz_sessions (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, expires TEXT NOT NULL, created_at TEXT);
CREATE TABLE IF NOT EXISTS biz_tokens (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, kind TEXT NOT NULL, expires TEXT NOT NULL, used INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS biz_leads (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  submission_id TEXT NOT NULL,
  snapshot TEXT NOT NULL,                         -- JSON: name, email, phone, vehicle, social, show
  stage TEXT DEFAULT 'new',                       -- new | contacted | booked | not_interested
  biz_note TEXT,
  assigned_by TEXT, assigned_at TEXT, updated_at TEXT,
  UNIQUE (account_id, submission_id)
);
CREATE INDEX IF NOT EXISTS biz_leads_account ON biz_leads (account_id);
-- Car owners who ticked "share my details with TORQ sponsors" on the vehicle form.
CREATE TABLE IF NOT EXISTS biz_optin (submission_id TEXT PRIMARY KEY, created_at TEXT);
-- Which ticket offer belongs to which sponsor account (for the results page).
CREATE TABLE IF NOT EXISTS biz_offer_links (offer_id TEXT PRIMARY KEY, account_id TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS biz_audit (id INTEGER PRIMARY KEY AUTOINCREMENT, account_id TEXT, actor TEXT, action TEXT, detail TEXT, at TEXT);

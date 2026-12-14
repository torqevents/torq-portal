-- TORQ Business Manager: 2-step sign-in (authenticator app codes) is required on every login.
ALTER TABLE biz_users ADD COLUMN totp_secret TEXT;   -- base32 secret, set once the person scans the QR code and confirms a code
ALTER TABLE biz_users ADD COLUMN mfa_on TEXT;        -- when 2-step sign-in was turned on
ALTER TABLE biz_users ADD COLUMN mfa_step INTEGER;   -- last 30-second step used, so a code can't be used twice
-- A sign-in that passed the password and is waiting for the 6-digit code (10 minutes, 5 tries).
CREATE TABLE IF NOT EXISTS biz_mfa (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, secret TEXT, expires TEXT NOT NULL, tries INTEGER DEFAULT 0);
-- Older sessions without 2-step sign-in are refused by the Worker, so everyone signs in again.

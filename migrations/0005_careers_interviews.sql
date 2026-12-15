-- Careers: virtual interview invites. The team picks two times; the applicant chooses one from the email.
CREATE TABLE IF NOT EXISTS careers_interviews (
  id TEXT PRIMARY KEY,
  app_id TEXT NOT NULL,            -- careers_applications.id (Supabase)
  email TEXT NOT NULL,
  name TEXT,
  role TEXT,
  slots TEXT NOT NULL,             -- JSON: two ISO start times (UTC)
  minutes INTEGER NOT NULL DEFAULT 30,
  link TEXT,                       -- video call link, sent once they pick a time
  token_hash TEXT NOT NULL UNIQUE, -- the link in the email carries the token; only its hash is kept
  status TEXT NOT NULL DEFAULT 'sent',   -- sent | booked | neither | replaced
  chosen INTEGER,                  -- 0 or 1
  chosen_at TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS careers_interviews_app ON careers_interviews (app_id, created_at);

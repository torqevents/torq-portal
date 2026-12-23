-- Team Hub "Sponsor sales": the sponsorship account managers' lead tracker.
CREATE TABLE IF NOT EXISTS sales_leads (
  id TEXT PRIMARY KEY, business TEXT NOT NULL, category TEXT, city TEXT, phone TEXT, email TEXT, instagram TEXT, website TEXT, contact_name TEXT,
  status TEXT NOT NULL DEFAULT 'new',            -- new | contacted | follow_up | interested | onboarded | not_interested
  package TEXT, owner_id TEXT, owner_name TEXT, next_step TEXT, next_date TEXT, last_contact_at TEXT, notes TEXT, source TEXT,
  created_by TEXT, created_by_name TEXT, created_at TEXT, updated_at TEXT, archived INTEGER DEFAULT 0
);
CREATE INDEX IF NOT EXISTS sales_leads_owner ON sales_leads(owner_id, status);
CREATE TABLE IF NOT EXISTS sales_activity (id INTEGER PRIMARY KEY AUTOINCREMENT, lead_id TEXT NOT NULL, at TEXT NOT NULL, user_id TEXT, user_name TEXT, kind TEXT, outcome TEXT, note TEXT);
CREATE INDEX IF NOT EXISTS sales_activity_lead ON sales_activity(lead_id, id);
CREATE TABLE IF NOT EXISTS sales_files (name TEXT PRIMARY KEY, type TEXT, data TEXT, uploaded_by TEXT, uploaded_at TEXT);

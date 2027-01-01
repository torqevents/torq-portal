-- One email per stage (30 days, 7 days, ended) for each sponsorship end date.
CREATE TABLE IF NOT EXISTS biz_end_alerts (account_id TEXT NOT NULL, ends_on TEXT NOT NULL, stage TEXT NOT NULL, sent_at TEXT, PRIMARY KEY (account_id, ends_on, stage));

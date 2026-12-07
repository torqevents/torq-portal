-- Events manager: one show record feeds tickets, vehicle submissions, media passes, check-in, voting, hub and email.
ALTER TABLE tix_events ADD COLUMN supa_id TEXT;         -- id of the matching row in Supabase "events" (used by the forms)
ALTER TABLE tix_events ADD COLUMN sectors TEXT;         -- JSON: {"tickets":1,"vehicles":1,"media":1}
ALTER TABLE tix_events ADD COLUMN confirmed_link TEXT;
ALTER TABLE tix_events ADD COLUMN archived INTEGER DEFAULT 0;

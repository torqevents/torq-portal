-- Team Hub Messages and Meetings. Message text, files, agendas, notes and action items are stored
-- encrypted (AES-256-GCM, done in the Worker); the database only ever holds ciphertext for them.
CREATE TABLE IF NOT EXISTS hub_people (id TEXT PRIMARY KEY, name TEXT, email TEXT, admin INTEGER DEFAULT 0, seen_at TEXT, last_nudge TEXT);
CREATE TABLE IF NOT EXISTS hub_channels (id TEXT PRIMARY KEY, kind TEXT NOT NULL, name TEXT, about TEXT, everyone INTEGER DEFAULT 0, admin_post INTEGER DEFAULT 0, members TEXT, created_by TEXT, archived INTEGER DEFAULT 0, created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')));
CREATE TABLE IF NOT EXISTS hub_msgs (id TEXT PRIMARY KEY, channel_id TEXT NOT NULL, user_id TEXT NOT NULL, user_name TEXT, body TEXT, file_name TEXT, file_type TEXT, file_size INTEGER, file_data TEXT, meeting_id TEXT, created_at TEXT NOT NULL, unsent_at TEXT, unsent_by TEXT);
CREATE INDEX IF NOT EXISTS hub_msgs_ch ON hub_msgs(channel_id, created_at);
CREATE TABLE IF NOT EXISTS hub_reads (user_id TEXT NOT NULL, channel_id TEXT NOT NULL, read_at TEXT, PRIMARY KEY (user_id, channel_id));
CREATE TABLE IF NOT EXISTS hub_meetings (id TEXT PRIMARY KEY, title TEXT NOT NULL, starts_at TEXT NOT NULL, mins INTEGER DEFAULT 30, agenda TEXT, notes TEXT, notes_at TEXT, items TEXT, invitees TEXT, channel_id TEXT, created_by TEXT, created_by_name TEXT, reminded INTEGER DEFAULT 0, ended_at TEXT, cancelled INTEGER DEFAULT 0, created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')));
CREATE TABLE IF NOT EXISTS hub_rtc_peers (peer_id TEXT PRIMARY KEY, meeting_id TEXT NOT NULL, user_id TEXT NOT NULL, user_name TEXT, joined_at TEXT, seen_at TEXT);
CREATE INDEX IF NOT EXISTS hub_rtc_peers_m ON hub_rtc_peers(meeting_id);
CREATE TABLE IF NOT EXISTS hub_rtc_sig (id INTEGER PRIMARY KEY AUTOINCREMENT, meeting_id TEXT, from_peer TEXT, to_peer TEXT, payload TEXT, created_at TEXT);
CREATE INDEX IF NOT EXISTS hub_rtc_sig_to ON hub_rtc_sig(to_peer, id);
INSERT OR IGNORE INTO hub_channels (id, kind, name, about, everyone, admin_post) VALUES ('announcements', 'channel', 'announcements', 'Team news. Only admins post here.', 1, 1);
INSERT OR IGNORE INTO hub_channels (id, kind, name, about, everyone, admin_post) VALUES ('general', 'channel', 'general', 'Everyone at TORQ', 1, 0);

-- Team Hub trainings: one library (in code), assigned to people one by one.
CREATE TABLE IF NOT EXISTS hub_training (user_id TEXT NOT NULL, training_id TEXT NOT NULL, user_name TEXT, assigned_by TEXT, assigned_by_name TEXT, assigned_at TEXT, due TEXT, done_at TEXT, PRIMARY KEY (user_id, training_id));
CREATE INDEX IF NOT EXISTS hub_training_t ON hub_training(training_id);

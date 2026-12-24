-- Edits learned automatically from the application pages (side panel, while "learn from my edits" is on).
-- Each row keeps the answer it replaced, so Undo puts it back exactly (or removes the answer if there was none).
CREATE TABLE learned_edits (
  id TEXT PRIMARY KEY NOT NULL,
  question_key TEXT NOT NULL,
  question_text TEXT NOT NULL,
  new_value TEXT NOT NULL,
  old_value TEXT,
  old_confirmed INTEGER,
  kind TEXT NOT NULL CHECK(kind IN ('answer','list_choice')),
  job_id TEXT,
  url TEXT,
  created_at INTEGER NOT NULL,
  undone_at INTEGER
) STRICT;
CREATE INDEX learned_edits_time ON learned_edits(created_at);

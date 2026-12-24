-- F01 Today: items you snoozed (until a time) or dismissed (until NULL). Keyed by section and job, so one dismissal
-- hides one item; a new need (another section) still shows.
CREATE TABLE today_hidden (
  item_key TEXT PRIMARY KEY NOT NULL,
  until INTEGER,
  created_at INTEGER NOT NULL
) STRICT;

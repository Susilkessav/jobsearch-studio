-- Email receipts (apps/server/src/mail.ts). One row per Gmail message looked at, so each is decided once.
-- Rows about an application this tool never saw keep only the sender, subject and date (no text).
-- state: shadow (would record; shadow mode) | recorded | ask (unknown: Today asks you) | notice (not finished)
--        | answered | dismissed | corroborates (already submitted) | ignored | undone
CREATE TABLE mail_receipts (
  message_id TEXT PRIMARY KEY NOT NULL,
  received_at INTEGER NOT NULL,
  from_addr TEXT NOT NULL,
  subject TEXT NOT NULL,
  excerpt TEXT,
  kind TEXT,
  verdict TEXT NOT NULL CHECK(verdict IN ('completed','not_completed','unknown','ignored')),
  job_id TEXT REFERENCES jobs(id),
  job_ids_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(job_ids_json)),
  reason TEXT NOT NULL,
  state TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  decided_at INTEGER
) STRICT;
CREATE INDEX mail_receipts_state ON mail_receipts(state, received_at);
-- Switches live in app_settings (002): mail_receipts_mode = shadow | on; mail_last_scan; mail_error.

-- R4: the send log. One row per approved email (first message or the one follow-up). It's written before anything is
-- sent, with its own Message-ID, so a retry or a second press reuses it and a lost confirmation is resolved by finding
-- that Message-ID in Sent instead of sending again.
-- state: queued (approved, waiting for its time) | held (a check stopped it; reason) | sending | sent | unknown
--        (Gmail didn't answer; checking Sent) | failed (not sent; reason) | cancelled (edited, replied, bounced, …)
CREATE TABLE sends (
  id TEXT PRIMARY KEY NOT NULL,
  message_id TEXT NOT NULL REFERENCES messages(id),
  contact_id TEXT NOT NULL REFERENCES contacts(id),
  to_addr TEXT NOT NULL,
  subject TEXT NOT NULL,
  body_sha TEXT NOT NULL,
  rfc822_id TEXT NOT NULL UNIQUE,
  reply_to_send TEXT REFERENCES sends(id),
  state TEXT NOT NULL CHECK(state IN ('queued','held','sending','sent','unknown','failed','cancelled')),
  reason TEXT,
  approved_at INTEGER NOT NULL,
  due_at INTEGER NOT NULL,
  sent_at INTEGER,
  gmail_id TEXT,
  thread_id TEXT,
  checked_at INTEGER,
  updated_at INTEGER NOT NULL
) STRICT;
CREATE INDEX sends_state ON sends(state, due_at);
CREATE UNIQUE INDEX sends_one_active ON sends(message_id) WHERE state IN ('queued','held','sending','unknown');

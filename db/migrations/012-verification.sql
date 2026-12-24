-- R2: verification emails used once, and visible account states.
-- An emailed code or link is used at most once: its Gmail message id is kept (never the code or the link).
CREATE TABLE verification_uses (
  message_id TEXT PRIMARY KEY NOT NULL,
  host TEXT NOT NULL,
  used_at INTEGER NOT NULL
) STRICT;
-- Account states: created → waiting_email → verified → signed_in, or needs_you (note says why: wrong password,
-- expired link, CAPTCHA, no email). 'failed' is kept for rows written before this.
CREATE TABLE ats_accounts_new (
  host TEXT PRIMARY KEY NOT NULL,
  email TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('created','waiting_email','verified','signed_in','needs_you','failed')),
  note TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;
INSERT INTO ats_accounts_new SELECT host, email, state, note, created_at, updated_at FROM ats_accounts;
DROP TABLE ats_accounts;
ALTER TABLE ats_accounts_new RENAME TO ats_accounts;

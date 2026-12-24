-- What Studio knows about each account, apart from ats_accounts, whose state and note only say how the last run ended
-- (a CAPTCHA there is not an account). Times only: no password, code or link is ever kept here.
-- account_key: the host, or host/employer where employers share one host. A row in ats_accounts uses the same key.
CREATE TABLE account_intents (
  account_key TEXT PRIMARY KEY NOT NULL,
  host TEXT NOT NULL,
  job_id TEXT REFERENCES jobs(id),   -- the application the latest create was for
  exists_at INTEGER,                 -- first known to exist (an outcome, or the site said so)
  worked_at INTEGER,                 -- first outcome showing the login given for it is right
  handed_at INTEGER,                 -- when a login for it was last given to the extension
  requested_at INTEGER,              -- the latest create, saved before its press, while it may have been pressed
  earlier_at INTEGER,                -- an older create that may have been pressed and never reported back
  lease_until INTEGER,               -- until then, only the run that saved requested_at may create
  tried_at INTEGER,                  -- the latest sign-in try, until an outcome shows it worked
  refused_at INTEGER                 -- when the site last refused the login
) STRICT;
-- Accounts already shown to exist. Any other row only says why a run stopped, so it isn't copied.
INSERT INTO account_intents (account_key, host, exists_at, worked_at)
  SELECT host, host, created_at, created_at FROM ats_accounts WHERE state IN ('created','waiting_email','verified','signed_in');
-- An emailed code or link one run has taken but not entered yet: no other run gets it until then. Once entered, its
-- message id moves to verification_uses and it is never given again.
CREATE TABLE verification_claims (
  message_id TEXT PRIMARY KEY NOT NULL,
  host TEXT NOT NULL,
  until INTEGER NOT NULL
) STRICT;

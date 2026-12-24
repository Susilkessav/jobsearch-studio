-- F13: reach out, then apply automatically. One row per job in the queue.
-- state: waiting_resume (draft not approved yet) | waiting_outreach (reach out first) | scheduled (due_at set)
--        | running (the extension took it; lease until lease_until) | would_submit (trial: everything but Submit)
--        | submitted | left_for_you (filled or stopped, reason says why) | removed (you took it out)
CREATE TABLE auto_apply (
  job_id TEXT PRIMARY KEY NOT NULL REFERENCES jobs(id),
  verdict TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('waiting_resume','waiting_outreach','scheduled','running','would_submit','submitted','left_for_you','removed')),
  due_at INTEGER,
  lease_until INTEGER,
  attempts INTEGER NOT NULL DEFAULT 0,
  reason TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;
CREATE INDEX auto_apply_due ON auto_apply(state, due_at);
-- Sensitive and demographic answers you allowed for auto-apply, by exact wording. A different wording is never
-- assumed: the form is left for you.
CREATE TABLE auto_answers (
  question_key TEXT PRIMARY KEY NOT NULL,
  question_text TEXT NOT NULL,
  answer_text TEXT NOT NULL,
  approved_at INTEGER NOT NULL
) STRICT;
-- One-time permission for one submission, issued only when mode is on and the site is Tested.
CREATE TABLE auto_grants (
  token TEXT PRIMARY KEY NOT NULL,
  job_id TEXT NOT NULL REFERENCES jobs(id),
  expires_at INTEGER NOT NULL,
  used_at INTEGER
) STRICT;

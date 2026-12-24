-- R2: email tracking beyond receipts. verdict 'status' is a suggested stage change (rejection, interview, assessment,
-- offer, a person's reply) that waits for your Yes; suggest names which. thread_id keeps a conversation on its job.
-- New states: suggest (waiting for you) | accepted | declined (wrong kind) | dismissed (not this job).
CREATE TABLE mail_receipts_new (
  message_id TEXT PRIMARY KEY NOT NULL,
  received_at INTEGER NOT NULL,
  from_addr TEXT NOT NULL,
  subject TEXT NOT NULL,
  excerpt TEXT,
  kind TEXT,
  verdict TEXT NOT NULL CHECK(verdict IN ('completed','not_completed','unknown','ignored','status')),
  job_id TEXT REFERENCES jobs(id),
  job_ids_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(job_ids_json)),
  reason TEXT NOT NULL,
  state TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  decided_at INTEGER,
  thread_id TEXT,
  suggest TEXT CHECK(suggest IS NULL OR suggest IN ('rejection','interview','assessment','offer','reply'))
) STRICT;
INSERT INTO mail_receipts_new (message_id,received_at,from_addr,subject,excerpt,kind,verdict,job_id,job_ids_json,reason,state,created_at,decided_at)
  SELECT message_id,received_at,from_addr,subject,excerpt,kind,verdict,job_id,job_ids_json,reason,state,created_at,decided_at FROM mail_receipts;
DROP TABLE mail_receipts;
ALTER TABLE mail_receipts_new RENAME TO mail_receipts;
CREATE INDEX mail_receipts_state ON mail_receipts(state, received_at);
CREATE INDEX mail_receipts_thread ON mail_receipts(thread_id);

ALTER TABLE targets ADD COLUMN signal_kind TEXT CHECK(signal_kind IN ('hiring','launch','intro','stealth'));
ALTER TABLE targets ADD COLUMN signal_url TEXT;
ALTER TABLE targets ADD COLUMN signal_text TEXT;
ALTER TABLE targets ADD COLUMN signal_at INTEGER;
ALTER TABLE targets ADD COLUMN intermediary TEXT;
ALTER TABLE targets ADD COLUMN linked_job_id TEXT REFERENCES jobs(id);
ALTER TABLE targets ADD COLUMN link_evidence TEXT;
ALTER TABLE contacts ADD COLUMN company_name TEXT;
ALTER TABLE messages ADD COLUMN outreach_evidence TEXT CHECK(outreach_evidence IS NULL OR json_valid(outreach_evidence));

-- A company-only conversation can have a reminder before there is a job.
ALTER TABLE followups RENAME TO followups_with_job;
CREATE TABLE followups (
  id TEXT PRIMARY KEY NOT NULL,
  job_id TEXT REFERENCES jobs(id),
  contact_id TEXT REFERENCES contacts(id),
  message_id TEXT REFERENCES messages(id),
  kind TEXT NOT NULL CHECK(kind IN ('message','application','reply')),
  note TEXT NOT NULL,
  due_at INTEGER NOT NULL,
  state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','done','cancelled')),
  closed_reason TEXT,
  created_at INTEGER NOT NULL,
  closed_at INTEGER,
  CHECK(job_id IS NOT NULL OR (kind='message' AND contact_id IS NOT NULL))
) STRICT;
INSERT INTO followups SELECT * FROM followups_with_job;
DROP TABLE followups_with_job;
CREATE INDEX followups_due ON followups(state,due_at);
CREATE INDEX followups_job ON followups(job_id,state);

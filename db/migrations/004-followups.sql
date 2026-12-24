-- Follow-up reminders. Kept out of `tasks` (that is the worker queue; it fails unknown kinds).
CREATE TABLE followups (
  id TEXT PRIMARY KEY NOT NULL,
  job_id TEXT NOT NULL REFERENCES jobs(id),
  contact_id TEXT REFERENCES contacts(id),
  message_id TEXT REFERENCES messages(id),
  kind TEXT NOT NULL CHECK(kind IN ('message','application','reply')),
  note TEXT NOT NULL,
  due_at INTEGER NOT NULL,
  state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','done','cancelled')),
  closed_reason TEXT,
  created_at INTEGER NOT NULL,
  closed_at INTEGER
) STRICT;
CREATE INDEX followups_due ON followups(state,due_at);
CREATE INDEX followups_job ON followups(job_id,state);

-- Contacts belong to the job they were added for (pasted jobs often have no company record).
ALTER TABLE contacts ADD COLUMN job_id TEXT REFERENCES jobs(id);
CREATE INDEX contacts_job ON contacts(job_id);

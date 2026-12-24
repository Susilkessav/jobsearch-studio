-- R5: your notes per interview round (who, what they asked, what to follow up). at: when the round is or was.
CREATE TABLE interview_notes (
  id TEXT PRIMARY KEY NOT NULL,
  job_id TEXT NOT NULL REFERENCES jobs(id),
  round INTEGER NOT NULL,
  at INTEGER,
  note TEXT NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX interview_notes_job ON interview_notes(job_id, round);

-- F02: your correction to one requirement line of a posting (by a hash of the line): you have it, it's a gap, or it
-- doesn't matter for you.
CREATE TABLE requirement_notes (
  job_id TEXT NOT NULL REFERENCES jobs(id),
  line_key TEXT NOT NULL,
  verdict TEXT NOT NULL CHECK(verdict IN ('have','gap','ignore')),
  note TEXT,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (job_id, line_key)
) STRICT;

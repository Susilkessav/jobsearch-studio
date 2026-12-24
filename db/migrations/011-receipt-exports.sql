CREATE TABLE receipt_exports (
  path TEXT PRIMARY KEY NOT NULL,
  job_id TEXT NOT NULL REFERENCES jobs(id),
  content TEXT,
  pending INTEGER NOT NULL DEFAULT 1 CHECK(pending IN (0,1)),
  error TEXT
) STRICT;

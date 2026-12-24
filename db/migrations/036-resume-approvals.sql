CREATE TABLE resume_approval_batches (
  id TEXT PRIMARY KEY NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE resume_approval_items (
  batch_id TEXT NOT NULL REFERENCES resume_approval_batches(id),
  job_id TEXT NOT NULL,
  position INTEGER NOT NULL,
  company TEXT NOT NULL,
  title TEXT NOT NULL,
  tex_sha TEXT NOT NULL,
  review_version TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('pending','approved','changed','failed')),
  reason TEXT,
  PRIMARY KEY(batch_id, job_id)
) STRICT;
CREATE INDEX resume_approval_pending ON resume_approval_items(state, batch_id, position);

CREATE TABLE flip_approvals (
  id TEXT PRIMARY KEY NOT NULL,
  job_id TEXT NOT NULL,
  intent_json TEXT NOT NULL CHECK(json_valid(intent_json)),
  result_json TEXT NOT NULL CHECK(json_valid(result_json)),
  done INTEGER NOT NULL DEFAULT 0 CHECK(done IN (0,1,2)),
  created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX flip_approval_job ON flip_approvals(job_id,done,created_at);

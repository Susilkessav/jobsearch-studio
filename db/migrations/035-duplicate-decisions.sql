CREATE TABLE duplicate_decisions (
  left_id TEXT NOT NULL REFERENCES jobs(id),
  right_id TEXT NOT NULL REFERENCES jobs(id),
  decision TEXT NOT NULL CHECK(decision IN ('same','different','later')),
  keep_id TEXT REFERENCES jobs(id),
  evidence_json TEXT NOT NULL CHECK(json_valid(evidence_json)),
  decided_at INTEGER NOT NULL,
  PRIMARY KEY(left_id,right_id),
  CHECK(left_id < right_id)
) STRICT;

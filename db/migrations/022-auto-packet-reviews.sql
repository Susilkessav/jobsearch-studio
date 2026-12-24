CREATE TABLE auto_packet_reviews (
  job_id TEXT PRIMARY KEY NOT NULL REFERENCES jobs(id),
  id TEXT NOT NULL UNIQUE,
  url TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  packet_json TEXT NOT NULL CHECK(json_valid(packet_json)),
  observed_at INTEGER NOT NULL,
  approved_at INTEGER,
  queued_at INTEGER
) STRICT;

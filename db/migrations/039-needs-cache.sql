-- Needs you's open questions per job, kept across restarts: rebuilding them for the queued jobs after every
-- restart, or after any answer you saved, took ~16 s. `stamp` is the job's latest event, its writing and your answers;
-- `job_stamp` leaves out your answers, so after an answer an unchanged job's rows are shown while they're rebuilt.
CREATE TABLE needs_cache (
  job_id TEXT PRIMARY KEY NOT NULL,
  stamp TEXT NOT NULL,
  job_stamp TEXT NOT NULL,
  rows_json TEXT NOT NULL
) STRICT;

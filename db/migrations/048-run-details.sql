-- More about each automatic run (docs/UNIVERSAL-APPLYING.md, phase 2). Only adds, so an older Studio still runs on this
-- database. None of it holds an answer or anything else a field held.
ALTER TABLE auto_runs ADD COLUMN detail TEXT;       -- what exactly it was, under the main code (run-codes.ts)
ALTER TABLE auto_runs ADD COLUMN codes_json TEXT;   -- every main code the last check gave, the one to act on first
ALTER TABLE auto_runs ADD COLUMN stages_json TEXT;  -- when each stage was first reached; the last is its last known state.
                                                    -- NULL: a run from before this was kept, so how far it got is unknown
-- Your first check of a job's filled form: every field, before you changed any. One per job, never replaced.
CREATE TABLE field_reviews (
  job_id TEXT PRIMARY KEY NOT NULL REFERENCES jobs(id),
  attempt TEXT NOT NULL,       -- the Fill it was about
  checked INTEGER NOT NULL,    -- how many fields it showed
  wrong_json TEXT NOT NULL,    -- the labels of those that were wrong or missing; [] means all were right
  at INTEGER NOT NULL
) STRICT;

-- Model cost controls (docs/MODEL-PLAN.md phases 3-4): which job a call was for and whether it was background
-- work (the daily soft limit and the loop guard read these), and answers reused for the same prompt within 7 days.
ALTER TABLE model_calls ADD COLUMN job_id TEXT;
ALTER TABLE model_calls ADD COLUMN background INTEGER NOT NULL DEFAULT 0;
CREATE INDEX model_calls_job ON model_calls(job_id, at);
CREATE TABLE model_cache (
  key TEXT PRIMARY KEY NOT NULL,
  task TEXT NOT NULL,
  text TEXT NOT NULL,
  at INTEGER NOT NULL
) STRICT;

-- Step 7: answers you gave for one job's application form (company-specific questions like "first location
-- preference"). Answers to questions with a known meaning (sponsorship, school, …) also go to profile_answers,
-- so every later form reuses them.
CREATE TABLE job_answers (
  job_id TEXT NOT NULL REFERENCES jobs(id),
  field_id TEXT NOT NULL, -- the form's field id (Greenhouse: question_69271370, school--0, …)
  label TEXT NOT NULL,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (job_id, field_id)
) STRICT;

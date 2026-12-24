-- R3: people across jobs, and startup targets.
-- company_key groups a person with their company even when the job has no company record (briefs.ts companyKey).
-- email_status: unverified (default; never guessed) | confirmed (you checked it) | bounced.
ALTER TABLE contacts ADD COLUMN company_key TEXT;
ALTER TABLE contacts ADD COLUMN email_status TEXT NOT NULL DEFAULT 'unverified' CHECK(email_status IN ('unverified','confirmed','bounced'));
ALTER TABLE contacts ADD COLUMN notes TEXT;
CREATE INDEX contacts_company_key ON contacts(company_key);
-- A company you want to work at, with or without an open job. One per company (no duplicate targets).
CREATE TABLE targets (
  company_key TEXT PRIMARY KEY NOT NULL,
  company TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'researching' CHECK(status IN ('researching','reach_out','applied','skip')),
  note TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;

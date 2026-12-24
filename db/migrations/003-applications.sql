-- JobSearch Studio v1: answers, approved artifacts, contacts, messages, receipts.
-- Application status itself stays in job_events (append-only); these tables hold the evidence.
CREATE TABLE profile_answers (
  id TEXT PRIMARY KEY NOT NULL,
  question_key TEXT NOT NULL UNIQUE, -- normalized question text
  question_text TEXT NOT NULL,
  answer_text TEXT NOT NULL,
  source TEXT NOT NULL CHECK(source IN ('user','facts','draft')),
  confirmed INTEGER NOT NULL DEFAULT 0 CHECK(confirmed IN (0,1)),
  updated_at INTEGER NOT NULL
) STRICT;

CREATE TABLE artifacts (
  id TEXT PRIMARY KEY NOT NULL,
  job_id TEXT NOT NULL REFERENCES jobs(id),
  pdf_sha256 TEXT NOT NULL,
  tex_sha256 TEXT NOT NULL,
  facts_sha256 TEXT NOT NULL,
  author TEXT NOT NULL CHECK(author IN ('resume2','ollama','manual')),
  folio_project_id TEXT,
  folio_build_id TEXT,
  gates_json TEXT NOT NULL CHECK(json_valid(gates_json)),
  path TEXT NOT NULL, -- artifacts/<pdf_sha256>/
  approved_at INTEGER,
  created_at INTEGER NOT NULL,
  UNIQUE(job_id,pdf_sha256)
) STRICT;
CREATE INDEX artifacts_job ON artifacts(job_id,created_at DESC);

CREATE TABLE contacts (
  id TEXT PRIMARY KEY NOT NULL,
  company_id TEXT REFERENCES companies(id),
  name TEXT NOT NULL,
  role TEXT,
  email TEXT, -- unknown stays NULL; never guessed
  profile_url TEXT,
  relationship TEXT NOT NULL CHECK(relationship IN ('known','referral','recruiter','hiring_manager','public','unverified')),
  source TEXT NOT NULL,
  do_not_contact INTEGER NOT NULL DEFAULT 0 CHECK(do_not_contact IN (0,1)),
  created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX contacts_company ON contacts(company_id);

CREATE TABLE messages (
  id TEXT PRIMARY KEY NOT NULL,
  job_id TEXT REFERENCES jobs(id),
  contact_id TEXT REFERENCES contacts(id),
  channel TEXT NOT NULL CHECK(channel IN ('email','linkedin','other')),
  direction TEXT NOT NULL CHECK(direction IN ('out','in')),
  state TEXT NOT NULL CHECK(state IN ('draft','copied','sent','received','bounced')),
  subject TEXT,
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  sent_at INTEGER,
  CHECK(direction='out' OR state IN ('received','bounced'))
) STRICT;
CREATE INDEX messages_job ON messages(job_id,created_at);
CREATE INDEX messages_contact ON messages(contact_id,created_at);

CREATE TABLE receipts (
  id TEXT PRIMARY KEY NOT NULL,
  job_id TEXT NOT NULL REFERENCES jobs(id),
  artifact_id TEXT REFERENCES artifacts(id),
  evidence TEXT NOT NULL CHECK(evidence IN ('confirmation_page','email','user_report')),
  url TEXT,
  text TEXT,
  captured_at INTEGER NOT NULL
) STRICT;
CREATE INDEX receipts_job ON receipts(job_id,captured_at);

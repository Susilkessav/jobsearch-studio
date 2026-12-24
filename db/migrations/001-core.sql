-- Proposed discovery-domain schema, 2026-09-29. No live database is created by this file.
-- Apply via a versioned migration runner to a new database; not an idempotent bootstrap.
-- All *_at / *_until / *_after times are integer Unix milliseconds in UTC.
-- IDs are application-generated UUIDs. JSON must also pass versioned application schemas.
-- Auth/session tables and provider-specific integrations are implementation migrations.
PRAGMA foreign_keys = ON;
PRAGMA journal_mode = WAL;
PRAGMA synchronous = FULL;
PRAGMA busy_timeout = 5000;

BEGIN;

CREATE TABLE companies (
  id TEXT PRIMARY KEY NOT NULL,
  display_name TEXT NOT NULL,
  domain TEXT, -- Domain is evidence, not a globally unique legal-entity identifier.
  careers_url TEXT,
  identity_evidence_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(identity_evidence_json)),
  revision INTEGER NOT NULL DEFAULT 1 CHECK(revision > 0),
  created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE sources (
  id TEXT PRIMARY KEY NOT NULL,
  source_key TEXT NOT NULL UNIQUE, -- Stable provider/tenant or mailbox/feed identity.
  connector TEXT NOT NULL,
  company_id TEXT REFERENCES companies(id),
  config_json TEXT NOT NULL CHECK(json_valid(config_json)), -- Never credentials.
  config_revision INTEGER NOT NULL DEFAULT 1 CHECK(config_revision > 0),
  access_state TEXT NOT NULL CHECK(access_state IN ('enabled','paused','needs_setup','blocked')),
  coverage_kind TEXT NOT NULL CHECK(coverage_kind IN ('inventory','window','delta','manual')),
  scope_key TEXT NOT NULL, -- Includes filter and tenant scope; changes reset absence baseline.
  interval_seconds INTEGER CHECK(interval_seconds > 0),
  next_due_at INTEGER,
  committed_cursor_json TEXT CHECK(committed_cursor_json IS NULL OR json_valid(committed_cursor_json)),
  last_success_at INTEGER,
  attribution_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(attribution_json)),
  retention_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(retention_json)),
  created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX sources_due ON sources(access_state,next_due_at);

CREATE TABLE tasks (
  id TEXT PRIMARY KEY NOT NULL,
  kind TEXT NOT NULL,
  entity_id TEXT NOT NULL, -- Polymorphic reference validated by the task handler.
  input_key TEXT NOT NULL,
  work_key TEXT NOT NULL UNIQUE,
  payload_json TEXT NOT NULL CHECK(json_valid(payload_json)),
  state TEXT NOT NULL CHECK(state IN ('queued','running','succeeded','failed','cancelled')),
  due_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0 CHECK(attempts >= 0),
  lease_generation INTEGER NOT NULL DEFAULT 0 CHECK(lease_generation >= 0),
  lease_owner TEXT,
  lease_until INTEGER,
  last_error_json TEXT CHECK(last_error_json IS NULL OR json_valid(last_error_json)),
  created_at INTEGER NOT NULL,
  CHECK((state = 'running' AND lease_owner IS NOT NULL AND lease_until IS NOT NULL)
     OR (state <> 'running' AND lease_owner IS NULL AND lease_until IS NULL))
) STRICT;
CREATE INDEX tasks_due ON tasks(state,due_at);
CREATE INDEX tasks_expired ON tasks(state,lease_until);

CREATE TABLE source_runs (
  id TEXT PRIMARY KEY NOT NULL,
  source_id TEXT NOT NULL REFERENCES sources(id),
  task_id TEXT NOT NULL REFERENCES tasks(id),
  lease_generation INTEGER NOT NULL,
  config_revision INTEGER NOT NULL,
  scope_key TEXT NOT NULL,
  coverage_kind TEXT NOT NULL CHECK(coverage_kind IN ('inventory','window','delta','manual')),
  state TEXT NOT NULL CHECK(state IN ('running','complete','partial','not_modified','failed','abandoned')),
  cursor_json TEXT CHECK(cursor_json IS NULL OR json_valid(cursor_json)),
  coverage_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(coverage_json)),
  started_at INTEGER NOT NULL,
  finished_at INTEGER,
  CHECK((state = 'running' AND finished_at IS NULL) OR (state <> 'running' AND finished_at IS NOT NULL)),
  UNIQUE(id,source_id)
) STRICT;
CREATE UNIQUE INDEX one_active_run_per_source ON source_runs(source_id) WHERE state = 'running';

CREATE TABLE source_documents (
  id TEXT PRIMARY KEY NOT NULL,
  source_id TEXT NOT NULL REFERENCES sources(id),
  external_key TEXT NOT NULL, -- Posting ID, message ID, RSS GUID, HN comment ID, X post ID.
  original_url TEXT,
  first_seen_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  UNIQUE(source_id,external_key),
  UNIQUE(id,source_id),
  CHECK(last_seen_at >= first_seen_at)
) STRICT;

CREATE TABLE document_versions (
  id TEXT PRIMARY KEY NOT NULL,
  document_id TEXT NOT NULL REFERENCES source_documents(id),
  raw_sha256 TEXT NOT NULL,
  media_type TEXT NOT NULL,
  payload BLOB, -- May be purged under retention policy; identity/hash survive if permitted.
  metadata_json TEXT NOT NULL CHECK(json_valid(metadata_json)),
  retained_until INTEGER,
  created_at INTEGER NOT NULL,
  UNIQUE(document_id,raw_sha256),
  UNIQUE(id,document_id)
) STRICT;

CREATE TABLE run_observations (
  run_id TEXT NOT NULL,
  source_id TEXT NOT NULL,
  document_id TEXT NOT NULL,
  document_version_id TEXT NOT NULL,
  observed_at INTEGER NOT NULL,
  transport_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(transport_json)),
  PRIMARY KEY(run_id,document_id,document_version_id),
  FOREIGN KEY(run_id,source_id) REFERENCES source_runs(id,source_id),
  FOREIGN KEY(document_id,source_id) REFERENCES source_documents(id,source_id),
  FOREIGN KEY(document_version_id,document_id) REFERENCES document_versions(id,document_id)
) STRICT;

CREATE TABLE listings (
  id TEXT PRIMARY KEY NOT NULL,
  document_id TEXT NOT NULL REFERENCES source_documents(id),
  local_key TEXT NOT NULL, -- Stable role identity within a multi-role document, not array position.
  first_seen_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  availability TEXT NOT NULL DEFAULT 'unknown' CHECK(availability IN ('open','not_listed','closed_confirmed','unknown')),
  UNIQUE(document_id,local_key),
  UNIQUE(id,document_id),
  CHECK(last_seen_at >= first_seen_at)
) STRICT;

CREATE TABLE listing_versions (
  id TEXT PRIMARY KEY NOT NULL,
  listing_id TEXT NOT NULL,
  document_id TEXT NOT NULL,
  document_version_id TEXT NOT NULL,
  extractor_version TEXT NOT NULL,
  meaningful_hash TEXT NOT NULL,
  normalized_json TEXT NOT NULL CHECK(json_valid(normalized_json)),
  created_at INTEGER NOT NULL,
  FOREIGN KEY(listing_id,document_id) REFERENCES listings(id,document_id),
  FOREIGN KEY(document_version_id,document_id) REFERENCES document_versions(id,document_id),
  UNIQUE(listing_id,document_version_id,extractor_version,meaningful_hash)
) STRICT;

CREATE TABLE jobs (
  id TEXT PRIMARY KEY NOT NULL,
  company_id TEXT REFERENCES companies(id),
  kind TEXT NOT NULL CHECK(kind IN ('lead','opening')),
  merged_into_id TEXT REFERENCES jobs(id),
  revision INTEGER NOT NULL DEFAULT 1 CHECK(revision > 0),
  first_seen_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  CHECK(merged_into_id IS NULL OR merged_into_id <> id)
) STRICT;

CREATE TABLE job_listings (
  listing_id TEXT PRIMARY KEY NOT NULL REFERENCES listings(id),
  job_id TEXT NOT NULL REFERENCES jobs(id),
  match_rule TEXT NOT NULL,
  linked_at INTEGER NOT NULL
) STRICT;
CREATE INDEX job_listings_job ON job_listings(job_id);

CREATE TABLE job_identifiers (
  namespace TEXT NOT NULL, -- e.g. greenhouse:<board>:posting, never a global bare req number.
  value TEXT NOT NULL,
  job_id TEXT NOT NULL REFERENCES jobs(id),
  listing_version_id TEXT NOT NULL REFERENCES listing_versions(id),
  PRIMARY KEY(namespace,value)
) STRICT;

CREATE TABLE job_versions (
  id TEXT PRIMARY KEY NOT NULL,
  job_id TEXT NOT NULL REFERENCES jobs(id),
  version_number INTEGER NOT NULL CHECK(version_number > 0),
  input_hash TEXT NOT NULL, -- Complete selected evidence + projection version; not just description.
  title TEXT NOT NULL,
  canonical_url TEXT,
  normalized_json TEXT NOT NULL CHECK(json_valid(normalized_json)),
  created_at INTEGER NOT NULL,
  UNIQUE(job_id,version_number),
  UNIQUE(id,job_id)
) STRICT;
CREATE INDEX job_versions_latest ON job_versions(job_id,version_number DESC);

CREATE TABLE job_version_inputs (
  job_version_id TEXT NOT NULL REFERENCES job_versions(id),
  listing_version_id TEXT NOT NULL REFERENCES listing_versions(id),
  PRIMARY KEY(job_version_id,listing_version_id)
) STRICT;

CREATE TABLE field_evidence (
  id TEXT PRIMARY KEY NOT NULL,
  job_version_id TEXT NOT NULL,
  listing_version_id TEXT NOT NULL,
  field_name TEXT NOT NULL,
  value_json TEXT NOT NULL CHECK(json_valid(value_json)),
  source_path TEXT,
  excerpt TEXT,
  evidence_kind TEXT NOT NULL CHECK(evidence_kind IN ('explicit','inferred','historical','manual')),
  observed_at INTEGER NOT NULL,
  valid_until INTEGER,
  FOREIGN KEY(job_version_id,listing_version_id) REFERENCES job_version_inputs(job_version_id,listing_version_id),
  CHECK(source_path IS NOT NULL OR excerpt IS NOT NULL)
) STRICT;

CREATE TABLE preference_versions (
  id TEXT PRIMARY KEY NOT NULL,
  version_number INTEGER NOT NULL UNIQUE CHECK(version_number > 0),
  preferences_json TEXT NOT NULL CHECK(json_valid(preferences_json)),
  created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE assessments (
  id TEXT PRIMARY KEY NOT NULL,
  job_version_id TEXT NOT NULL,
  job_id TEXT NOT NULL,
  preference_version_id TEXT NOT NULL REFERENCES preference_versions(id),
  rules_version TEXT NOT NULL,
  input_key TEXT NOT NULL UNIQUE,
  sponsorship TEXT NOT NULL CHECK(sponsorship IN ('explicit_yes','conditional','explicit_no','unknown','conflicting')),
  seniority TEXT NOT NULL CHECK(seniority IN ('entry_level','borderline','out_of_scope','unknown')),
  geography TEXT NOT NULL CHECK(geography IN ('us_compatible','explicit_conflict','unresolved')),
  authenticity TEXT NOT NULL CHECK(authenticity IN ('employer_verified','platform_published','unverified','needs_review')),
  availability TEXT NOT NULL CHECK(availability IN ('open','not_listed','closed_confirmed','unknown')),
  details_json TEXT NOT NULL CHECK(json_valid(details_json)),
  assessed_at INTEGER NOT NULL,
  valid_until INTEGER NOT NULL,
  FOREIGN KEY(job_version_id,job_id) REFERENCES job_versions(id,job_id),
  CHECK(valid_until > assessed_at)
) STRICT;
CREATE INDEX assessments_filter ON assessments(sponsorship,seniority,geography,availability);
CREATE INDEX assessments_job_time ON assessments(job_id,assessed_at DESC);

CREATE TABLE job_user_state (
  job_id TEXT PRIMARY KEY NOT NULL REFERENCES jobs(id),
  state TEXT NOT NULL CHECK(state IN ('unread','seen','saved','dismissed')),
  reason TEXT,
  revision INTEGER NOT NULL DEFAULT 1 CHECK(revision > 0),
  updated_at INTEGER NOT NULL
) STRICT;

CREATE TABLE identity_decisions (
  id TEXT PRIMARY KEY NOT NULL,
  left_job_id TEXT NOT NULL REFERENCES jobs(id),
  right_job_id TEXT NOT NULL REFERENCES jobs(id),
  decision TEXT NOT NULL CHECK(decision IN ('possible_duplicate','keep_separate','merge','undo_merge','repost_link')),
  evidence_json TEXT NOT NULL CHECK(json_valid(evidence_json)),
  before_json TEXT CHECK(before_json IS NULL OR json_valid(before_json)),
  created_at INTEGER NOT NULL,
  CHECK(left_job_id <> right_job_id)
) STRICT;

CREATE TABLE job_events (
  id TEXT PRIMARY KEY NOT NULL,
  job_id TEXT NOT NULL REFERENCES jobs(id),
  event_key TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL,
  details_json TEXT NOT NULL CHECK(json_valid(details_json)),
  created_at INTEGER NOT NULL,
  UNIQUE(id,job_id)
) STRICT;
CREATE INDEX job_events_cursor ON job_events(created_at,id);

CREATE TABLE notification_batches (
  id TEXT PRIMARY KEY NOT NULL,
  batch_key TEXT NOT NULL UNIQUE,
  channel TEXT NOT NULL CHECK(channel IN ('in_app','email')),
  destination_ref TEXT NOT NULL, -- Config reference, not OAuth token.
  state TEXT NOT NULL CHECK(state IN ('pending','sending','delivered','uncertain','failed','cancelled')),
  body_json TEXT NOT NULL CHECK(json_valid(body_json)),
  lease_owner TEXT,
  lease_until INTEGER,
  created_at INTEGER NOT NULL,
  CHECK((state = 'sending' AND lease_owner IS NOT NULL AND lease_until IS NOT NULL)
     OR (state <> 'sending' AND lease_owner IS NULL AND lease_until IS NULL))
) STRICT;

CREATE TABLE notification_items (
  id TEXT PRIMARY KEY NOT NULL,
  job_id TEXT NOT NULL REFERENCES jobs(id),
  event_id TEXT NOT NULL,
  recipient_key TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('initial','sponsorship_change','reopened','deadline')),
  dedupe_key TEXT NOT NULL UNIQUE,
  policy_version TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('pending','batched','delivered','cancelled','uncertain')),
  batch_id TEXT REFERENCES notification_batches(id),
  created_at INTEGER NOT NULL,
  FOREIGN KEY(event_id,job_id) REFERENCES job_events(id,job_id),
  CHECK(state NOT IN ('batched','delivered','uncertain') OR batch_id IS NOT NULL)
) STRICT;
CREATE UNIQUE INDEX one_initial_notification ON notification_items(job_id,recipient_key)
  WHERE kind = 'initial' AND state <> 'cancelled';

CREATE TABLE delivery_attempts (
  id TEXT PRIMARY KEY NOT NULL,
  batch_id TEXT NOT NULL REFERENCES notification_batches(id),
  attempt_number INTEGER NOT NULL CHECK(attempt_number > 0),
  state TEXT NOT NULL CHECK(state IN ('started','accepted','failed','uncertain')),
  provider_message_id TEXT,
  details_json TEXT NOT NULL CHECK(json_valid(details_json)),
  started_at INTEGER NOT NULL,
  finished_at INTEGER,
  UNIQUE(batch_id,attempt_number)
) STRICT;

CREATE TABLE api_request_receipts (
  principal_key TEXT NOT NULL,
  route_key TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  request_sha256 TEXT NOT NULL,
  response_status INTEGER NOT NULL CHECK(response_status BETWEEN 100 AND 599),
  response_json TEXT NOT NULL CHECK(json_valid(response_json)),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL CHECK(expires_at > created_at),
  PRIMARY KEY(principal_key,route_key,idempotency_key)
) STRICT;

COMMIT;

-- Service-enforced invariants are deliberately documented in the architecture:
-- immutable version/evidence rows; compatible role identity; acyclic merges;
-- evidence-backed positive sponsorship; latest unexpired assessment only;
-- fenced task commits; source completeness; merge-aware notification suppression.
-- JSON values are structurally checked here, semantically checked at application boundaries.

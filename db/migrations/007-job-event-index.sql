-- Per-job event lookups (latest triage/draft/link, submitted?, Today queue) ran as full scans of job_events.
CREATE INDEX job_events_job_kind ON job_events(job_id,kind,created_at);

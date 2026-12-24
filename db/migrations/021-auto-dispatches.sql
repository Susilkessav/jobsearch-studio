CREATE TABLE auto_dispatches (
  id TEXT PRIMARY KEY NOT NULL,
  job_id TEXT NOT NULL REFERENCES jobs(id),
  fill_attempt TEXT UNIQUE,
  url TEXT NOT NULL,
  packet_json TEXT CHECK(packet_json IS NULL OR json_valid(packet_json)),
  state TEXT NOT NULL CHECK(state IN ('pending','unknown','confirmed','reported','aborted')),
  reason TEXT,
  armed_at INTEGER NOT NULL
) STRICT;
CREATE UNIQUE INDEX auto_dispatch_unresolved ON auto_dispatches(job_id) WHERE state IN ('pending','unknown');
CREATE INDEX auto_dispatch_state ON auto_dispatches(state, armed_at);

-- A legacy runner that consumed a grant could already have reached the employer.
INSERT INTO auto_dispatches (id,job_id,url,state,reason,armed_at)
SELECT lower(hex(randomblob(16))),a.job_id,coalesce(json_extract(v.normalized_json,'$.url'),''),
  'unknown','A previous version started submission. Check the employer page or confirmation email.',max(g.used_at)
FROM auto_apply a JOIN auto_grants g ON g.job_id=a.job_id AND g.used_at IS NOT NULL
JOIN jobs j ON j.id=a.job_id AND j.merged_into_id IS NULL
JOIN job_versions v ON v.job_id=a.job_id AND v.version_number=(SELECT max(version_number) FROM job_versions WHERE job_id=a.job_id)
WHERE a.state<>'submitted'
  AND g.used_at >= coalesce((SELECT max(e.created_at) FROM job_events e WHERE e.job_id=a.job_id AND e.kind='reapply'),0)
  AND NOT EXISTS (SELECT 1 FROM job_events e WHERE e.job_id=a.job_id AND e.kind='submitted')
GROUP BY a.job_id;
INSERT INTO auto_dispatches (id,job_id,url,state,armed_at)
SELECT lower(hex(randomblob(16))),a.job_id,coalesce(json_extract(v.normalized_json,'$.url'),''),
  'confirmed',a.updated_at
FROM auto_apply a JOIN job_versions v ON v.job_id=a.job_id AND v.version_number=(SELECT max(version_number) FROM job_versions WHERE job_id=a.job_id)
WHERE a.state='submitted' AND a.reason='submitted automatically';
UPDATE app_settings SET value_json='"trial"' WHERE key='auto_mode' AND value_json='"on"';
DELETE FROM auto_grants WHERE used_at IS NULL;

-- A job's latest task of one kind: Applications looked up each job's latest resume task with no index on
-- (kind, entity_id), scanning ~29,000 tasks per job: 5.2 s per page load. With this index the same query takes under 1 ms.
CREATE INDEX IF NOT EXISTS tasks_kind_entity ON tasks(kind, entity_id, created_at);

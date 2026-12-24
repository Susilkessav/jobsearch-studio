-- Link imports all share the one "manual" source and run several at a time, so "one running run per source" refused
-- the second (91 failed imports). The rule guards board collects' cursors; manual runs have none.
DROP INDEX IF EXISTS one_active_run_per_source;
CREATE UNIQUE INDEX one_active_run_per_source ON source_runs(source_id) WHERE state = 'running' AND coverage_kind <> 'manual';

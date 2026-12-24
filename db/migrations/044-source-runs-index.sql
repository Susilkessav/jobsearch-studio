-- Sources listed each board's newest run by scanning every run (60,804 by) once per board: 2-3 s per open.
CREATE INDEX IF NOT EXISTS source_runs_newest ON source_runs(source_id, started_at DESC);

-- Only adds tables, so an older Studio still runs on this database. Neither table holds an answer, a code or a password.
-- One row per automatic run, written before its page opens. It ends once: ended_at, the main code, the reason, and
-- whether Submit was pressed. "no": never armed, or the page said it stopped before the press. "yes": the page said it
-- pressed. "maybe": anything else once armed. dispatch_id is its submission record: a confirmation is kept there, and
-- never turns a maybe into a yes. Before ended_at is set, code and reason are only what the last check said.
CREATE TABLE auto_runs (
  id TEXT PRIMARY KEY NOT NULL,
  job_id TEXT NOT NULL REFERENCES jobs(id),
  posting_key TEXT,
  browser TEXT NOT NULL CHECK(browser IN ('chrome','studio')),
  ext_version TEXT,
  started_at INTEGER NOT NULL,
  ended_at INTEGER,
  code TEXT,
  reason TEXT,
  submit TEXT CHECK(submit IN ('no','maybe','yes')),
  dispatch_id TEXT,
  settings_version INTEGER,   -- Auto-apply's settings when it was armed: any change since needs a new check
  press_allowed_at INTEGER,   -- saved before /press says yes: from then on, silence is never a "no"
  code_used_at INTEGER,       -- when the emailed-code step's one check was asked, saved before its answer
  held_at INTEGER,            -- its page said it may have pressed after another run was armed for this job: it goes
                              -- back to unknown once that one is settled (a job has one unresolved dispatch at a time)
  CHECK(ended_at IS NULL OR (code IS NOT NULL AND reason IS NOT NULL AND submit IS NOT NULL))
) STRICT;
CREATE INDEX auto_runs_job ON auto_runs(job_id, started_at);
CREATE INDEX auto_runs_open ON auto_runs(started_at) WHERE ended_at IS NULL;
CREATE UNIQUE INDEX auto_runs_dispatch ON auto_runs(dispatch_id) WHERE dispatch_id IS NOT NULL;
-- Who is working on a posting now: one automatic run (holder is its run id) or one Fill you pressed. A run that was
-- armed keeps its claim past "until", while its submission is pending or unknown.
CREATE TABLE posting_claims (
  key TEXT PRIMARY KEY NOT NULL,
  job_id TEXT NOT NULL REFERENCES jobs(id),
  holder TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('run','fill')),
  until INTEGER NOT NULL
) STRICT;

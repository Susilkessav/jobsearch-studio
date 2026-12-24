-- Every model call (phase 14): which task, where it ran, its size and cost. A hosted call keeps the exact text sent.
CREATE TABLE model_calls (
  id TEXT PRIMARY KEY NOT NULL,
  at INTEGER NOT NULL,
  task TEXT,
  provider TEXT NOT NULL CHECK(provider IN ('local','cloud')),
  model TEXT,
  chars_in INTEGER NOT NULL,
  tokens_in INTEGER,
  tokens_out INTEGER,
  cost_usd REAL NOT NULL DEFAULT 0,
  sent TEXT,
  note TEXT
) STRICT;
CREATE INDEX model_calls_at ON model_calls(at);

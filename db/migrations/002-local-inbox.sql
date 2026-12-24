-- Local release bookkeeping. Provider policy and immutable schema stay in 001.
CREATE TABLE app_settings (key TEXT PRIMARY KEY, value_json TEXT NOT NULL CHECK(json_valid(value_json))) STRICT;
CREATE TABLE verification_checks (id TEXT PRIMARY KEY, source_id TEXT NOT NULL REFERENCES sources(id), evidence_url TEXT NOT NULL, verified INTEGER NOT NULL CHECK(verified IN (0,1)), checked_at INTEGER NOT NULL, reason TEXT NOT NULL) STRICT;
CREATE INDEX verification_source ON verification_checks(source_id,checked_at DESC);

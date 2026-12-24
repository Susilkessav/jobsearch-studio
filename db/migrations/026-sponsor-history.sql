-- H-1B sponsorship history per employer, from the Labor Department's public LCA disclosure file (sponsors.ts).
-- One row per employer name and fiscal year: how many LCAs it filed, how many were certified, its most common job
-- titles with their median yearly wage, and where. Public data only; nothing about you.
CREATE TABLE sponsor_history (
  employer_key TEXT NOT NULL,
  fiscal_year INTEGER NOT NULL,
  employer_name TEXT NOT NULL,
  filings INTEGER NOT NULL,
  certified INTEGER NOT NULL,
  titles_json TEXT NOT NULL CHECK(json_valid(titles_json)),
  states_json TEXT NOT NULL CHECK(json_valid(states_json)),
  source TEXT NOT NULL,
  imported_at INTEGER NOT NULL,
  PRIMARY KEY (employer_key, fiscal_year)
) STRICT;

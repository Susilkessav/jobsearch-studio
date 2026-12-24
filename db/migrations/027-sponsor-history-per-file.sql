-- The LCA disclosure files are one per quarter (FY2026_Q4 holds July to September only), so counts are kept per file
-- and summed by fiscal year when read; loading a file again replaces only its own rows. The first load read
-- Excel dates as years, so its rows are dropped here; run npm run sponsors again.
DROP TABLE sponsor_history;
CREATE TABLE sponsor_history (
  employer_key TEXT NOT NULL,
  fiscal_year INTEGER NOT NULL,
  source TEXT NOT NULL,
  employer_name TEXT NOT NULL,
  filings INTEGER NOT NULL,
  certified INTEGER NOT NULL,
  titles_json TEXT NOT NULL CHECK(json_valid(titles_json)),
  states_json TEXT NOT NULL CHECK(json_valid(states_json)),
  imported_at INTEGER NOT NULL,
  PRIMARY KEY (employer_key, fiscal_year, source)
) STRICT;

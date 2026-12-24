-- A lead's facts from its source (docs/STARTUPS.md phase 6): YC's batch, industry, team size, website, and when
-- Studio last looked for its job board. JSON, so each source keeps what it has.
ALTER TABLE targets ADD COLUMN details_json TEXT CHECK(details_json IS NULL OR json_valid(details_json));

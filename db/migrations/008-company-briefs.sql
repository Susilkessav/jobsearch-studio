-- Company briefs: one per company (by normalized name), built from its own site, links you add and its postings.
-- brief_json holds only sourced facts (each with its quote and source) plus the posting-derived stack and questions.
CREATE TABLE company_briefs (
  company_key TEXT PRIMARY KEY NOT NULL,
  company TEXT NOT NULL,
  urls_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(urls_json)),
  brief_json TEXT CHECK(brief_json IS NULL OR json_valid(brief_json)),
  sources_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(sources_json)),
  notes TEXT NOT NULL DEFAULT '',
  built_at INTEGER,
  error TEXT,
  updated_at INTEGER NOT NULL
) STRICT;

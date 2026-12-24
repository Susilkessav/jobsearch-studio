-- Hiring posts from Bluesky's public search too (bluesky.ts). SQLite can't change a CHECK in place, so
-- the table is rebuilt with 'bluesky' allowed and every row copied as it is.
CREATE TABLE hiring_posts_new (
  id TEXT PRIMARY KEY NOT NULL,
  site TEXT NOT NULL CHECK(site IN ('linkedin','x','bluesky')),
  post_id TEXT NOT NULL,
  url TEXT NOT NULL,
  author TEXT,
  headline TEXT,
  profile_url TEXT,
  text TEXT NOT NULL,
  links_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(links_json)),
  posted TEXT,
  captured_at INTEGER NOT NULL,
  seen_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'new',
  details_json TEXT CHECK(details_json IS NULL OR json_valid(details_json)),
  UNIQUE(site, post_id)
) STRICT;
INSERT INTO hiring_posts_new SELECT id, site, post_id, url, author, headline, profile_url, text, links_json, posted, captured_at, seen_at, status, details_json FROM hiring_posts;
DROP TABLE hiring_posts;
ALTER TABLE hiring_posts_new RENAME TO hiring_posts;
CREATE INDEX hiring_posts_captured ON hiring_posts(captured_at);

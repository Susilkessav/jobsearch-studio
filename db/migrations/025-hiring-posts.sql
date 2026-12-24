-- People's hiring posts captured from a LinkedIn or X page you had open (phase 21). One row per post, kept once.
CREATE TABLE hiring_posts (
  id TEXT PRIMARY KEY NOT NULL,
  site TEXT NOT NULL CHECK(site IN ('linkedin','x')),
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
CREATE INDEX hiring_posts_captured ON hiring_posts(captured_at);

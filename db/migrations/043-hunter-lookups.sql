-- Every Hunter lookup, found or not (owner: "save it so we can save repeated lookups"): the same person at the
-- same domain is answered from here, at no credit, for 6 months when found and 2 months when nothing was found.
CREATE TABLE hunter_lookups (
  query_key TEXT PRIMARY KEY NOT NULL,
  domain TEXT NOT NULL,
  who TEXT NOT NULL,
  email TEXT,
  score INTEGER,
  verification TEXT,
  at INTEGER NOT NULL
) STRICT;

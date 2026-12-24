-- One full-text index over jobs, messages, hiring posts and people (search.ts), for the top-bar search and the command
-- palette. It holds copies only: search.ts rebuilds it from the tables whenever they change, so it can always be dropped.
CREATE VIRTUAL TABLE search_index USING fts5(kind UNINDEXED, ref UNINDEXED, title, body, meta UNINDEXED, weight UNINDEXED, tokenize = 'porter unicode61');

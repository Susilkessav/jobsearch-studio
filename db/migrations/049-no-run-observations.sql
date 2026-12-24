-- Which run saw which board response: 1.9 million rows and a third of the database, written on every check and
-- read by nothing. No longer written (store.ts); the table stays, empty, so an older Studio still runs on this database.
DELETE FROM run_observations;

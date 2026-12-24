-- A run queued from a review can use only that review, even with standing approval enabled.
ALTER TABLE auto_grants ADD COLUMN review_id TEXT;

-- Startups section (docs/STARTUPS.md): the day a lead was put on the daily list, and why you skipped one.
-- Its stage is worked out from what Studio already records (applications, messages, replies), so it is not stored.
ALTER TABLE targets ADD COLUMN picked_on TEXT;
ALTER TABLE targets ADD COLUMN skipped_at INTEGER;
ALTER TABLE targets ADD COLUMN skip_reason TEXT;

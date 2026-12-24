-- Sending by rule (docs/STARTUPS.md §14): which queued emails were approved by your rule rather than one by
-- one, and the 1 in 10 shown to you afterwards for a "Right?".
ALTER TABLE sends ADD COLUMN by_rule INTEGER NOT NULL DEFAULT 0;
ALTER TABLE sends ADD COLUMN sample INTEGER NOT NULL DEFAULT 0;
ALTER TABLE sends ADD COLUMN sample_answer TEXT;

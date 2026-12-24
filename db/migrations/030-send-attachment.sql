-- An approved email about a job can carry that job's approved resume. The approval names the exact PDF
-- by its hash, like the body's: a newer resume approved later cancels the send instead of swapping the file.
ALTER TABLE sends ADD COLUMN attach_sha TEXT;

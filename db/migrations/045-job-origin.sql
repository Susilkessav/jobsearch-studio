-- Where a job first came from (phase 2 of the dashboard plan): 2,434 jobs read only "manual" though their
-- import said Apify, Simplify, a LinkedIn post or the extension. Filled once, by the first import or board that finds it.
ALTER TABLE jobs ADD COLUMN origin TEXT;

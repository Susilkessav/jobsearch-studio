-- Step 10: the ATS accounts the extension created or signed in to, one per site (a Workday tenant is its own site).
-- Never the password: that lives only in macOS Keychain (service jobsearch-studio-app.ats).
CREATE TABLE ats_accounts (
  host TEXT PRIMARY KEY NOT NULL,
  email TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('created','verified','signed_in','failed')),
  note TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;

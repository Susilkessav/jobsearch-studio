-- F13 people: how you're connected to someone, from the LinkedIn search you opened or their headline.
-- mutual: 'school:<name>' (you studied there too) | 'company:<name>' (you worked there too) | NULL.
ALTER TABLE contacts ADD COLUMN mutual TEXT;

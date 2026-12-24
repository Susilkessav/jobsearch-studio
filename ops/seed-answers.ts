// One-time: propose contact answers from your profile.json. They go in UNCONFIRMED (source 'facts'), so nothing is
// autofilled until you confirm each one in the Answers view. Existing answers are never touched.
import {database, id} from '../apps/server/src/db.ts';
import {readJson} from '../apps/server/src/person.ts';
import {normalizeQuestion} from '../apps/server/src/tracking.ts';

const p = readJson('profile.json');
const proposals: Record<string, string | undefined> = {
  'First Name': p.name?.first,
  'Last Name': p.name?.last,
  'Email': p.contact?.email,
  'Phone': p.contact?.phone,
  'LinkedIn Profile': p.links?.linkedin,
  'Website': p.links?.website,
  'GitHub': p.links?.github,
  'Location (City)': p.location?.display,
};
const db = database(process.env.DISCOVERY_DB);
const insert = db.prepare("INSERT OR IGNORE INTO profile_answers (id,question_key,question_text,answer_text,source,confirmed,updated_at) VALUES (?,?,?,?,'facts',0,?)");
let added = 0;
for (const [q, a] of Object.entries(proposals)) if (a) added += insert.run(id(), normalizeQuestion(q), q, a, Date.now()).changes;
db.close();
console.log(`Proposed ${added} unconfirmed answer(s) from your profile. Confirm or edit them in the Answers view.`);

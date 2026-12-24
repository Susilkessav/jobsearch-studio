// One-time: propose contact answers from the Resume 2 template header. They go in UNCONFIRMED (source 'facts'),
// so nothing is autofilled until you confirm each one in the Answers view. Existing answers are never touched.
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {database, id} from '../apps/server/src/db.ts';
import {KB} from '../apps/server/src/studio.ts';
import {normalizeQuestion} from '../apps/server/src/tracking.ts';

const tex = readFileSync(join(KB, 'template.tex'), 'utf8');
const name = /\\Large\\textbf\{([^}]+)\}/.exec(tex)?.[1]?.trim() || '';
const title = (s: string) => s.toLowerCase().replace(/\b\w/g, c => c.toUpperCase());
const [first, ...rest] = name.split(/\s+/);
const href = (re: RegExp) => [...tex.matchAll(/\\href\{([^}]+)\}/g)].map(m => m[1]).find(u => re.test(u));
const proposals: Record<string, string | undefined> = {
  'First Name': first && title(first),
  'Last Name': rest.length ? title(rest.join(' ')) : undefined,
  'Email': href(/^mailto:/)?.slice(7),
  'Phone': /\+?1?\s*\(\d{3}\)\s*\d{3}-\d{4}/.exec(tex)?.[0],
  'LinkedIn Profile': href(/linkedin\.com/),
  'Website': href(/github\.io|\.dev|\.me/),
  'GitHub': href(/github\.com/),
  'Location (City)': /\\footnotesize\\spaceskip=0pt\s*([^\\|]+?)\s*\\,\|/.exec(tex)?.[1],
};
const db = database(process.env.DISCOVERY_DB);
const insert = db.prepare("INSERT OR IGNORE INTO profile_answers (id,question_key,question_text,answer_text,source,confirmed,updated_at) VALUES (?,?,?,?,'facts',0,?)");
let added = 0;
for (const [q, a] of Object.entries(proposals)) if (a) added += insert.run(id(), normalizeQuestion(q), q, a, Date.now()).changes;
db.close();
console.log(`Proposed ${added} unconfirmed answer(s) from the Resume 2 header. Confirm or edit them in the Answers view.`);

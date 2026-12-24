// How sure is Studio: for each kind of guess, how often it was right by your own decisions, with how many you decided
// beside it (docs/BACKLOG.md). It only reads. A rate over fewer than FEW says "too few to say".
import {norm} from './answers.ts';
import {mailAccuracy} from './mail.ts';
import type {Store} from './store.ts';

export const FEW = 10;
// More jobs dismissed in one minute than anyone can look at was a clear-out, not a decision about each (929 in one
// minute). Counted, they made SKIP look right 417 times of 427; without them it is 23 of 33.
const BULK = 20;
export type Sure = {key: string; name: string; right: number; checked: number; waiting?: number; says: string};

export function howSure(store: Store): Sure[] {
  const db = store.db, mail = mailAccuracy(store);
  const waiting = new Map((db.prepare("SELECT suggest k, count(*) n FROM mail_receipts WHERE state='suggest' GROUP BY 1").all() as {k: string; n: number}[]).map(r => [r.k, r.n]));
  const email = (key: string, name: string, kinds: string[]): Sure => {
    const right = kinds.reduce((n, k) => n + (mail[k]?.right || 0), 0), wrong = kinds.reduce((n, k) => n + (mail[k]?.wrong || 0), 0);
    return {key, name, right, checked: right + wrong, waiting: kinds.reduce((n, k) => n + (waiting.get(k) || 0), 0), says: 'You said Yes, of those you answered'};
  };
  // Each job once, by the rating it had when you sent it or skipped it. Not one your rule picked and sent (lane C).
  const decided = db.prepare(`WITH d AS (
      SELECT job_id, min(created_at) at, 1 sent FROM job_events WHERE kind='submitted' GROUP BY job_id
      UNION ALL SELECT job_id, updated_at, 0 FROM job_user_state WHERE state='dismissed'
        AND job_id NOT IN (SELECT job_id FROM job_events WHERE kind='submitted')
        AND updated_at/60000 NOT IN (SELECT updated_at/60000 FROM job_user_state WHERE state='dismissed' GROUP BY 1 HAVING count(*)>${BULK}))
    SELECT sent, (SELECT json_extract(t.details_json,'$.verdict') FROM job_events t WHERE t.job_id=d.job_id AND t.kind='triage' AND t.created_at<=d.at
      ORDER BY t.created_at DESC, t.rowid DESC LIMIT 1) verdict
    FROM d WHERE job_id NOT IN (SELECT job_id FROM job_events WHERE kind='lane_c')`).all() as {sent: number; verdict: string | null}[];
  const skip = decided.filter(d => d.verdict === 'SKIP'), apply = decided.filter(d => d.verdict?.startsWith('APPLY'));
  // The newest draft of each answer, against the answer saved for that question on that job.
  const drafts = new Map<string, string>(), saved = db.prepare('SELECT job_id, field_id, value FROM job_answers').all() as {job_id: string; field_id: string; value: string}[];
  for (const e of db.prepare("SELECT job_id, details_json d FROM job_events WHERE kind='answer_drafts' ORDER BY created_at, rowid").all() as {job_id: string; d: string}[])
    for (const x of JSON.parse(e.d).drafts || []) drafts.set(`${e.job_id} ${x.id}`, String(x.value));
  const compared = saved.filter(a => drafts.has(`${a.job_id} ${a.field_id}`));
  const one = (sql: string) => db.prepare(sql).get() as {right: number; checked: number};
  return [
    email('rejection', 'Reading rejection emails', ['rejection']),
    email('reply', 'Reading reply emails', ['reply']),
    email('interview', 'Reading interview, assessment and offer emails', ['interview', 'assessment', 'offer']),
    {key: 'skip', name: 'Fit check says SKIP', right: skip.filter(d => !d.sent).length, checked: skip.length, says: "You skipped it too, of those you decided one by one"},
    {key: 'apply', name: 'Fit check says APPLY', right: apply.filter(d => d.sent).length, checked: apply.length, says: 'You sent it, of those you decided one by one. Skipping one is your choice, not always a wrong rating'},
    {key: 'forms', name: 'Filling a form', ...one("SELECT count(*) checked, count(CASE WHEN wrong_json='[]' THEN 1 END) \"right\" FROM field_reviews"), says: 'Nothing was wrong, of the filled forms you checked on the job page'},
    {key: 'samples', name: 'Sending by itself', ...one("SELECT count(*) checked, count(CASE WHEN json_extract(details_json,'$.ok')=1 THEN 1 END) \"right\" FROM job_events WHERE kind='sample_checked'"), says: 'You said Right, of the 1 in 10 shown on Today'},
    {key: 'drafts', name: 'Drafting written answers', right: compared.filter(a => norm(a.value) === norm(drafts.get(`${a.job_id} ${a.field_id}`)!)).length, checked: compared.length,
      says: `Saved word for word, of the drafts with a saved answer (${drafts.size} drafted in all)`},
  ];
}

// Trust also counts a form Studio filled that you submitted as filled: the submission recorded
// by an email or the confirmation page, its last Fill a day or less before with nothing required open, no answer saved
// or learned for the job in between, the approved resume sent, and not an automatic dispatch or LinkedIn. 52 of 68
// submissions were recorded this way and none counted, so no site could ever earn trust.
import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {siteEvidence} from '../../apps/server/src/auto.ts';

test('an email-confirmed submission of an unchanged Fill counts toward trust', async () => {
  const db = database(':memory:'), store = new Store(db);
  try {
    const job = async (n: number) => { const url = `https://jobs.ashbyhq.com/acme/0000000${n}-0000-4000-8000-000000000000`;
      store.enqueue('import', 'manual', `j${n}`, {title: 'Data Engineer', company: `Acme ${n}`, location: 'US', text: 'Data Engineer\nPython', url});
      await new Worker(store).run(store.claim('t')!); return {id: store.jobs().find(j => j.company === `Acme ${n}`)!.id, url: `${url}/application`}; };
    const at = (id: string, kind: string, d: object, t: number) => db.prepare("INSERT INTO job_events (id,job_id,event_key,kind,details_json,created_at) VALUES (?,?,?,?,?,?)").run(`${id}${kind}${t}`, id, `${kind}:${t}`, kind, JSON.stringify(d), t);
    const fill = (j: {id: string; url: string}, t: number, open = 0) => at(j.id, 'autofill', {url: j.url, summary: {filled: 9, requiredOpen: open}}, t);
    const sent = (j: {id: string}, t: number, d: object = {}) => at(j.id, 'submitted', {evidence: 'email', pdfSha256: 'a'.repeat(64), ...d}, t);
    const H = 3600000;
    const jobs = []; for (let n = 1; n <= 7; n++) jobs.push(await job(n));
    const [a, b, c, d, e, f, g] = jobs;
    fill(a, 1000); sent(a, 1000 + H);
    fill(b, 2000); sent(b, 2000 + H, {evidence: 'confirmation_page'});
    fill(c, 3000); sent(c, 3000 + H);
    fill(d, 4000); at(d.id, 'answers_saved', {n: 1}, 4000 + 1); sent(d, 4000 + H); // you changed an answer after the Fill
    fill(e, 5000, 2); sent(e, 5000 + H);                                        // the Fill left questions open
    fill(f, 6000); sent(f, 6000 + H, {dispatchId: 'x'});                         // an automatic dispatch
    fill(g, 7000); sent(g, 7000 + 3 * 86400000);                                // submitted days after the Fill
    const ashby = siteEvidence(store).find(x => x.site === 'Ashby');
    assert.deepEqual(ashby?.clean.map(x => x.company).sort(), ['Acme 1', 'Acme 2', 'Acme 3']);
  } finally { db.close(); }
});

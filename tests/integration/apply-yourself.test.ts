// A job whose only link is a LinkedIn ad (no employer form found) leaves the Auto-apply queue for Pipeline's Apply
// yourself list (72 of them waited in Ready to fill or failed into Needs you). A link found for it by name,
// title and place doesn't bring it back; its own posting does.
import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {autoTick, enroll} from '../../apps/server/src/auto.ts';
import {pipelineTab} from '../../apps/server/src/pipeline.ts';

test('a LinkedIn-only job waits in Apply yourself, and returns to Auto-apply only for its own posting, never a link found for it', async () => {
  const store = new Store(database(':memory:')), db = store.db, t = Date.now();
  const add = async (title: string, url: string) => {
    store.enqueue('import', 'manual', url, {title, company: 'Dex', location: 'United States', text: 'Python.', url});
    await new Worker(store).run(store.claim('t')!); return store.jobs().find(j => j.title === title)!.id;
  };
  const ad = await add('Forward Deployed Engineer', 'https://www.linkedin.com/jobs/view/forward-deployed-engineer-at-dex-4447000333');
  const left = await add('Data Engineer', 'https://www.linkedin.com/jobs/view/data-engineer-at-dex-4447000444');
  enroll(store, ad, 'APPLY-WITH-REFERRAL', t); enroll(store, left, 'APPLY', t);
  db.prepare("UPDATE auto_apply SET state='waiting_outreach' WHERE job_id=?").run(ad);
  db.prepare("UPDATE auto_apply SET state='left_for_you', reason='Apply yourself: this is a LinkedIn job page' WHERE job_id=?").run(left);
  autoTick(store, t);
  const q = (id: string) => db.prepare('SELECT state, reason FROM auto_apply WHERE job_id=?').get(id) as any;
  for (const id of [ad, left]) { assert.equal(q(id).state, 'left_for_you'); assert.match(q(id).reason, /^Apply yourself: this is a LinkedIn/); assert.equal(pipelineTab(store, id), 'yourself'); }
  // A link saved for it (by name, title and place) proves nothing: it stays yours.
  const posting = 'https://jobs.ashbyhq.com/dex/11111111-2222-3333-4444-555555555555';
  store.event(ad, 'employer_link', {url: posting});
  autoTick(store, t + 1);
  assert.equal(q(ad).state, 'left_for_you'); assert.match(q(ad).reason, /^Apply yourself/);
  // The posting as the job's own link: back to the queue's normal path (resume, outreach, then a run).
  db.prepare("UPDATE job_versions SET normalized_json=json_set(normalized_json,'$.url',?) WHERE job_id=?").run(posting, ad);
  autoTick(store, t + 2);
  assert.equal(q(ad).state, 'waiting_resume');
  assert.equal(q(left).state, 'left_for_you');
});

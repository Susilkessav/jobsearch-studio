// LinkedIn templates are written ahead of time, so the ✦ button has them the moment a profile is open: one job per
// turn, apply-with-referral jobs before plain apply, and never a skipped job or one whose posting forbids AI tools.
import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {outreach} from '../../apps/server/src/outreach.ts';
import {enroll} from '../../apps/server/src/auto.ts';

test('Templates ahead: every job worth applying to gets them, referral jobs first, skipped and AI-ban jobs never', async () => {
  const db = database(':memory:'), store = new Store(db), worker = new Worker(store);
  const verdicts: Record<string, object | null> = {Alpha: {verdict: 'APPLY'}, Bravo: {verdict: 'APPLY-WITH-REFERRAL'}, Charlie: {verdict: 'SKIP'},
    Delta: {verdict: 'APPLY', aiBan: 'do not use AI tools'}, Echo: null, Foxtrot: {verdict: 'APPLY'}, Golf: {verdict: 'APPLY'}, Hotel: {verdict: 'APPLY'}};
  for (const company of Object.keys(verdicts)) {
    store.enqueue('import', 'manual', company, {title: company === 'Hotel' ? 'Software Engineer Intern' : 'Software Engineer', company, location: 'US', text: `Python and SQL pipelines at ${company}.`});
    await worker.run(store.claim('t')!);
  }
  const idOf = (company: string) => store.jobs().find(j => j.company === company)!.id;
  // Triage puts a job worth applying to in the Auto-apply queue; templates are written for queued jobs.
  for (const [company, v] of Object.entries(verdicts)) if (v) { store.event(idOf(company), 'triage', v); if (company !== 'Golf') enroll(store, idOf(company), (v as any).verdict); }
  // Not drafts for everything: a submitted job (Foxtrot) and a fit job nobody is working on (Golf) get none.
  store.event(idOf('Foxtrot'), 'submitted', {evidence: 'user_report'});
  db.prepare("UPDATE job_user_state SET state='saved' WHERE job_id=?").run(idOf('Hotel'));
  let asked = 0;
  const app = Fastify(), {prewrite} = outreach(app, store, {ask: async () => { asked++; return {templates: []}; }});
  try {
    assert.equal(await prewrite(), idOf('Bravo'), 'the job that waits on outreach goes first');
    assert.equal(await prewrite(), idOf('Alpha'));
    assert.equal(await prewrite(), null, 'skipped, AI-ban, untriaged, submitted and unworked jobs are left alone');
    assert.ok(asked >= 2, 'the model was asked for the two jobs');
    const has = (company: string) => !!db.prepare("SELECT 1 FROM job_events WHERE job_id=? AND kind='outreach_templates'").get(idOf(company));
    assert.deepEqual(['Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo', 'Foxtrot', 'Golf'].map(has), [true, true, false, false, false, false, false]);
  } finally { await app.close(); db.close(); }
});

test('Templates ahead stays within the next three jobs instead of draining the queue', async () => {
  const db = database(':memory:'), store = new Store(db), app = Fastify();
  try {
    for (const company of ['One', 'Two', 'Three', 'Four', 'Five']) {
      store.enqueue('import', 'manual', company, {title: 'Software Engineer', company, location: 'US', text: 'Python and SQL.'});
      await new Worker(store).run(store.claim('t')!);
      const j = store.jobs().find(x => x.company === company)!;
      store.event(j.id, 'triage', {verdict: 'APPLY'}); enroll(store, j.id, 'APPLY');
    }
    const {prewrite} = outreach(app, store, {ask: async () => ({templates: []})});
    for (let i = 0; i < 3; i++) assert.ok(await prewrite());
    assert.equal(await prewrite(), null, 'existing templates still occupy the shortlist');
    assert.equal((db.prepare("SELECT count(*) n FROM job_events WHERE kind='outreach_templates'").get() as any).n, 3);
  } finally { await app.close(); db.close(); }
});

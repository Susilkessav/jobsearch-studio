import {approveFixtureResume} from './approved-artifact.ts';
// One application per posting (one posting was applied to 3 times). Another listing of a
// posting already sent leaves the Auto-apply queue, the same role elsewhere waits for you, a dismissed job leaves the
// queue, a confirmation email naming a role records it, a later second one is flagged, and a started job is in
// Pipeline only.
import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {autoTick, enroll} from '../../apps/server/src/auto.ts';
import {alreadyApplied} from '../../apps/server/src/stage.ts';
import {startedJobs} from '../../apps/server/src/pipeline.ts';
import {applicationStates} from '../../apps/server/src/application-state.ts';
import {byRole} from '../../apps/server/src/mail.ts';

test('an application that went out is never queued or confirmed again unnoticed', async () => {
  const store = new Store(database(':memory:')), db = store.db, t = Date.now();
  const add = async (title: string, company: string, url: string) => {
    store.enqueue('import', 'manual', url, {title, company, location: 'United States', text: 'Build things with Python.', url});
    await new Worker(store).run(store.claim('t')!);
    return store.jobs().find(j => j.url === url)!.id;
  };
  const form = 'https://jobs.ashbyhq.com/tenex/98bbb579-2007-48e4-b1cb-c6e39727505d';
  const sent = await add('Forward Deployed AI Engineer', 'TENEX.AI', 'https://www.linkedin.com/jobs/view/forward-deployed-ai-engineer-at-tenex-ai-4419685024');
  const ad2 = await add('Forward Deployed AI Engineer (Kansas)', 'TENEX.AI', 'https://www.linkedin.com/jobs/view/forward-deployed-ai-engineer-at-tenex-ai-4419682055');
  const city = await add('Forward Deployed AI Engineer', 'TENEX.AI', 'https://www.linkedin.com/jobs/view/forward-deployed-ai-engineer-at-tenex-ai-4419000002');
  const gone = await add('Data Engineer', 'Samsara', 'https://job-boards.greenhouse.io/samsara/jobs/1');
  const own = await add('Software Engineer I, Backend (Streaming Infra)', 'Affirm', 'https://job-boards.greenhouse.io/affirm/jobs/7');
  for (const id of [sent, ad2]) store.event(id, 'employer_link', {url: form}); // both ads resolve to one Ashby form
  store.event(sent, 'submitted', {evidence: 'user_report'});
  for (const id of [ad2, city, gone, own]) { enroll(store, id, 'APPLY', t); db.prepare("UPDATE auto_apply SET state='scheduled', due_at=? WHERE job_id=?").run(t, id); }
  approveFixtureResume(store, own);
  const j = store.job(gone)!; store.userState(gone, 'dismissed', j.userRevision);

  assert.equal(alreadyApplied(store, sent)?.how, 'this job');
  assert.equal(alreadyApplied(store, ad2)?.how, 'same posting');
  assert.equal(alreadyApplied(store, city)?.how, 'same role');
  assert.equal(alreadyApplied(store, own), null);
  autoTick(store, t);
  const q = (id: string) => db.prepare('SELECT state, reason FROM auto_apply WHERE job_id=?').get(id) as any;
  assert.equal(q(ad2).state, 'removed'); assert.match(q(ad2).reason, /this same posting/);
  assert.equal(q(city).state, 'left_for_you'); assert.match(q(city).reason, /the same role/);
  assert.equal(q(gone).state, 'removed'); assert.match(q(gone).reason, /dismissed/);
  assert.equal(q(own).state, 'scheduled', 'nothing applied there: it goes as planned');

  // A confirmation naming the role you applied to on one employer's site yourself (no Fill in Studio) records it; the same
  // email again two hours later is a second application.
  const jobs = store.jobs().map(x => ({jobId: x.id, company: x.company, title: x.title, url: x.url, startedAt: 0}));
  const mail = (id: string, date: number) => ({id, from: 'no-reply@us.greenhouse-mail.io', date, subject: 'We’ve received your application for Software Engineer I, Backend (Streaming Infra) at Affirm',
    excerpt: 'Thank you for applying to Affirm. We have received your application for Software Engineer I, Backend (Streaming Infra).'});
  assert.equal(byRole(store, mail('m1', t), jobs, 'on')?.state, 'recorded');
  assert.equal(alreadyApplied(store, own)?.how, 'this job');
  assert.equal(byRole(store, mail('m2', t + 60000), jobs, 'on'), null, 'a minute later: the same submission');
  const twice = byRole(store, mail('m3', t + 2 * 3600000), jobs, 'on');
  assert.equal(twice?.state, 'duplicate'); assert.match(twice!.reason, /may have gone out twice/);
  assert.equal((db.prepare("SELECT count(*) n FROM job_events WHERE kind='applied_twice'").get() as any).n, 1);
  autoTick(store, t + 1);
  assert.equal(q(own).state, 'submitted');

  // Started jobs live in Pipeline, not Jobs → To apply.
  const started = startedJobs(store);
  assert.ok(started.has(city) && started.has(own), "queued or submitted");
  assert.ok(!started.has(gone), "dismissed and out of the queue");

  // The same role's other posting asks for no work: it waits in its own stage, out of Needs you, until you
  // apply again (or mark it a different opening).
  const state = (id: string) => applicationStates(store, [store.job(id)!]).get(id)!;
  assert.equal(state(city).tab, 'twin'); assert.match(state(city).next.say, /already sent this role as "Forward Deployed AI Engineer"/);
  assert.equal(state(own).tab, 'submitted');
  store.event(city, 'reapply', {});
  assert.notEqual(state(city).tab, 'twin', 'applying again makes it an application of its own');
});

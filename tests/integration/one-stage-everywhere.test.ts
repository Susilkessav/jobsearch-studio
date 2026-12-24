// One stage everywhere, at once. An Apply (Deck or Inbox) used to count as started only when the resume was
// drafted, minutes later behind the model queue: the job was in the Deck's In progress but still in Jobs → To apply and
// missing from Pipeline. And a job with a resume to approve sat in Apply yourself / Needs you while Review resumes
// counted it (21 vs 31). Now Apply starts the job everywhere, and a resume to approve is the job's stage first.
import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {createApp} from '../../apps/server/src/api.ts';
import {tabOf} from '../../apps/server/src/pipeline.ts';

const GOOD = `Data Engineer (New Grad)\nRequirements\nExperience with Python, SQL and Airflow data pipelines.\nBachelor's or Master's degree in Computer Science.\n0-2 years of experience.`;

test('Apply starts the job on every screen at once', async () => {
  process.env.OLLAMA_URL = 'http://127.0.0.1:9'; // no model: the resume never gets drafted here
  const db = database(':memory:'), store = new Store(db);
  store.enqueue('import', 'manual', 'acme', {title: 'Data Engineer (New Grad)', company: 'Acme', location: 'Boston, MA, US', text: GOOD});
  await new Worker(store).run(store.claim('t')!);
  const id = store.jobs()[0].id, app = await createApp(store);
  try {
    const toApply = async () => (await app.inject({url: '/api/v1/jobs?view=relevant&limit=100'})).json().jobs.map((j: any) => j.id);
    const pipeline = async () => (await app.inject({url: '/api/v1/applications'})).json().applications.find((a: any) => a.id === id)?.tab;
    assert.ok((await toApply()).includes(id), 'before: to apply');
    const [single, batch] = await Promise.all([
      app.inject({method: 'POST', url: `/api/v1/deck/${id}`, payload: {action: 'apply'}}),
      app.inject({method: 'POST', url: '/api/v1/prepare', payload: {jobIds: [id]}}),
    ]);
    assert.equal(single.statusCode, 200, single.body);
    assert.equal(batch.statusCode, 200, batch.body);
    assert.equal(db.prepare("SELECT count(*) FROM job_events WHERE job_id=? AND kind='prepare_queued'").pluck().get(id), 1);
    assert.equal(db.prepare("SELECT count(*) FROM job_events WHERE job_id=? AND kind='deck_pick'").pluck().get(id), 1);
    assert.ok(!(await toApply()).includes(id), 'after Apply: out of To apply, with no resume drafted yet');
    assert.equal(await pipeline(), 'preparing', 'and in Pipeline: Being prepared');
    assert.equal((await app.inject({url: '/api/v1/deck/progress'})).json().jobs[0].lane, 'preparing', 'the same stage in the Deck');
    const workflow = async () => (await app.inject(`/api/v1/jobs/${id}/tracking`)).json().workflow;
    const work = await workflow();
    const list = (await app.inject('/api/v1/applications')).json().applications.find((a: any) => a.id === id);
    const today = (await app.inject('/api/v1/today')).json().needsResume.find((a: any) => a.job_id === id);
    const deck = (await app.inject('/api/v1/deck/progress')).json().jobs[0];
    const job = (await app.inject('/api/v1/jobs?limit=100')).json().jobs.find((j: any) => j.id === id);
    assert.deepEqual(list.next, work.next);
    assert.deepEqual(today.next, work.next);
    assert.deepEqual(job.workflow.next, work.next);
    assert.equal(deck.step, work.next.say);
    assert.equal(deck.href, `#application/${id}/${work.next.section}`);
    assert.equal(work.next.section, 'resume');
  } finally { await app.close(); db.close(); delete process.env.OLLAMA_URL; }
});

test('a resume to approve is the stage before Apply yourself or Needs you', () => {
  const base = {stage: 'preparing', dispatch: null, toApprove: true, auto: null as string | null};
  assert.equal(tabOf({...base, auto: 'left_for_you', reason: "Apply yourself: this is a LinkedIn job page, and Studio never fills LinkedIn."}), 'resume');
  assert.equal(tabOf({...base, auto: 'left_for_you', reason: '2 questions need your answer'}), 'resume');
  assert.equal(tabOf({...base, toApprove: false, auto: 'left_for_you', reason: '2 questions need your answer'}), 'needs', 'approved: what Auto-apply is stuck on');
  assert.equal(tabOf({...base, stage: 'submitted'}), 'submitted', 'a submitted job stays submitted');
});

test('Deck Undo respects the previous choice and refuses a newer job revision', async () => {
  const db = database(':memory:'), store = new Store(db);
  store.enqueue('import', 'manual', 'undo-acme', {title: 'Data Engineer', company: 'Undo Example', location: 'Boston, MA', text: GOOD});
  await new Worker(store).run(store.claim('t')!);
  const {id, userRevision} = store.jobs()[0], app = await createApp(store);
  const act = (payload: object) => app.inject({method: 'POST', url: `/api/v1/deck/${id}`, payload});
  try {
    assert.ok(store.userState(id, 'saved', userRevision));
    const skip = (await act({action: 'skip'})).json();
    const undo = {action: 'undo', undo: {decision: 'skip', previous: skip.previous, revision: skip.revision}};
    assert.equal((await act(undo)).statusCode, 200);
    assert.equal(store.job(id)!.userState, 'saved');
    const second = (await act({action: 'skip'})).json();
    assert.ok(store.userState(id, 'dismissed', second.revision));
    assert.equal((await act({action: 'undo', undo: {decision: 'skip', previous: second.previous, revision: second.revision}})).statusCode, 409);
    assert.equal((await act({action: 'undo', undo: {decision: 'later'}})).statusCode, 200);
    assert.equal(store.job(id)!.userState, 'dismissed');
  } finally { await app.close(); db.close(); }
});

// Pipeline asked for work on 59 applications whose posting was gone, while Today had dropped them.
test('a posting taken down closes the application on every screen, and it comes back when the posting does', async () => {
  const db = database(':memory:'), store = new Store(db);
  store.enqueue('import', 'manual', 'gone', {title: 'Data Engineer (New Grad)', company: 'Goneco', location: 'Boston, MA, US', text: GOOD});
  await new Worker(store).run(store.claim('t')!);
  const id = store.jobs()[0].id;
  store.event(id, 'triage', {verdict: 'APPLY'}); store.event(id, 'prepare_queued', {}); store.event(id, 'deck_pick', {}); store.event(id, 'prepare_batch', {batch: 'deck-x'});
  const app = await createApp(store), get = async (u: string) => (await app.inject(`/api/v1${u}`)).json();
  const listed = (availability: string) => db.prepare("UPDATE assessments SET details_json=json_set(details_json,'$.availability',?) WHERE job_id=?").run(availability, id);
  const where = async () => { const row = (await get('/applications')).applications.find((a: any) => a.id === id), today = await get('/today'), deck = (await get('/deck/progress')).jobs[0];
    return {pipeline: row.tab, label: row.stageLabel, today: today.needsResume.some((r: any) => r.job_id === id), deck: deck.lane, closed: (await get('/counts')).stages.closed || 0}; };
  try {
    const before = await where();
    assert.deepEqual(before, {pipeline: 'preparing', label: 'Being prepared', today: true, deck: 'preparing', closed: 0});
    listed('not_listed');
    assert.deepEqual(await where(), {pipeline: 'closed', label: 'Posting taken down', today: false, deck: 'declined', closed: 1});
    assert.match((await get(`/jobs/${id}/tracking`)).workflow.next.say, /taken down.*comes back/);
    listed('open');
    assert.deepEqual(await where(), before, 'listed again: back where it was, nothing lost');
  } finally { await app.close(); db.close(); }
  // What you sent, an interview, an unconfirmed Submit and a run under way keep their stage.
  const base = {stage: 'ready', dispatch: null, toApprove: false, auto: null as string | null, gone: true};
  assert.equal(tabOf(base), 'closed');
  assert.equal(tabOf({...base, stage: 'submitted'}), 'submitted');
  assert.equal(tabOf({...base, stage: 'interviewing'}), 'interviewing');
  assert.equal(tabOf({...base, dispatch: {}}), 'needs');
  assert.equal(tabOf({...base, auto: 'running'}), 'ready');
});

test('People asks to follow up only while the reminder is open', async () => {
  const db = database(':memory:'), store = new Store(db), app = await createApp(store), DAY = 86400000, now = Date.now();
  db.prepare("INSERT INTO contacts (id,name,company_key,relationship,source,created_at) VALUES ('p','Pat','acme','recruiter','you',1)").run();
  db.prepare("INSERT INTO messages (id,contact_id,channel,direction,state,body,created_at,sent_at) VALUES ('m','p','email','out','sent','Hi',?,?)").run(now - 20 * DAY, now - 20 * DAY);
  db.prepare("INSERT INTO followups (id,contact_id,message_id,kind,note,due_at,created_at) VALUES ('f','p','m','message','Follow up once',?,?)").run(now - 10 * DAY, now - 20 * DAY);
  const next = async () => (await app.inject('/api/v1/people')).json().people[0].next;
  try {
    assert.equal(await next(), 'No reply in 5 business days: follow up once');
    db.prepare('UPDATE followups SET due_at=?').run(now + 3 * DAY);
    assert.match(await next(), /^Wait for a reply/, 'snoozed: the reminder\'s own date');
    db.prepare("UPDATE followups SET state='cancelled', closed_reason='posting_closed', closed_at=1").run();
    assert.equal(await next(), 'No follow-up needed: the posting was taken down');
  } finally { await app.close(); db.close(); }
});

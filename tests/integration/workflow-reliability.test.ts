import {approveFixtureResume} from './approved-artifact.ts';
import {unlinkIfChanged} from '../../apps/server/src/studio.ts';
import {backgroundStatus, checkLane, timedQueue} from '../../apps/server/src/background-status.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {search, reindex} from '../../apps/server/src/search.ts';
import {openPool, openRows} from '../../apps/server/src/forms.ts';
import {autoTick, enroll} from '../../apps/server/src/auto.ts';
import {tracking} from '../../apps/server/src/tracking.ts';
import {funnel, odds} from '../../apps/server/src/insights.ts';
import {requirements} from '../../apps/server/src/requirements.ts';
import {sourcedOutreach} from '../../apps/server/src/sourced-outreach.ts';
import {stageOf, stagesOf} from '../../apps/server/src/stage.ts';
import {todayRows} from '../../apps/web/src/next-step.ts';

async function add(store: Store, company = 'Acme') {
  store.enqueue('import', 'manual', company, {title: 'Software Engineer', company, location: 'US',
    url: `https://job-boards.greenhouse.io/${company}/jobs/42`, text: 'REQUIRED QUALIFICATIONS\nExperience with Python.\nExperience with Scala.'});
  await new Worker(store).run(store.claim('fixture')!);
  return store.jobs().find(j => j.company === company)!.id;
}

test('search invalidates edits, removals and outside commits, without rebuilding on unrelated writes', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'studio-search-')), db = database(join(dir, 'test.sqlite')), store = new Store(db);
  const other = database(join(dir, 'test.sqlite'));
  try {
    await add(store);
    db.exec("INSERT INTO contacts(id,name,relationship,source,created_at) VALUES('person','Oldname','known','manual',1)");
    assert.equal(search(store, 'Oldname').length, 1);
    assert.equal(reindex(store), false);
    const job = store.jobs()[0]; store.userState(job.id, 'dismissed', job.userRevision);
    search(store, 'Software');
    assert.equal((db.prepare("SELECT weight FROM search_index WHERE kind='job' AND ref=?").get(job.id) as any).weight, 1);
    db.exec("UPDATE contacts SET name='Newname' WHERE id='person'");
    assert.equal(search(store, 'Oldname').length, 0); assert.equal(search(store, 'Newname').length, 1);
    db.exec("INSERT INTO app_settings(key,value_json) VALUES('unrelated','true')");
    assert.equal(reindex(store), false);
    other.exec("UPDATE contacts SET notes='Externalchange' WHERE id='person'");
    assert.equal(search(store, 'Externalchange').length, 1);
    other.exec("DELETE FROM contacts WHERE id='person'");
    assert.equal(search(store, 'Newname').length, 0);
    db.exec("INSERT INTO hiring_posts(id,site,post_id,url,author,text,captured_at,seen_at,status) VALUES('post','x','42','https://x.com/a/status/42','A','Rareterm hiring',1,1,'hiring')");
    assert.equal(search(store, 'Rareterm').length, 1);
    db.exec("UPDATE hiring_posts SET status='not_hiring' WHERE id='post'");
    assert.equal(search(store, 'Rareterm').length, 0);
    db.exec("INSERT INTO messages(id,channel,direction,state,body,created_at) VALUES('m','email','out','draft','Oldbody',1)");
    assert.equal(search(store, 'Oldbody').length, 1);
    db.exec("UPDATE messages SET body='Newbody' WHERE id='m'");
    assert.equal(search(store, 'Oldbody').length, 0); assert.equal(search(store, 'Newbody').length, 1);
  } finally { other.close(); db.close(); rmSync(dir, {recursive: true, force: true}); }
});

test('unavailable and closed jobs leave the answer sweep; Today does not reconcile the queue', async () => {
  const db = database(':memory:'), store = new Store(db), app = Fastify(); tracking(app, store);
  try {
    const id = await add(store); store.event(id, 'triage', {verdict: 'APPLY'}); enroll(store, id, 'APPLY');
    assert.deepEqual(openPool(store), [id]);
    const realJob = store.job.bind(store), realJobs = store.jobs.bind(store);
    store.job = jobId => { const j = realJob(jobId); return j ? {...j, availability: 'not_listed'} : j; };
    store.jobs = (...args) => realJobs(...args).map(j => ({...j, availability: 'not_listed' as const}));
    assert.deepEqual(openPool(store), []);
    const state = () => (db.prepare('SELECT state FROM auto_apply WHERE job_id=?').get(id) as any).state;
    const before = state(); assert.equal((await app.inject({url: '/api/v1/today'})).statusCode, 200); assert.equal(state(), before);
    autoTick(store); assert.equal(state(), 'removed', 'background reconciliation needs no dashboard visit');
    store.job = realJob; store.jobs = realJobs;
    store.event(id, 'status', {status: 'rejected'}); assert.deepEqual(openPool(store), []);
    for (const [kind, details] of [['reapply', {}], ['resume_linked', {}], ['submitted', {}], ['submission_undone', {}], ['status', {status: 'interviewing'}], ['status_cleared', {}]] as const) {
      store.event(id, kind, details);
      assert.deepEqual(stagesOf(store, [id]).get(id), stageOf(store, id), `batch and individual stages agree after ${kind}`);
    }
  } finally { await app.close(); db.close(); }
});

test('interviews use the first outcome date; cohorts require elapsed time and comparable mode evidence', async () => {
  const db = database(':memory:'), store = new Store(db), now = new Date(2026, 10, 30, 12).getTime(), DAY = 86400000;
  try {
    for (let i = 0; i < 21; i++) {
      const id = await add(store, `Co${i}`), at = now - (i === 20 ? 2 : 20) * DAY;
      store.event(id, 'resume_drafted', {mode: i < 10 ? 'truthful' : 'balanced'});
      db.prepare("UPDATE job_events SET created_at=? WHERE job_id=? AND kind='resume_drafted'").run(at - 1, id);
      store.event(id, 'submitted', {}); db.prepare("UPDATE job_events SET created_at=? WHERE job_id=? AND kind='submitted'").run(at, id);
      if (i === 0) {
        store.event(id, 'status', {status: 'interviewing'});
        db.prepare("UPDATE job_events SET created_at=? WHERE job_id=? AND kind='status'").run(now, id);
      }
    }
    assert.equal(odds(store, now).interviewsThisWeek, 1);
    const f = funnel(store, now);
    assert.deepEqual([f.cohorts[7].n, f.cohorts[14].n, f.cohorts[30].n, f.cohorts[14].pending], [20, 20, 0, 1]);
    assert.equal(f.modePick?.mode, 'truthful'); assert.equal(f.modePick?.tentative, true);
    const before = funnel(store, now - 14 * DAY); assert.equal(before.modePick, null, 'recent outcomes cannot pick a mode');
  } finally { db.close(); }
});

test('requirements summary reuses current inputs and invalidates owner corrections and posting edits', async () => {
  const db = database(':memory:'), store = new Store(db);
  try {
    const id = await add(store), first = requirements(store, id, true);
    assert.equal(requirements(store, id, true), first);
    assert.deepEqual(first?.summary, requirements(store, id)?.summary);
    const gap = first!.required.find((r: any) => r.gaps.includes('scala'));
    db.prepare('INSERT INTO requirement_notes(job_id,line_key,verdict,updated_at) VALUES(?,?,?,1)').run(id, gap.key, 'have');
    assert.equal(requirements(store, id, true)!.summary.requiredMet, first!.summary.requiredMet + 1);
    db.prepare("UPDATE job_versions SET normalized_json=json_set(normalized_json,'$.description','REQUIRED QUALIFICATIONS\nExperience with Scala.') WHERE job_id=?").run(id);
    assert.equal(requirements(store, id, true)!.summary.required, 1);
  } finally { db.close(); }
});

test('sourced outreach uses existing evidence, skips opted-out/contacted people, and limits companies to three', () => {
  const db = database(':memory:'), store = new Store(db);
  try {
    for (let i = 0; i < 5; i++) {
      db.prepare("INSERT INTO targets(company_key,company,created_at,updated_at) VALUES(?,?,1,1)").run(`co${i}`, `Co${i}`);
      db.prepare("INSERT INTO contacts(id,name,company_key,email,relationship,source,created_at,do_not_contact) VALUES(?,?,?,?, 'public','manual',?,?)").run(`c${i}`, `Person${i}`, `co${i}`, `person${i}@example.test`, i, i === 4 ? 1 : 0);
    }
    assert.equal(sourcedOutreach(store).length, 3);
    assert.ok(sourcedOutreach(store).every(c => /#people\/Co\d\/c\d/.test(c.href)));
    db.exec("INSERT INTO messages(id,contact_id,channel,direction,state,body,created_at,sent_at) VALUES('m','c3','email','out','sent','Hi',1,1)");
    assert.ok(!sourcedOutreach(store).some(c => c.name === 'Person3' || c.name === 'Person4'));
    db.exec("INSERT INTO hiring_posts(id,site,post_id,url,author,profile_url,text,captured_at,seen_at,status,details_json) VALUES('p','linkedin','1','https://www.linkedin.com/posts/1','Poster','https://www.linkedin.com/in/poster','Hiring in the United States',1,1,'hiring','{\"company\":\"Postco\",\"location\":\"US\"}')");
    assert.ok(sourcedOutreach(store, 10).some(c => c.href === 'https://www.linkedin.com/in/poster'));
    db.prepare(`INSERT INTO hiring_posts(id,site,post_id,url,author,text,captured_at,seen_at,status,details_json)
      VALUES('email-post','x','2','https://x.com/a/status/2','Email Poster','Hiring in the US. Email jobs@example.test',2,2,'hiring',?)`)
      .run(JSON.stringify({company: 'Emailco', location: 'US', email: 'jobs@example.test'}));
    assert.ok(sourcedOutreach(store, 10).some(c => c.href === '#posts/email-post'));
    assert.equal((db.prepare('SELECT count(*) n FROM messages').get() as any).n, 1, 'suggestions create no messages');
  } finally { db.close(); }
});

test('a resume that failed its checks says why on Today', () => {
  const failed = todayRows({}, null, {jobs: [{jobId: 'failed', status: 'needs you', steps: {resume: 'failed: unknown keyword'}}]});
  assert.equal(failed[0].section, 'resume'); assert.match(failed[0].step, /unknown keyword/);
});

test('an edited resume waits for a new approval before scheduling again', async () => {
  const db = database(':memory:'), store = new Store(db);
  try {
    const id = await add(store);
    enroll(store, id, 'APPLY');
    approveFixtureResume(store, id);
    const state = () => db.prepare('SELECT state FROM auto_apply WHERE job_id=?').pluck().get(id);
    autoTick(store); assert.equal(state(), 'scheduled');
    unlinkIfChanged(store, id, 'edited');
    autoTick(store); assert.equal(state(), 'waiting_resume');
    autoTick(store); assert.equal(state(), 'waiting_resume', 'the historical approval is insufficient');
    db.prepare("UPDATE auto_apply SET state='running',lease_until=1 WHERE job_id=?").run(id);
    autoTick(store); assert.equal(state(), 'waiting_resume', 'an expired run cannot retry without a current artifact');
    db.prepare('UPDATE artifacts SET approved_at=? WHERE job_id=?').run(Date.now(), id);
    autoTick(store); assert.equal(state(), 'scheduled');
  } finally { db.close(); }
});

test('Today uses the current fit and availability while keeping receipt verification', async () => {
  const db = database(':memory:'), store = new Store(db), app = Fastify(); tracking(app, store);
  try {
    const id = await add(store);
    const today = async () => (await app.inject('/api/v1/today')).json();
    store.event(id, 'triage', {verdict: 'APPLY'});
    assert.ok((await today()).needsResume.some((r: any) => r.job_id === id));
    store.event(id, 'triage', {verdict: 'SKIP'});
    assert.ok(!(await today()).needsResume.some((r: any) => r.job_id === id));
    store.event(id, 'triage', {verdict: 'APPLY'});
    const list = store.jobs.bind(store);
    store.jobs = (...args) => list(...args).map(j => ({...j, availability: 'closed_confirmed'}));
    db.prepare("INSERT INTO auto_dispatches (id,job_id,url,state,armed_at) VALUES ('receipt',?,?,'unknown',1)").run(id, store.job(id)!.url);
    const d = await today();
    assert.equal(d.needsResume.length, 0);
    assert.equal(d.plan.apply.length, 0);
    assert.equal(d.auto[0].state, 'outcome_unknown');
  } finally { await app.close(); db.close(); }
});

test('a deleted shared answer returns to the open questions even when a newer answer remains', async () => {
  const db = database(':memory:'), store = new Store(db);
  try {
    const id = await add(store);
    store.event(id, 'form_schema', {fields: [{id: 'q', label: 'Which Acme team would you pick?', type: 'text', required: true}]});
    const insert = db.prepare("INSERT INTO profile_answers VALUES(?,?,?,'Data','user',1,?)");
    insert.run('a', 'which acme team would you pick', 'Which Acme team would you pick?', 1);
    insert.run('b', 'unrelated', 'Unrelated', 2);
    assert.equal((await openRows(store, id)).length, 0);
    db.exec("DELETE FROM profile_answers WHERE id='a'");
    assert.equal((await openRows(store, id))[0].fieldId, 'q');
  } finally { db.close(); }
});

test('a reapplication counts this week and its interview belongs to the new attempt', async () => {
  const db = database(':memory:'), store = new Store(db);
  try {
    const id = await add(store), now = new Date(2026, 10, 30, 12).getTime();
    const dated = (kind: string, at: number, info = {}) => {
      store.event(id, kind, info);
      db.prepare('UPDATE job_events SET created_at=? WHERE rowid=(SELECT max(rowid) FROM job_events)').run(at);
    };
    dated('submitted_earlier', now - 40 * 86400000);
    dated('reapply', now - 3000);
    dated('submitted', now - 2000);
    dated('status', now - 1000, {status: 'interviewing'});
    const f = funnel(store, now);
    assert.deepEqual([f.all.n, f.distinctJobs, f.all.interview, f.cohorts[30].interview], [2, 1, 1, 0]);
    assert.equal(odds(store, now).thisWeek, 1);
    assert.equal(odds(store, now).interviewsThisWeek, 1);
  } finally { db.close(); }
});

test('background status distinguishes failure, recovery and queue timing', async () => {
  await checkLane(async () => { throw new Error('Fixture check failed'); });
  assert.equal(backgroundStatus.lane.error, 'Fixture check failed');
  assert.ok(backgroundStatus.lane.lastFailure);
  await checkLane(async () => {});
  assert.ok(backgroundStatus.lane.lastSuccess);
  assert.equal(backgroundStatus.lane.error, null);
  const before = backgroundStatus.queue.samples;
  timedQueue(() => {});
  assert.equal(backgroundStatus.queue.samples, before + 1);
});

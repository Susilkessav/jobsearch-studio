// A job Auto-apply left for questions runs again once none is open: after Needs you or the job page's own
// Questions step, in either browser (Studio's own only before), never while a question is still open. Uses the saved Stripe form.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {buildSheet, needs, rerunAnswered, saveAnswers} from '../../apps/server/src/forms.ts';
import {enroll} from '../../apps/server/src/auto.ts';

const form = JSON.parse(readFileSync('tests/fixtures/greenhouse-stripe-8212508-questions.json', 'utf8'));
const lists = (url: string) => url.endsWith('/education/degrees') ? ["Master's Degree", "Bachelor's Degree"] : url.includes('/schools') ? ['Example State University'] : ['Computer Science', 'Data Science'];
const get = async (url: string) => url.includes('?questions=true') ? form : {items: lists(url).map(text => ({text}))};

test('Answering the last open question runs a stopped application again, in Studio\'s own browser only', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rerun-')), db = database(join(dir, 'd.sqlite')), store = new Store(db);
  store.enqueue('import', 'manual', '8212508', {url: 'https://job-boards.greenhouse.io/stripe/jobs/8212508', title: 'Software Engineer', company: 'Stripe', location: 'US', text: 'Python.'});
  await new Worker(store).run(store.claim('t')!);
  const job = store.jobs()[0].id, state = () => (db.prepare('SELECT state FROM auto_apply WHERE job_id=?').get(job) as any).state;
  const runner = (v: string) => db.prepare("INSERT INTO app_settings (key,value_json) VALUES ('auto_runner',?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json").run(JSON.stringify(v));
  try {
    await buildSheet(store, job, {get}); enroll(store, job, 'APPLY');
    db.prepare("UPDATE auto_apply SET state='left_for_you' WHERE job_id=?").run(job);
    runner('studio');
    const open = (await needs(store, {get})).questions;
    assert.ok(open.length > 1);
    assert.deepEqual(await rerunAnswered(store, [job], {get}), [], 'questions still open: it waits');
    for (const q of open) { const x = q.jobs[0]; saveAnswers(store, job, [{id: x.fieldId!, label: x.label, value: x.options?.[0] || 'An answer'}]); }
    assert.deepEqual((await needs(store, {get})).questions, []);
    // Owner: once you answer, Studio fills it and applies, whichever browser runs it (before: Studio's only).
    runner('chrome');
    assert.deepEqual(await rerunAnswered(store, [job], {get}), [job], 'your Chrome takes it from the queue too');
    assert.equal(state(), 'scheduled', 'queued to fill again now');
  } finally { db.close(); rmSync(dir, {recursive: true, force: true}); }
});

test('saving one job checks only that stopped job, never unrelated queued education lists', async () => {
  const db = database(':memory:'), store = new Store(db), reads: string[] = [];
  const add = async (company: string) => {
    store.enqueue('import', 'manual', company, {url: `https://job-boards.greenhouse.io/${company}/jobs/123`,
      title: 'Data Engineer', company, location: 'US', text: 'Python.'});
    await new Worker(store).run(store.claim('test')!);
    return store.jobs().find(j => j.company === company)!.id;
  };
  try {
    const mine = await add('Mine'), other = await add('Other');
    store.event(mine, 'form_schema', {board: 'Mine', ghId: '123', fetchedAt: Date.now(), fields: [
      {id: 'why', label: 'Why this company?', type: 'textarea', required: true, section: 'question'},
    ]});
    store.event(other, 'form_schema', {board: 'Other', ghId: '123', fetchedAt: Date.now(), fields: [
      {id: 'school--0', label: 'School', type: 'select', required: true, section: 'education', search: 'school'},
    ]});
    for (const id of [mine, other]) enroll(store, id, 'APPLY');
    db.prepare("UPDATE auto_apply SET state='left_for_you' WHERE job_id=?").run(mine);
    saveAnswers(store, mine, [{id: 'why', label: 'Why this company?', value: 'The role fits my data engineering work.'}]);
    const get = async (url: string) => { reads.push(url); return {items: []}; };
    assert.deepEqual(await rerunAnswered(store, [mine, mine], {get}), [mine]);
    assert.deepEqual(reads, [], 'an unrelated school lookup cannot delay the Save response');
    assert.equal((db.prepare('SELECT value FROM job_answers WHERE job_id=?').get(mine) as any).value, 'The role fits my data engineering work.');
    assert.deepEqual(await rerunAnswered(store, [other], {get}), [], 'a job not left for questions needs no sheet check');
    assert.deepEqual(reads, []);
    store.event(mine, 'form_schema', {board: 'Mine', ghId: '123', fetchedAt: Date.now(), fields: [
      {id: 'school--0', label: 'School', type: 'select', required: true, section: 'education', search: 'school'},
    ]});
    saveAnswers(store, mine, [{id: 'school--0', label: 'School', value: 'Test University'}]);
    db.prepare("UPDATE auto_apply SET state='left_for_you' WHERE job_id=?").run(mine);
    const moving = async () => {
      db.prepare("UPDATE auto_apply SET state='running' WHERE job_id=?").run(mine);
      return {items: [{text: 'Test University'}]};
    };
    assert.deepEqual(await rerunAnswered(store, [mine], {get: moving}), [], 'a run starting during the check is not rescheduled');
    assert.equal((db.prepare('SELECT state FROM auto_apply WHERE job_id=?').get(mine) as any).state, 'running');
  } finally { db.close(); }
});

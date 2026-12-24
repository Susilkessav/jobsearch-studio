// Needs you: a question two queued applications both ask is one entry; one answer is saved on both and the entry
// goes; a job you take out of the queue stops asking. Uses the saved Stripe form (no network).
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {groupStages} from '../../packages/contracts/src/pipeline-groups.ts';
import {buildSheet, needs, answerNeed, inNeedsTab} from '../../apps/server/src/forms.ts';
import {enroll} from '../../apps/server/src/auto.ts';

const form = JSON.parse(readFileSync('tests/fixtures/greenhouse-stripe-8212508-questions.json', 'utf8'));
const lists = (url: string) => url.endsWith('/education/degrees') ? ["Master's Degree", "Bachelor's Degree"] : url.includes('/schools') ? ['Example State University'] : ['Computer Science', 'Data Science'];
const get = async (url: string) => url.includes('?questions=true') ? form : {items: lists(url).map(text => ({text}))};

test('Needs you: one entry per question across queued applications; one answer saves on each', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'needs-')), db = database(join(dir, 'd.sqlite')), store = new Store(db), worker = new Worker(store);
  for (const [n, title] of [['8212508', 'Software Engineer'], ['8212509', 'Data Engineer']]) {
    store.enqueue('import', 'manual', n, {url: `https://job-boards.greenhouse.io/stripe/jobs/${n}`, title, company: 'Stripe', location: 'US', text: 'Python.'});
    await worker.run(store.claim('t')!);
  }
  try {
    assert.deepEqual(await needs(store, {get}), {questions: [], accounts: [], applications: 0}, 'nothing is asked for jobs that are not in the queue');
    for (const j of store.jobs()) { await buildSheet(store, j.id, {get}); enroll(store, j.id, 'APPLY'); }
    // Office preferences now come from your KB (open anywhere in the US); a ranked engineering preference is still yours.
    const first = await needs(store, {get}), q = first.questions.find(x => x.key.startsWith('second engineering preference'))!;
    assert.ok(!first.questions.some(x => x.key.startsWith('what is your first location preference')));
    const pick = q.options![0];
    assert.deepEqual([first.applications, q.jobs.length, q.sensitive], [2, 2, false]);
    assert.ok(first.questions.every(x => x.jobs.length === 2), 'every question both forms ask is one entry');
    assert.ok(first.questions.some(x => x.sensitive && x.key === 'work_auth_now'), 'a sensitive question is grouped by its meaning and marked');

    assert.deepEqual(await answerNeed(store, q.key, pick, {get}), {saved: 2, left: []});
    const after = await needs(store, {get});
    assert.equal(after.questions.some(x => x.key === q.key), false, 'answered once, gone for both');
    assert.equal(after.questions.length, first.questions.length - 1);
    for (const j of store.jobs()) assert.equal((await buildSheet(store, j.id, {get, cached: true}))!.rows.find(r => r.id === q.jobs[0].fieldId)!.value, pick);
    await assert.rejects(answerNeed(store, q.key, pick, {get}), /no longer open/);

    // One section per job: Needs you lists only jobs Pipeline puts there; the other's questions wait in its stage.
    const [stuck, other] = store.jobs().map(j => j.id);
    db.prepare("UPDATE auto_apply SET state='left_for_you' WHERE job_id=?").run(stuck);
    const shown = inNeedsTab(store, await needs(store, {get}));
    assert.equal(shown.applications,1);
    assert.ok(shown.questions.length && shown.questions.every(x => x.jobs.length === 1 && x.jobs[0].jobId === stuck), 'not the job in another stage');
    assert.ok(!shown.questions.some(x => x.jobs.some(j => j.jobId === other)));

    db.prepare("UPDATE auto_apply SET state='removed' WHERE job_id=?").run(store.jobs()[0].id);
    assert.ok((await needs(store, {get})).questions.every(x => x.jobs.length === 1), 'a job taken out of the queue stops asking');
  } finally { db.close(); rmSync(dir, {recursive: true, force: true}); }
});

test('Needs badge counts visible roles per stage and retains alternate postings', () => {
  const groups = groupStages(['needs','ready','needs'].map((tab,id)=>({tab,id,role:'same',activityAt:id})));
  assert.equal(groups.get('needs')?.length,1);
  assert.equal(groups.get('needs')?.[0].others[0].id,0);
  assert.equal(groups.get('ready')?.length,1);
});

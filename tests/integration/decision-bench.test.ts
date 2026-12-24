// The decision bench: which saved questions become test cases, what a candidate is allowed to see, and how its
// decisions are scored. Also the gap the bench's first run exposed: a question that is sensitive only by its options.
import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {norm, resolve} from '../../apps/server/src/answers.ts';
import {cases, libraryFor, rulesToday, run, score, type Candidate} from '../../ops/decision-bench.ts';

test('Decision bench: cases come from your confirmed answers, sensitive ones are left out, and sure-but-wrong is counted', async () => {
  const db = database(':memory:'), store = new Store(db);
  store.enqueue('import', 'manual', 'acme', {title: 'Software Engineer', company: 'Acme', location: 'US', text: 'Python and SQL pipelines.'});
  await new Worker(store).run(store.claim('t')!); const jobId = store.jobs()[0].id;
  const fields = [
    {id: 'q1', label: 'Which office do you prefer?', type: 'select', options: ['Boston', 'Seattle']},
    {id: 'q2', label: 'Do you have experience with SQL?', type: 'select', options: ['Yes', 'No']},
    {id: 'q3', label: 'Will you now or in the future require sponsorship?', type: 'select', options: ['Yes', 'No']}, // sensitive: never a case
    {id: 'q4', label: 'Tell us about a project', type: 'textarea'},                                                  // no options: not a decision
    {id: 'q5', label: 'Favourite editor?', type: 'select', options: ['Vim', 'Emacs']},                               // you never answered it
  ];
  store.event(jobId, 'form_schema', {board: 'acme', fields});
  db.prepare("INSERT INTO job_answers (job_id,field_id,label,value,updated_at) VALUES (?,'q1','Which office do you prefer?','Seattle',1)").run(jobId);
  const save = (q: string, a: string) => db.prepare("INSERT INTO profile_answers (id,question_key,question_text,answer_text,source,confirmed,updated_at) VALUES (?,?,?,?,'user',1,1)").run(q, norm(q), q, a);
  save('Do you have experience with SQL?', 'Yes'); save('Will you now or in the future require sponsorship?', 'Yes'); save('Do you know SQL?', 'Yes');
  try {
    const all = cases(db);
    assert.deepEqual(all.map(c => [c.id, c.truth, c.from]), [['q1', 'Seattle', 'job'], ['q2', 'Yes', 'library']]);
    assert.deepEqual(libraryFor(db, all[1]).map(l => l.q), ['Do you know SQL?'], 'a candidate sees neither this wording nor a sensitive answer');

    // One candidate that is sure and wrong on the first, sure and right on the second; one that always asks.
    const sure: Candidate = {name: 'sure', decide: async c => ({choice: c.options[0], p: 0.95})}, shy: Candidate = {name: 'shy', decide: async () => ({choice: null, p: 0})};
    const out = await run(db, [sure, shy, rulesToday(store)]);
    assert.deepEqual([out.scores.sure.sure, out.scores.sure.sureRight, out.scores.sure.sureWrong, out.scores.sure.asks], [2, 1, 1, 0]);
    assert.deepEqual([out.scores.shy.picked, out.scores.shy.asks], [0, 2]);
    assert.equal(out.scores['rules (today, no model)'].wrong, 0, 'the rules never pick a wrong option here');
    assert.equal((db.prepare('SELECT count(*) n FROM profile_answers').get() as {n: number}).n, 3, 'holding an answer out leaves the library as it was');
    assert.deepEqual(score([{truth: 'a', d: {choice: 'a', p: 1}}, {truth: 'a', d: {choice: 'b', p: 0.5}}]).brier, 0.125);
  } finally { db.close(); }
});

test('A yes/no skill question is answered Yes from your facts; years are shown for your OK; a skill they do not show is No', () => {
  const db = database(':memory:'), store = new Store(db), yn = ['Yes', 'No'];
  try {
    const [sql, years, unknown, either, negated] = resolve(store, [
      {id: 'a', label: 'Do you have SQL database experience?', type: 'select', required: true, options: yn},
      {id: 'b', label: 'Do you have at least 1 year of React experience?', type: 'select', required: true, options: yn},
      {id: 'c', label: 'Do you have experience with Material UI?', type: 'select', required: true, options: yn},
      {id: 'd', label: 'Have you used Kafka or SQL?', type: 'select', required: true, options: yn},
      {id: 'e', label: 'Do you have no experience with SQL?', type: 'select', required: true, options: yn}]);
    assert.deepEqual([sql.status, sql.value, sql.source], ['fill', 'Yes', 'kb']);
    assert.deepEqual([years.status, years.value], ['confirm', 'Yes']);
    assert.deepEqual([unknown.status, unknown.value], ['fill', 'No'], 'a skill your facts do not show is No (your choice, Nov 18)');
    assert.equal(either.value, 'Yes', 'one backed alternative is enough');
    assert.equal(negated.status, 'ask', 'a flipped wording is left for you');
  } finally { db.close(); }
});

test('A question is sensitive when only its options say so: it waits for your OK and is never left to a model', () => {
  const db = database(':memory:'), store = new Store(db);
  try {
    const [r, plain] = resolve(store, [
      {id: 'q1', label: 'Employment eligibility status', type: 'select', required: true, options: ['Yes, will require firm sponsorship', 'No. already has permanent work authorization']},
      {id: 'q2', label: 'Preferred shift', type: 'select', required: true, options: ['Day', 'Night']}]);
    assert.deepEqual([r.sensitive, r.slot, r.status === 'fill'], [true, 'sponsorship', false]);
    assert.equal(plain.sensitive, false);
  } finally { db.close(); }
});

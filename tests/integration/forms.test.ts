// Step 7: the answer sheet for a real Greenhouse form (Stripe 8212508, saved from the public Job Board API) with
// Greenhouse's education lists stubbed as they answered, 2026. No network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {createApp} from '../../apps/server/src/api.ts';
import {buildSheet, saveAnswers} from '../../apps/server/src/forms.ts';
import {modelMay} from '../../apps/server/src/answers.ts';

const form = JSON.parse(readFileSync('tests/fixtures/greenhouse-stripe-8212508-questions.json', 'utf8'));
// Greenhouse's search returns entries containing the term (as the live API did for these terms).
const schools = ['Example State Illinois University', 'Example State State University', 'Example State University', 'Boston University'];
const disciplines = ['Data Science', 'Engineering', 'Computer Science', 'Information Systems', 'Statistics & Decision Theory', 'Biology'];
const degrees = ["Associate's Degree", "Bachelor's Degree", 'Doctor of Philosophy (Ph.D.)', 'Master of Business Administration (M.B.A.)', "Master's Degree", 'Other'];
const get = async (url: string) => {
  if (url.includes('?questions=true')) return form;
  if (url.endsWith('/education/degrees')) return {items: degrees.map(text => ({text}))};
  const term = decodeURIComponent(url.split('term=')[1] || '').toLowerCase();
  const list = url.includes('/education/schools') ? schools : disciplines;
  return {items: list.filter(t => t.toLowerCase().includes(term)).map(text => ({text}))};
};

test('Stripe form: answered from the KB, education from Greenhouse lists, only judgment calls left', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'forms-')), db = database(join(dir, 'd.sqlite')), store = new Store(db), app = await createApp(store);
  await app.inject({method: 'POST', url: '/api/v1/imports', headers: {host: '127.0.0.1:4328', 'content-type': 'application/json', 'idempotency-key': 'forms-job-0001'},
    payload: {url: 'https://job-boards.greenhouse.io/stripe/jobs/8212508', title: 'Software Engineer, Early Career — Immediate Start', company: 'Stripe', location: 'US', text: 'Python.'}});
  await new Worker(store).tick(); await app.close();
  const job = store.jobs()[0];
  try {
    let s = (await buildSheet(store, job.id, {get}))!;
    const r = (label: string) => s.rows.find(x => x.label.startsWith(label))!;
    assert.equal(r('School').value, 'Example State University');
    assert.equal(r('Degree').value, "Master's Degree", 'not the M.B.A.');
    assert.equal(r('Discipline').status, 'ask'); assert.deepEqual(r('Discipline').options!.sort(), ['Computer Science', 'Data Science', 'Engineering', 'Information Systems']);
    assert.equal(r('Start date year').value, '2023');
    assert.equal(r('Please select the country').value, 'US');
    assert.equal(r('Who is your current or previous employer').value, 'Copperfern');
    assert.equal(r('If located in the US').value, 'Columbus, OH');
    assert.equal(r('We are always aiming to keep our school list').status, 'skip', 'only for unlisted schools');
    assert.equal(s.rows.filter(x => x.label === 'Resume/CV').length, 1, 'the paste-text alternative is not a question');
    assert.equal(r('Do you require visa sponsorship').status, 'confirm');
    const open = s.rows.filter(x => x.required && x.status !== 'fill').map(x => x.label.slice(0, 30));
    // Fresh profile: both work-authorization questions are one-time confirmations; the rest are judgment calls.
    // Open to relocating anywhere in the US (your KB): the ranked office questions are answered, never "no flexibility".
    assert.deepEqual(['What is your first location preference', 'Second location preference', 'Third location preference'].map(l => r(l).value),
      ['I am open to working in any office', 'San Francisco, CA, United States', 'Seattle, WA, United States']);
    assert.equal(open.length, 8, `only judgment calls left: ${open.join(' | ')}`);

    // Answers: a known meaning is remembered for every form: Discipline, and a ranked location preference (reused where
    // another list offers the same place).
    const loc = r('What is your first location preference');
    const saved = saveAnswers(store, job.id, [{id: r('Discipline').id, label: 'Discipline', value: 'Engineering'}, {id: loc.id, label: loc.label, value: 'New York, NY, United States'}]);
    assert.deepEqual(saved, {saved: 2, remembered: 2});
    assert.ok(db.prepare("SELECT 1 FROM profile_answers WHERE question_text='Discipline' AND confirmed=1").get());
    assert.ok(db.prepare("SELECT 1 FROM profile_answers WHERE question_text LIKE 'What is your first location%'").get());
    s = (await buildSheet(store, job.id, {get}))!;
    assert.deepEqual([r('Discipline').status, r('Discipline').value], ['fill', 'Engineering']);
    assert.equal(r('What is your first location preference').value, 'New York, NY, United States');
    assert.equal(s.counts.requiredReady, s.counts.required - 7, "the 2nd and 3rd office preferences now come from your KB");

    // A draft made earlier (Suggest, or the studio on opening the form) is ready for the questions still open.
    const q = s.rows.find(x => x.status === 'ask' && modelMay(x))!; // never one you sign or consent to
    store.event(job.id, 'answer_drafts', {drafts: [{id: q.id, label: q.label, value: 'A drafted answer', evidence: 'quote', note: 'Drafted from your facts'}], tried: [q.id]});
    s = (await buildSheet(store, job.id, {get}))!;
    assert.deepEqual([s.rows.find(x => x.id === q.id)!.status, s.rows.find(x => x.id === q.id)!.source, s.rows.find(x => x.id === q.id)!.value], ['confirm', 'model', 'A drafted answer']);
    assert.ok(s.rows.some(x => x.written), 'written-answer questions are marked for the studio');

    const limited = (await buildSheet(store,job.id,{refresh:true,get:async url => url.includes('?questions=true') ?
      {...form,questions:[...form.questions,{label:'Describe a project in at most 240 characters',required:true,fields:[{name:'short_project',type:'textarea',max_length:300}]}]} : get(url)}))!;
    const short = limited.rows.find(row=>row.id==='short_project')!;
    assert.equal(short.maxLength,240);
    assert.throws(()=>saveAnswers(store,job.id,[{id:short.id,label:short.label,value:'a'.repeat(241)}]),/allows up to 240 characters/);
    assert.equal(saveAnswers(store,job.id,[{id:short.id,label:short.label,value:'a'.repeat(240)}]).saved,1);
  } finally { db.close(); rmSync(dir, {recursive: true, force: true}); }
});

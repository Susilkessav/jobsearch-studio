// Universal applying 0.5: any real quote counted as support, so "I designed and trained large-scale text-to-speech
// models" passed on a quote about a data pipeline, labelled "from your facts" (never filled or sent). Each sentence about
// your work must now be backed by one fact of its own; a quote elsewhere, or the posting's words, aren't enough.
// Overlap can't prove meaning, so every draft still needs your OK. A model is never called here: a local stand-in is.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {buildSheet} from '../../apps/server/src/forms.ts';
import {checkLetter} from '../../apps/server/src/cover.ts';
import {resolve, suggest, unbackedClaims} from '../../apps/server/src/answers.ts';
import {kbJson} from '../../apps/server/src/studio.ts';

const JD = 'Machine Learning Engineer. You will design and train large-scale text-to-speech models on multilingual speech data with Python, Spark and Databricks pipelines on Azure.';
const FAKE = 'I designed and trained large-scale text-to-speech models on multilingual speech data. Your team works on the same problem.';
const QUOTE = 'Moved 7 PySpark data pipelines to Azure Synapse and Databricks';
const draft = async (answer: string, evidence: string, label = 'Describe your most relevant project') => {
  const srv = createServer((req, res) => { req.resume(); req.on('end', () => res.end(JSON.stringify({message: {content: JSON.stringify({answers: [{id: 'q', answer, evidence}]})}}))); });
  await new Promise<void>(r => srv.listen(0, '127.0.0.1', r));
  const db = database(':memory:'), fields = [{id: 'q', label, type: 'textarea', required: true}];
  try { return (await suggest(resolve(new Store(db), fields), fields, {company: 'Northwind', title: 'ML Engineer', description: JD}, `http://127.0.0.1:${(srv.address() as AddressInfo).port}`, 'fake'))[0]; }
  finally { srv.close(); db.close(); }
};

test('the text-to-speech draft is refused, whatever it quotes; a fair rewording names its own fact', async () => {
  for (const evidence of [QUOTE, '[copperfern.scan-volume]', 'design and train large-scale text-to-speech models on multilingual speech data']) {
    const r = await draft(FAKE, evidence);
    assert.deepEqual([r.status, r.value], ['ask', null], evidence); assert.match(r.note!, /no fact of yours backs|didn't rest on anything/);
  }
  // A true sentence beside it doesn't carry it.
  assert.equal((await draft(`I moved 7 PySpark data pipelines to Azure Synapse and Databricks. ${FAKE}`, QUOTE)).value, null);
  const ok = await draft('I shifted 7 PySpark data pipelines onto Databricks and Azure Synapse. That pipeline work is what your team needs.', QUOTE);
  assert.equal(ok.status, 'confirm', ok.note); assert.deepEqual(ok.claimIds, ['copperfern.scan-volume']);
  const why = await draft('Northwind trains large-scale text-to-speech models on multilingual speech data, and that is the problem I want to work on. I moved 7 PySpark data pipelines to Azure Synapse and Databricks.', QUOTE, 'Why Northwind?');
  assert.equal(why.status, 'confirm', why.note);
  const company = await draft('Your team trains large-scale text-to-speech models on multilingual speech data, which is the problem I want to work on next.', 'train large-scale text-to-speech models on multilingual speech data', 'Why Northwind?');
  assert.equal(company.status, 'confirm', company.note); assert.doesNotMatch(company.note!, /^Drafted from your facts/);
});

test('however it is put, a made-up claim is caught; your facts and what you want are not', () => {
  const bad = (t: string) => assert.equal(unbackedClaims(t, JD).length, 1, t), ok = (t: string) => assert.deepEqual(unbackedClaims(t, JD), [], t);
  for (const t of ['I have built multilingual text-to-speech models in production.', 'We trained large-scale speech synthesis models for call centers.', '- Designed and trained text-to-speech models on multilingual data',
    'My work on text-to-speech models reached millions of listeners.', 'I have three years of experience training text-to-speech models.', "I've spent years building multilingual speech synthesis.",
    'Having trained large-scale text-to-speech models, I know their limits.', 'I build and train text-to-speech models on multilingual data.', 'At Copperfern, I led the text-to-speech research group.',
    'I scaled PySpark ingestion on Databricks to train multilingual text-to-speech models.', 'I am a speech scientist who trained large text-to-speech models.', 'I managed a sales team of retail associates across Europe.',
    'Text-to-speech models on multilingual data are what I built.']) bad(t);
  for (const t of ['I want to train text-to-speech models.', 'I would bring that care to your text-to-speech models.', 'Your text-to-speech work is why I am applying.', 'Training multilingual speech models is hard, and I like hard problems.',
    'I cut failed loads 31% across 9 nightly Airflow workflows by storing scan times in UTC.', 'At Copperfern, I ran 10 Airflow DAGs side by side in Docker.',
    'I hold a master\'s degree in Data Analytics and Policy from Example State University.', 'As a volunteer at Mapleroot, I fixed a planting assistant that answered its own reminders by tagging what Claude wrote.']) ok(t);
});

test('approved resume wording is always backed', () => {
  const missed = (kbJson('facts.json').facts as any[]).flatMap(f => (f.bullets || []).map((b: any) => String(b.text || b).replace(/\\textbf\{([^}]*)\}/g, '$1').replace(/\\([%&$#_])/g, '$1')))
    .filter((b: string) => unbackedClaims(`- ${b}`, JD).length);
  assert.deepEqual(missed, []);
});

test('a cover letter and a draft kept from before get the same check', async () => {
  const letter = `Northwind's speech work drew me here. ${FAKE.split('. ')[0]}.\n\nI moved 7 PySpark data pipelines to Azure Synapse and Databricks.\n\nI would welcome a conversation. Thank you.`;
  assert.ok(checkLetter(letter, JD, 'Northwind').fails.some(f => /\[C-28\].*supporting fact/.test(f)));
  // The posting's words put on work at a named employer (borrowed), which letters skipped before.
  assert.ok(checkLetter('Northwind builds in-car assistants.\n\nAt Copperfern, I built integrations for vehicle systems and in-car assistants.\n\nThank you; I would welcome a conversation.', 'Build software for vehicle systems and in-car assistants.', 'Northwind')
    .fails.some(f => /posting's words/.test(f)));
  const db = database(':memory:'), store = new Store(db);
  try {
    store.enqueue('import', 'manual', 'nw', {title: 'ML Engineer', company: 'Northwind', location: 'Boston, MA', text: JD});
    await new Worker(store).run(store.claim('t')!); const jobId = store.jobs()[0].id;
    const fields = ['a', 'b'].map(id => ({id, label: `Describe project ${id}`, type: 'textarea', required: true, section: 'question'}));
    store.event(jobId, 'form_schema', {ats: 'page', board: 'x', fetchedAt: Date.now(), fields});
    store.event(jobId, 'answer_drafts', {tried: [], drafts: [{id: 'a', label: 'Describe project a', value: FAKE, note: 'Drafted from your facts'}, {id: 'b', label: 'Describe project b', value: QUOTE.replace('Scaled', 'I scaled') + '.', note: 'x'}]});
    assert.deepEqual((await buildSheet(store, jobId, {cached: true}))!.rows.map(r => r.source), [null, 'model']);
  } finally { db.close(); }
});

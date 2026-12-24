// Open questions left on 87 applications: rules for three that need no model, and two drafter fixes.
// "Preferred First & Last Name" wants both names; a referral question that asks for N/A gets N/A; where you live,
// missing from a short list, is "Other" for your OK. A draft never carries the model's fact ids onto a form, and a
// sentence about your work at an employer may not borrow the posting's words your facts never use.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'node:http';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {resolve, suggest, borrowed, wordsOf, factOwners} from '../../apps/server/src/answers.ts';
import {kbJson, kbText} from '../../apps/server/src/studio.ts';

test('Rules: preferred first and last name, N/A referrals, and Other for where you live', () => {
  const dir = mkdtempSync(join(tmpdir(), 'open24-')), db = database(join(dir, 'd.sqlite')), store = new Store(db), p = kbJson('profile.json');
  try {
    const rows = resolve(store, [{id: 'n', label: 'Preferred First & Last Name', type: 'text'}, {id: 'f', label: 'Preferred first name', type: 'text'},
      {id: 'r', label: 'If you were referred by a Current Employee, please list their name. If this is not applicable, please list N/A.', type: 'text'},
      {id: 'l', label: 'Where are you currently located?', type: 'select', options: ['Martinique', 'Other']}], {company: 'Acme'});
    const r = (id: string) => rows.find(x => x.id === id)!;
    assert.equal(r('n').value, `${p.name.preferred} ${p.name.last}`);
    assert.equal(r('f').value, p.name.preferred);
    assert.equal(r('r').value, 'N/A');
    assert.deepEqual([r('l').value, r('l').status], ['Other', 'confirm']);
  } finally { db.close(); rmSync(dir, {recursive: true, force: true}); }
});

test('Drafts: fact ids are stripped from the answer; the posting\'s domain is never put on your past work', async () => {
  const kb = wordsOf(`${kbText('profile.json')} ${kbText('facts.json')}`), jd = 'Build full-system software integrations for vehicle systems and in-car voice assistants.';
  assert.match(borrowed('I built software integrations for vehicle systems at Copperfern, cutting failed Airflow loads 31%.', jd, kb, factOwners()).join(), /Copperfern .*vehicle/);
  assert.deepEqual(borrowed('At Copperfern, I cut failed Airflow loads by 31% by storing scan times in UTC.', jd, kb, factOwners()), []);
  const answer = 'I moved 7 PySpark data pipelines to Azure Synapse and Databricks. [copperfern.scan-volume], [copperfern.late-scan]';
  const srv = createServer((req, res) => { req.resume(); req.on('end', () => res.end(JSON.stringify({message: {content: JSON.stringify({answers: [{id: 'q', answer, evidence: '[copperfern.scan-volume]'}]})}}))); });
  await new Promise<void>(r => srv.listen(0, '127.0.0.1', r));
  try {
    const row: any = {id: 'q', label: 'Describe your most complex project.', type: 'textarea', status: 'ask', value: null, source: null, required: true};
    await suggest([row], [{id: 'q', label: row.label, type: 'textarea', required: true} as any], {company: 'Acme', title: 'Data Engineer', description: 'Spark and Databricks pipelines on Azure.'}, `http://127.0.0.1:${(srv.address() as any).port}`);
    assert.equal(row.value, 'I moved 7 PySpark data pipelines to Azure Synapse and Databricks.');
  } finally { srv.close(); }
});

test('The model never answers what you sign or consent to, or whether you are a U.S. person', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'signed-')), db = database(join(dir, 'd.sqlite')), store = new Store(db);
  const fields = [
    {id: 'exp', label: 'EXPORT COMPLIANCE', type: 'select', required: true, options: ['I am currently a “U.S. Person”', 'I am not currently a “U.S. Person”']},
    {id: 'trust', label: 'Trust is one of Sierra’s values. I confirm that the information I provide is true and complete.', type: 'multiselect', required: true, options: ['I confirm']},
    {id: 'rec', label: 'We use Metaview, an AI notetaking tool, recording and summarizing interviews. Is that okay?', type: 'select', required: true, options: ['Yes', 'No']},
    {id: 'lang', label: 'What is your preferred programming language for interviews?', type: 'select', required: true, options: ['Python', 'Java']}];
  const asked: string[] = [];
  const srv = createServer((req, res) => { let b = ''; req.on('data', c => b += c); req.on('end', () => { asked.push(JSON.parse(b).messages[0].content);
    res.end(JSON.stringify({message: {content: JSON.stringify({answers: fields.map(f => ({id: f.id, answer: f.options[0], evidence: 'Python'}))})}})); }); });
  await new Promise<void>(r => srv.listen(0, '127.0.0.1', r));
  try {
    const rows = await suggest(resolve(store, fields as any), fields as any, {company: 'Sierra'}, `http://127.0.0.1:${(srv.address() as any).port}`);
    const r = (id: string) => rows.find(x => x.id === id)!;
    assert.equal(r('exp').sensitive, true, 'a U.S. person question is citizenship');
    for (const id of ['exp', 'trust', 'rec']) { assert.notEqual(r(id).source, 'model', id); assert.ok(!asked.join().includes(r(id).label.slice(0, 20)), `${id} never reaches the model`); }
  } finally { srv.close(); db.close(); rmSync(dir, {recursive: true, force: true}); }
});

test('Rules from your facts: start within N days, this employer before, full-time excluding internships, government work', () => {
  const dir = mkdtempSync(join(tmpdir(), 'facts24-')), db = database(join(dir, 'd.sqlite')), store = new Store(db);
  try {
    const yn = ['Yes', 'No'];
    const rows = resolve(store, [
      {id: 's', label: 'Are you able to start working within 30-60 days of applying? (If you are close to completing your degree and can start within 60 days we can accommodate)', type: 'select', options: yn},
      {id: 'n', label: 'Have you worked for NetBrain previously?', type: 'select', options: yn},
      {id: 'p', label: 'Have you worked with Python before?', type: 'select', options: yn},
      {id: 'f', label: 'Have you worked as a full-time software engineer in a professional setting (excluding internships)?', type: 'select', options: yn},
      {id: 'g', label: 'In the past 5 years, have you been employed by any government body (federal, state/provincial, or local) in the U.S. or Canada?', type: 'select', options: yn}] as any, {company: 'NetBrain'});
    const r = (id: string) => rows.find(x => x.id === id)!;
    assert.deepEqual([r('s').slot, r('s').value, r('s').status], ['start_within', 'Yes', 'confirm'], 'a start question, not a degree one; yours to OK');
    assert.equal(r('n').value, 'No');
    assert.notEqual(r('p').slot, 'previously_employed', 'a skill question is not about this employer');
    assert.deepEqual([r('f').value, r('g').value], ['No', 'No']);
  } finally { db.close(); rmSync(dir, {recursive: true, force: true}); }
});

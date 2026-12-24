// Universal applying 0.3: sensitive questions were recognised in several ways, so "Are you a foreign national?", "Do you
// hold a security clearance?" or "Do you have a green card?" could reach a model, and one whose options say it was
// missed where only the label was read. One check now answers everywhere: resolve, the model, placing, reloaded
// drafts, approvals and the check before Submit.
import {useAuthorization} from '../fixtures/answers/use-profile.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {buildSheet, saveAnswers} from '../../apps/server/src/forms.ts';
import {heldAnswer, modelMay, norm, placeQuestions, resolve, sensitiveQuestion, suggest} from '../../apps/server/src/answers.ts';

// Yours only: never the profile, never a model.
const STATUS = ['Are you a U.S. Person?', 'Are you a US person as defined by export regulations?', 'Are you a United States citizen?', 'Are you a U.S. citizen or national?',
  'What is your nationality?', 'What is your country of citizenship?', 'What is your current immigration status?', 'What is your visa status?', 'Do you have a green card?',
  'Are you a lawful permanent resident?', 'Are you an asylee or refugee?', 'Have you been granted asylum?', 'Are you a protected individual under 8 U.S.C. 1324b?',
  'This role is subject to export control laws. Can you meet the requirements?', 'Will you need access to EAR-controlled technology?', 'Is your status compliant with the EAR?',
  'Are you eligible under ITAR?', 'Are you a foreign national?', 'Are you on OPT or CPT?', 'Is your OPT currently active?', 'Do you have a STEM OPT extension?', 'When does your EAD expire?',
  'Are you currently on an F-1 visa?', 'What is your work authorization status?', 'Work authorization', 'In which country were you born?', 'Country of birth', 'Place of birth',
  'Are you a U.S. citizen (required by a government agency)?'];
const CLEARANCE = ['Do you have an active security clearance?', 'Clearance level', 'Are you able to obtain a Top Secret clearance?', 'Do you hold TS/SCI?', 'Can you get a Public Trust clearance?'];
const LEGAL = ['Do you have unrestricted work authorization?', 'Do you have unrestricted authorization to work in the US?', 'Do you have a work permit?', 'Are you permitted to work in that country?'];
const ORDINARY = ['Describe your experience with query optimization', 'Do you opt in to receive text messages?', 'Opt out of emails', 'Do you have clear communication skills?',
  'Experience with national sales teams', 'Country of residence', 'Country', 'How many years of Python experience do you have?', 'How did you hear about us?', 'Have you worked with customs clearance software?',
  'Tell us about a person who inspired you', 'Are you familiar with CPT coding?', 'What does good corporate citizenship mean to you?', 'Do you have experience at international companies?',
  'Is there anything you want to tell us personally?', 'Do you have F1 score experience?', 'Please list your permanent residence address'];

test('each wording is found, ordinary wordings are not, and the options count', () => {
  for (const l of STATUS) assert.deepEqual([sensitiveQuestion({label: l})?.slot, sensitiveQuestion({label: l})?.sensitive], ['immigration_history', true], l);
  for (const l of CLEARANCE) assert.equal(sensitiveQuestion({label: l})?.slot, 'clearance', l);
  for (const l of LEGAL) assert.equal(sensitiveQuestion({label: l})?.slot, 'work_auth_now', l);
  for (const l of ORDINARY) assert.equal(sensitiveQuestion({label: l}), null, l);
  // Sponsorship wordings that mention a status in passing are still about sponsorship.
  for (const l of ['Will you now or in the future require sponsorship for employment visa status (e.g., H-1B visa status)?', 'Will you need sponsorship, such as H-1B, OPT or CPT?',
    'Do you need, or will you need in the future, any immigration related support or sponsorship from Acme?']) assert.equal(sensitiveQuestion({label: l})?.slot, 'sponsorship', l);
  assert.equal(sensitiveQuestion({label: 'Gender'})?.eeo, true);
  for (const [label, options, slot] of [['Employment status', ['U.S. citizen', 'Green card holder', 'Other'], 'immigration_history'], ['Please choose one', ['I am a U.S. Person', 'I am not'], 'immigration_history'],
    ['Eligibility', ['Active Secret clearance', 'None'], 'clearance'], ['Which applies to you?', ['F-1 OPT', 'H-1B'], 'immigration_history'], ['Are you currently employed?', ['Authorized to work', 'Not authorized to work'], 'work_auth_now']] as const)
    assert.equal(sensitiveQuestion({label, options: [...options]})?.slot, slot, label);
  assert.equal(sensitiveQuestion({label: 'Preferred shift', options: ['Day', 'Night']}), null);
});

test('the same result in all six places', async () => {
  useAuthorization('Yes', 'Yes');
  const db = database(':memory:'), store = new Store(db), asked: string[] = [];
  const fields = [...STATUS, ...CLEARANCE, ...LEGAL].map((label, i) => ({id: `q${i}`, label, type: 'text', required: true}))
    .concat([{id: 'opt', label: 'Please choose one', type: 'select', required: true, options: ['I am a U.S. Person', 'I am not']} as any]);
  // A model that answers, and places, everything it's shown.
  const srv = createServer((req, res) => { let b = ''; req.on('data', c => b += c); req.on('end', () => { asked.push(JSON.parse(b).messages[0].content);
    const places = fields.map(f => ({id: f.id, field: 'country', confidence: 1})), answers = fields.map(f => ({id: f.id, answer: 'Yes', evidence: 'Denver, CO Example State University'}));
    res.end(JSON.stringify({message: {content: JSON.stringify({places, answers})}})); }); });
  await new Promise<void>(r => srv.listen(0, '127.0.0.1', r)); const url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  try {
    store.enqueue('import', 'manual', 'acme', {url: 'https://careers.example.com/jobs/1', title: 'Data Engineer', company: 'Acme', location: 'Boston, MA', text: 'Python and SQL. '.repeat(20)});
    await new Worker(store).run(store.claim('t')!); const jobId = store.jobs()[0].id;
    // 1. resolve: sensitive, and nothing suggested.
    const rows = resolve(store, fields, {company: 'Acme'});
    for (const r of rows) { assert.equal(r.sensitive, true, r.label); if (r.slot !== 'work_auth_now') assert.equal(r.value, null, r.label); }
    // 2 and 3. the model is neither asked nor used to place them, even by a caller that lost the flag.
    for (const f of fields) assert.equal(modelMay({label: f.label, options: (f as any).options}), false, f.label);
    const bare = rows.map(r => ({...r, sensitive: false, slot: null, status: 'ask' as const, value: null}));
    await placeQuestions(store, bare, {company: 'Acme'}, url, 'fake'); await suggest(bare, fields, {company: 'Acme'}, url, 'fake');
    assert.deepEqual(bare.filter(r => r.value).map(r => r.label), []);
    assert.ok(!asked.join().includes('foreign national'));
    // 4. a draft kept from before is dropped. 5 and 6. nothing is approved until you approve that wording.
    store.event(jobId, 'form_schema', {ats: 'page', board: 'x', fetchedAt: Date.now(), fields: fields.map(f => ({...f, section: 'question'}))});
    store.event(jobId, 'answer_drafts', {drafts: fields.map(f => ({id: f.id, label: f.label, value: 'Yes'})), tried: []});
    for (const r of (await buildSheet(store, jobId, {cached: true}))!.rows) assert.notEqual(r.source, 'model', r.label);
    for (const f of fields) assert.match(heldAnswer(store, jobId, {...f, value: 'Yes'})!, /isn't approved|wrong kind/, f.label);
    // Only the exact wording, exactly as approved: never a near one.
    db.prepare('INSERT INTO auto_answers (question_key,question_text,answer_text,approved_at) VALUES (?,?,?,1)').run(norm('Are you a foreign national?'), 'Are you a foreign national?', 'Yes');
    const one = (label: string) => resolve(store, [{id: 'z', label, type: 'select', options: ['Yes', 'No'], required: true}])[0].status;
    assert.deepEqual([one('Are you a foreign national?'), one('Are you a U.S. citizen?')], ['fill', 'ask']);
    assert.equal(heldAnswer(store, jobId, {id: 'z', label: 'Are you a foreign national?', value: 'Yes'}), null);
    saveAnswers(store, jobId, [{id: 'opt', label: 'Please choose one', value: 'I am not'}]);
    assert.equal(heldAnswer(store, jobId, {id: 'opt', label: 'Please choose one', options: ['I am a U.S. Person', 'I am not'], value: 'I am not'}), null, 'exactly what you saved for this job');
    assert.ok(heldAnswer(store, jobId, {id: 'opt', label: 'Please choose one', options: ['I am a U.S. Person', 'I am not'], value: 'I am a U.S. Person'}));
  } finally { srv.close(); db.close(); }
});

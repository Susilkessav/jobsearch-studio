// Universal applying 0.1: "Are you authorized … without company sponsorship?" was filled from a saved "Yes" though the
// profile says sponsorship is needed later (one employer, Bluesight). The exact saved answer was used before the
// "without sponsorship" check, and answerConflict skipped reversed wording. Every source is now checked when it's used:
// saved answer, job answer, standing approval, answer sheet and the check before Submit. Nothing is ever flipped.
import {sample, useAuthorization} from '../fixtures/answers/use-profile.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import {autoRoutes} from '../../apps/server/src/auto.ts';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {createApp} from '../../apps/server/src/api.ts';
import {extensionToken} from '../../apps/server/src/extension.ts';
import {buildSheet} from '../../apps/server/src/forms.ts';
import {allowConflict, answerConflict, approvalKey, norm, resolve} from '../../apps/server/src/answers.ts';

const YN = ['Yes', 'No'];
const RAMP = 'Are you authorized to work in the U.S. without company sponsorship?';
const BLUESIGHT = 'Are you eligible to work in the US without Visa sponsorship?';
const q = (label: string, options?: string[]) => ({id: 'q', label, type: options ? 'select' : 'text', required: true, ...(options ? {options} : {})});
const open = () => { const db = database(':memory:'), store = new Store(db);
  return {db, store, save: (label: string, a: string) => db.prepare("INSERT INTO profile_answers (id,question_key,question_text,answer_text,source,confirmed,updated_at) VALUES (?,?,?,?,'user',1,1)").run(label, norm(label), label, a),
    allow: (label: string, a: string) => db.prepare('INSERT INTO auto_answers (question_key,question_text,answer_text,approved_at) VALUES (?,?,?,1)').run(approvalKey(label), label, a)}; };

test('a saved and a standing "Yes" never fill "without sponsorship" when the profile needs it', () => {
  useAuthorization('Yes', 'Yes');
  for (const label of [RAMP, BLUESIGHT]) {
    const {db, store, save, allow} = open();
    try {
      save(label, 'Yes');
      let r = resolve(store, [q(label, YN)])[0];
      assert.deepEqual([r.status, r.value], ['ask', null], `saved: ${label}`);
      allow(label, 'Yes');
      r = resolve(store, [q(label, YN)])[0];
      assert.deepEqual([r.status, r.value], ['ask', null], `standing: ${label}`);
    } finally { db.close(); }
  }
});

test('no one needing sponsorship: the same wordings and approvals fill', () => {
  useAuthorization('Yes', 'No');
  for (const label of [RAMP, BLUESIGHT]) {
    const {db, store, save, allow} = open();
    try {
      save(label, 'Yes'); allow(label, 'Yes');
      const r = resolve(store, [q(label, YN)])[0];
      assert.deepEqual([r.status, r.value], ['fill', 'Yes'], label);
    } finally { db.close(); }
  }
});

test('answerConflict: both directions, now vs later, combined questions, and what it can\'t compare', () => {
  const who = (a: string, s: string) => { const p = sample(); Object.assign(p.workAuthorization, {authorizedNow: a, sponsorshipNowOrFuture: s}); return p; };
  const needs = who('Yes', 'Yes'), none = who('Yes', 'No'), notYet = who('No', 'Yes');
  const bad = (p: any, l: string, a: string) => assert.ok(answerConflict(l, a, p), `should ask: ${l} = ${a}`);
  const ok = (p: any, l: string, a: string) => assert.equal(answerConflict(l, a, p), null, `should pass: ${l} = ${a}`);
  // "Authorized without sponsorship" means today or later: either answer asks while sponsorship is needed later.
  for (const l of [RAMP, BLUESIGHT, 'Can you work in the United States without employer sponsorship?', 'Are you legally authorized to work in the U.S. without restriction?',
    'Do you have unrestricted authorization to work in the US?', 'Are you authorized to work in the US for any employer?']) {
    bad(needs, l, 'Yes'); bad(needs, l, 'No'); ok(none, l, 'Yes'); bad(none, l, 'No'); bad(notYet, l, 'Yes');
  }
  // Naming the future settles it.
  const later = 'Are you authorized to work in the U.S. without sponsorship now or in the future?';
  bad(needs, later, 'Yes'); ok(needs, later, 'No'); ok(none, later, 'Yes'); bad(none, later, 'No');
  // Needing it: the ordinary direction.
  for (const l of ['Will you now or in the future require sponsorship?', 'Will you require visa sponsorship in the future?', 'Will you require sponsorship to work in the US?',
    'Will you now, or will you in the future, require sponsorship for employment visa status (including but not limited to H-1B)?']) {
    ok(needs, l, 'Yes'); bad(needs, l, 'No'); ok(none, l, 'No'); bad(none, l, 'Yes');
  }
  for (const a of ['Yes', 'No']) ok(needs, 'Do you currently require sponsorship?', a); // the profile doesn't say about today
  ok(none, 'Do you currently require sponsorship?', 'No'); bad(none, 'Do you currently require sponsorship?', 'Yes');
  // "Do you not require": "No" can mean either, so it asks while sponsorship is needed.
  for (const l of ['Do you not require sponsorship?', "You don't need sponsorship now or in the future, correct?"]) {
    bad(needs, l, 'Yes'); bad(needs, l, 'No'); ok(none, l, 'Yes'); bad(none, l, 'No');
  }
  // Two questions, one answer.
  for (const l of ['Are you authorized to work in the US and will you require sponsorship?', 'Are you legally authorized to work in the US? If so, will you need sponsorship?',
    'Are you authorized to work in the US, or do you need sponsorship?', 'Are you authorized to work in the US with or without sponsorship?'])
    for (const p of [needs, none]) for (const a of ['Yes', 'No']) bad(p, l, a);
  // An answer that says it in words is checked by its words, whichever way the question is put.
  const opts = [RAMP, 'Will you require sponsorship?'];
  for (const l of opts) {
    bad(needs, l, 'No, I do not require sponsorship'); bad(needs, l, 'Yes, I can work without sponsorship'); bad(needs, l, 'I am a U.S. citizen');
    ok(needs, l, 'I will require sponsorship'); ok(none, l, 'I do not require sponsorship'); bad(none, l, 'I will require sponsorship');
    bad(needs, l, "I don't need sponsorship now, but I will later");
  }
  // Today's authorization, and another country the profile says nothing about.
  ok(needs, 'Are you legally authorized to work in the United States?', 'Yes'); bad(needs, 'Are you legally authorized to work in the United States?', 'No');
  ok(needs, 'Are you NOT authorized to work in the US?', 'No'); bad(needs, 'Are you NOT authorized to work in the US?', 'Yes');
  ok(needs, 'Will you require sponsorship to work in Canada?', 'No');
});

test('an answer saved for one job, or on its answer sheet, is checked too', async () => {
  useAuthorization('Yes', 'Yes');
  const {db, store} = open(); const app = await createApp(store);
  try {
    store.enqueue('import', 'manual', 'acme', {url: 'https://careers.example.com/jobs/1', title: 'Data Engineer', company: 'Acme', location: 'Boston, MA', text: 'Python and SQL. '.repeat(20)});
    await new Worker(store).run(store.claim('t')!); const jobId = store.jobs()[0].id;
    const fields = [q(RAMP, YN), {...q('Will you now or in the future require sponsorship?', YN), id: 'ok'}];
    store.event(jobId, 'form_schema', {ats: 'page', board: 'x', fetchedAt: Date.now(), fields: fields.map(f => ({...f, section: 'question'}))});
    const put = db.prepare('INSERT INTO job_answers (job_id,field_id,label,value,updated_at) VALUES (?,?,?,?,1)');
    put.run(jobId, 'q', RAMP, 'Yes'); put.run(jobId, 'ok', fields[1].label, 'Yes');
    const page = async () => (await app.inject({method: 'POST', url: '/api/v1/extension/resolve', headers: {host: '127.0.0.1:4328', origin: 'chrome-extension://abc', 'x-studio-token': extensionToken()}, payload: {jobId, auto: true, fields}})).json().fields;
    const sheet = async () => (await buildSheet(store, jobId, {cached: true}))!.rows;
    for (const rows of [await page(), await sheet()]) {
      assert.deepEqual([rows[0].status, rows[0].value], ['ask', null], 'the conflicting job answer is not used');
      assert.deepEqual([rows[1].status, rows[1].value], ['fill', 'Yes'], 'one that agrees still fills');
    }
  } finally { await app.close(); db.close(); }
});

test('now, later and no time given are different approvals; another wording of the same one still fills', () => {
  useAuthorization('Yes', 'Yes');
  const {db, store, allow} = open(), one = (l: string) => resolve(store, [q(l, YN)])[0];
  try {
    const keys = ['Do you currently require sponsorship?', 'Will you require sponsorship?', 'Will you require sponsorship in the future?', 'Will you now or in the future require sponsorship?'].map(approvalKey);
    assert.equal(new Set(keys).size, 4, keys.join());
    for (const l of [RAMP, 'Will you require sponsorship to work in Canada?', 'Are you NOT authorized to work in the US?']) assert.equal(approvalKey(l), norm(l), `only its own wording: ${l}`);
    allow('Will you require sponsorship?', 'Yes');
    assert.notEqual(one('Do you currently require sponsorship?').status, 'fill');
    assert.equal(one('Do you currently require sponsorship?').value, null, 'the profile says nothing about today, so nothing is suggested');
    assert.deepEqual([one('Do you need visa sponsorship?').status, one('Do you need visa sponsorship?').value], ['fill', 'Yes']);
    // Approved before that under the old key ("now" also held wordings with no time): its own meaning is what counts.
    db.prepare("UPDATE auto_answers SET question_key='sponsorship:now'").run();
    assert.equal(one('Do you need visa sponsorship?').status, 'fill');
    assert.notEqual(one('Do you currently require sponsorship?').status, 'fill');
  } finally { db.close(); }
});

test('an OK covers one job, question and value; saving an answer is never that OK, and the side panel can\'t give it', async () => {
  useAuthorization('Yes', 'Yes');
  const {db, store, allow} = open(); const app = await createApp(store);
  try {
    const add = async (n: string) => { store.enqueue('import', 'manual', n, {url: `https://careers.example.com/jobs/${n}`, title: 'Data Engineer', company: n, location: 'Boston, MA', text: 'Python and SQL. '.repeat(20)});
      await new Worker(store).run(store.claim('t')!); return store.jobs().find(j => j.company === n)!.id; };
    const [a, b] = [await add('Acme'), await add('Beta')], host = {host: '127.0.0.1:4328'}, ext = {...host, origin: 'chrome-extension://abc', 'x-studio-token': extensionToken()};
    const field = q(RAMP, YN);
    for (const jobId of [a, b]) store.event(jobId, 'form_schema', {ats: 'page', board: 'x', fetchedAt: Date.now(), fields: [{...field, section: 'question'}]});
    const put = (jobId: string, value: string) => app.inject({method: 'PUT', url: `/api/v1/jobs/${jobId}/answers`, headers: host, payload: {answers: [{id: 'q', label: RAMP, value}]}});
    const sheet = async (jobId: string) => { const r = (await buildSheet(store, jobId, {cached: true}))!.rows[0]; return [r.status, r.value, r.held ?? null]; };
    await put(a, 'No'); await put(b, 'No');
    assert.deepEqual(await sheet(a), ['ask', null, 'No'], 'saved, and shown for your OK');
    const ok = (jobId: string, headers: object, value = 'No') => app.inject({method: 'POST', url: `/api/v1/jobs/${jobId}/answers/conflict-ok`, headers: headers as any, payload: {label: RAMP, value}});
    assert.equal((await ok(a, ext)).statusCode, 403);
    assert.equal((await ok('no-such-job', host)).statusCode, 404);
    assert.equal((await ok(a, host)).statusCode, 200);
    assert.deepEqual([await sheet(a), await sheet(b)], [['fill', 'No', null], ['ask', null, 'No']], 'only that job');
    assert.ok(!(db.prepare("SELECT details_json d FROM job_events WHERE kind='conflict_ok'").get() as any).d.includes('No"'), 'the value is kept only as a hash');
    await put(a, 'Yes');
    assert.deepEqual(await sheet(a), ['ask', null, 'Yes'], 'only that value');
    // On the page: the same wording only (an id alone isn't enough for a sensitive question), and it beats a standing approval.
    const page = async (f: object, jobId = a) => { const r = (await app.inject({method: 'POST', url: '/api/v1/extension/resolve', headers: ext, payload: {jobId, auto: true, fields: [f]}})).json().fields[0]; return [r.status, r.value]; };
    await put(a, 'No');
    assert.deepEqual(await page(field), ['fill', 'No']);
    const plain = q('Do you currently need company sponsorship to work in the U.S.?', YN), saved = db.prepare("UPDATE job_answers SET label=?, value=? WHERE job_id=?");
    saved.run('Are you authorized to work in Canada?', 'Yes', b);
    assert.deepEqual(await page(q('Are you authorized to work in Canada? (Required)', YN), b), ['fill', 'Yes']);
    assert.notEqual((await page(q('Are you authorized to work in Germany?', YN), b))[0], 'fill', 'the same id and most of the words, another question');
    saved.run(plain.label, 'No', b);
    allow(plain.label, 'Yes');
    assert.deepEqual(await page(plain, b), ['fill', 'No'], 'your answer for this job comes first');
  } finally { await app.close(); db.close(); }
});

test('"that country" is never taken to be the US; a job abroad isn\'t either', () => {
  useAuthorization('Yes', 'Yes');
  const {db, store, save, allow} = open();
  try {
    const that = 'Are you legally authorized to work in the country where this job is located?', plain = 'Are you legally authorized to work?';
    for (const l of [that, plain, 'Are you authorized to work in India?']) { save(l, 'Yes'); }
    allow(that, 'Yes'); allow(plain, 'Yes');
    const one = (l: string, location?: string) => resolve(store, [q(l, YN)], {location})[0];
    assert.deepEqual([one(that).status, one(that).value], ['ask', null]);
    assert.equal(one('Will you require sponsorship to work in that location?').value, null);
    assert.deepEqual([one(plain).status, one(plain, 'Boston, MA').status, one(plain, 'Bengaluru, India').status], ['fill', 'fill', 'ask']);
    assert.notEqual(one('Are you authorized to work in India?').status, 'fill', 'the US approval doesn\'t cover India');
    assert.equal(one('Are you authorized to work in Germany?').value, null, 'nothing known: asked');
    assert.equal(one('Are you authorized to work in New Mexico?').status, 'fill', 'a US state');
  } finally { db.close(); }
});

test('a status that can\'t be true while needing sponsorship asks; another country\'s isn\'t compared', () => {
  const p = (need: string) => { const x = sample(); Object.assign(x.workAuthorization, {authorizedNow: 'Yes', sponsorshipNowOrFuture: need}); return x; };
  for (const [l, a] of [['Are you a U.S. citizen?', 'Yes'], ['Are you a U.S. Person?', 'Yes, I am'], ['Are you a lawful permanent resident?', 'Yes'], ['Are you a foreign national?', 'No'],
    ['What is your citizenship status?', 'U.S. citizen'], ['Are you a U.S. citizen or otherwise authorized to work in the US?', 'Yes']]) {
    assert.ok(answerConflict(l, a, p('Yes')), `${l} = ${a}`);
    assert.equal(answerConflict(l, a, p('No')), null, `${l} = ${a}`);
  }
  for (const [l, a] of [['Are you a U.S. citizen?', 'No'], ['Are you not a U.S. citizen?', 'Yes'], ['Are you a citizen of India?', 'Yes'], ['What is your citizenship?', 'Indian citizen'], ['Are you a foreign national?', 'Yes'], ['Do you hold dual citizenship?', 'Yes']])
    assert.equal(answerConflict(l, a, p('Yes')), null, `${l} = ${a}`);
});

test('the check before Submit holds a conflicting answer, even an approved one, and never shows or stores its value', async () => {
  useAuthorization('Yes', 'Yes');
  const {db, store, allow, save} = open(), now = Date.now(), app = Fastify(); autoRoutes(app, store, () => now, () => 'key');
  try {
    const url = 'https://job-boards.greenhouse.io/acme/jobs/1', ext = {origin: 'chrome-extension://abc', 'content-type': 'application/json'};
    store.enqueue('import', 'manual', 'acme', {url, title: 'Data Engineer', company: 'Acme', location: 'Boston, MA', text: 'Python'});
    await new Worker(store).run(store.claim('t')!); const jobId = store.jobs()[0].id, sha = 'a'.repeat(64);
    db.prepare("INSERT INTO artifacts (id,job_id,pdf_sha256,tex_sha256,facts_sha256,author,gates_json,path,created_at,approved_at) VALUES ('a',?,?,'t','f','manual','{}','x',1,1)").run(jobId, sha);
    await app.inject({method: 'PUT', url: '/api/v1/auto/settings', payload: {mode: 'trial'}});
    await app.inject({method: 'POST', url: `/api/v1/jobs/${jobId}/auto`, payload: {action: 'schedule'}});
    await app.inject({method: 'POST', url: '/api/v1/auto/next', headers: ext, payload: {}});
    let n = 0;
    const ready = async (...fields: object[]) => { const attempt = `f${++n}`, jobVersionId = (db.prepare('SELECT id FROM job_versions WHERE job_id=?').get(jobId) as {id: string}).id;
      store.event(jobId, 'autofill', {attempt, url, jobVersionId, uploadedSha: sha});
      return (await app.inject({method: 'POST', url: `/api/v1/auto/${jobId}/ready`, headers: ext, payload: {url, formUrl: url, fresh: true, attempt, formKey: '1'.repeat(64), requiredOpen: 0, needsYou: 0, failed: 0, captcha: false, uploadsVerified: true, fields}})).json(); };
    const f = (label: string, value: string, options?: string[]) => ({id: label, label, value, ...(options ? {options} : {})});
    save(RAMP, 'Yes'); allow(RAMP, 'Yes');
    let r = await ready(f(RAMP, 'Yes'));
    assert.equal(r.reviewAvailable, undefined); assert.match(r.why.join(), /without company sponsorship\?" doesn't match your profile, or can be read two ways/);
    allowConflict(store, jobId, RAMP, 'Yes');
    assert.equal((await ready(f(RAMP, 'Yes'))).reviewAvailable, true, 'your OK for this job, question and value');
    assert.equal((await ready(f(RAMP, 'Yes, and more'))).reviewAvailable, undefined, 'not another value');
    // Sensitive only by its options, and an approved one: the packet keeps no value and no options.
    const person = ['I am a U.S. Person', 'I am not a U.S. Person'];
    r = await ready(f('Please choose one', 'I am not a U.S. Person', person));
    assert.match(r.why.join(), /isn't approved/); assert.ok(!r.why.join().includes('I am not a'), 'the reason never holds the value');
    db.prepare('INSERT INTO job_answers (job_id,field_id,label,value,updated_at) VALUES (?,?,?,?,1)').run(jobId, 'p', 'Please choose one', 'I am not a U.S. Person');
    assert.equal((await ready(f('Please choose one', 'I am not a U.S. Person', person), f('Favorite color', 'Blue'))).reviewAvailable, true);
    assert.deepEqual(JSON.parse((db.prepare('SELECT packet_json p FROM auto_packet_reviews').get() as any).p).answers.map((a: any) => [Object.keys(a).sort().join(), a.value]),
      [['id,label,value', null], ['id,label,value', 'Blue']]);
  } finally { await app.close(); db.close(); }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import Fastify from 'fastify';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {createApp} from '../../apps/server/src/api.ts';
import {weekly, funnel} from '../../apps/server/src/insights.ts';
import {tracking, parseOutreach, normalizeQuestion, addBusinessDays} from '../../apps/server/src/tracking.ts';

test('helpers: business days, question keys, outreach parsing', () => {
  const fri = new Date(2026, 10, 6, 12).getTime(); // Fri 2026
  assert.equal(new Date(addBusinessDays(fri, 5)).getDay(), 5);          // next Friday
  assert.equal(new Date(addBusinessDays(fri, 1)).getDate(), 9);         // Monday, weekend skipped
  assert.equal(normalizeQuestion('  Are you authorized to work in the U.S.? '), normalizeQuestion('are you AUTHORIZED to work in the u s'));
  const o = parseOutreach('# X\n\nTo: recruiting@x.com (attach the PDF)\n\n## Hiring manager email\n\nSubject: Hello\n\nHi,\nBody.\n\n## Referral note\n\nRefer me?\n');
  assert.deepEqual(o, {to: 'recruiting@x.com', subject: 'Hello', email: 'Hi,\nBody.', referral: 'Refer me?'});
});

test('copy is not send; send schedules a follow-up; a reply cancels it; submission is recorded once', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tracking-'));
  const db = database(join(dir, 'd.sqlite')), store = new Store(db);
  const seed = await createApp(store);
  await seed.inject({method: 'POST', url: '/api/v1/imports', headers: {host: '127.0.0.1:4328', 'content-type': 'application/json', 'idempotency-key': 'seed-job-0002'}, payload: {title: 'ML Engineer', company: 'Example', location: 'Boston, MA', text: 'PyTorch.'}});
  await new Worker(store).tick(); await seed.close();
  const jobId = store.jobs()[0].id;
  let clock = new Date(2026, 10, 6, 9).getTime();
  const app = Fastify(); tracking(app, store, () => clock);
  const post = (url: string, payload: unknown = {}) => app.inject({method: 'POST', url: '/api/v1' + url, payload: payload as any});
  const pending = () => db.prepare("SELECT * FROM followups WHERE job_id=? AND state='pending'").all(jobId) as any[];
  try {
    const m = (await post(`/jobs/${jobId}/messages`, {channel: 'email', direction: 'out', body: 'Hi'})).json().id;
    assert.equal((await post(`/messages/${m}/state`, {state: 'copied'})).statusCode, 200);
    let row = db.prepare('SELECT state, sent_at FROM messages WHERE id=?').get(m) as any;
    assert.deepEqual([row.state, row.sent_at], ['copied', null], 'copying must not count as sending');
    assert.equal(pending().length, 0);
    assert.equal((await app.inject({method: 'GET', url: '/api/v1/today'})).json().unsent[0].state, 'copied');

    assert.equal((await post(`/messages/${m}/state`, {state: 'sent'})).statusCode, 200);
    assert.equal(pending().length, 1); assert.equal(pending()[0].due_at, addBusinessDays(clock, 5));
    assert.equal((await post(`/messages/${m}/state`, {state: 'copied'})).statusCode, 409, 'sent cannot go back to copied');

    clock += 86400000;
    const reply = (await post(`/jobs/${jobId}/messages`, {channel: 'email', direction: 'in', body: 'Thanks, let us talk'})).json();
    assert.equal(reply.cancelledFollowups, 1);
    const fs = db.prepare('SELECT kind, state, closed_reason FROM followups WHERE job_id=? ORDER BY created_at').all(jobId) as any[];
    assert.deepEqual(fs.map(f => [f.kind, f.state, f.closed_reason]), [['message', 'cancelled', 'reply_received'], ['reply', 'pending', null]]);
    // A client-supplied state is ignored (Fastify strips unknown fields); inbound is always "received".
    const forged = (await post(`/jobs/${jobId}/messages`, {channel: 'email', direction: 'in', state: 'sent', body: 'x'})).json().id;
    assert.equal((db.prepare('SELECT state FROM messages WHERE id=?').get(forged) as any).state, 'received');
    assert.equal((await post(`/jobs/${jobId}/submitted`, {evidence: 'user_report'})).statusCode, 200);
    assert.equal((await post(`/jobs/${jobId}/submitted`, {evidence: 'user_report'})).statusCode, 409);
    const history = async () => (await app.inject(`/api/v1/jobs/${jobId}/tracking`)).json().submission;
    const at = db.prepare("SELECT created_at FROM job_events WHERE job_id=? AND kind='submitted'").pluck().get(jobId);
    assert.deepEqual(await history(), {current: {at, say: 'You marked it submitted; no employer confirmation yet'}, earlier: []});
    const corroborate = db.prepare(`INSERT INTO mail_receipts(message_id,received_at,from_addr,subject,kind,verdict,job_id,reason,state,created_at)
      VALUES (?,?,'fixture@example.com','Application received','confirmation','completed',?,'Matched','corroborates',?)`);
    for (const mail of ['first', 'second']) corroborate.run(mail, at, jobId, at);
    assert.deepEqual(await history(), {current: {at, say: "Confirmed by the employer's email"}, earlier: []});
    // Earlier attempts remain distinct from the current outcome.
    store.event(jobId, 'submitted_earlier', {evidence: 'confirmation_page'});
    const view = await history();
    assert.equal(view.earlier.length, 1);
    assert.match(view.earlier[0].say, /Earlier submission.*confirmation page/);
    assert.equal(funnel(store).all.n, 2, 'one current and one earlier attempt; two emails are corroboration');
    assert.equal(weekly(store).weeks.at(-1)?.submitted, 2);
    assert.equal(weekly(store).total.submitted, 1, 'the source funnel counts distinct jobs');
    assert.equal((db.prepare('SELECT evidence FROM receipts WHERE job_id=?').get(jobId) as any).evidence, 'user_report');
    assert.equal((await post(`/jobs/${jobId}/status`, {status: 'rejected'})).json().cancelledFollowups, 2); // reply task + application follow-up
    assert.equal(pending().length, 0);
    const list = (await app.inject({url:'/api/v1/applications'})).json().applications;
    assert.deepEqual(list.map((row:{id:string;stage:string})=>[row.id,row.stage]), [[jobId,'rejected']]);

    await app.inject({method: 'PUT', url: '/api/v1/answers', payload: {question: 'Are you authorized to work in the U.S.?', answer: 'Yes'}});
    await app.inject({method: 'PUT', url: '/api/v1/answers', payload: {question: 'are you authorized to work in the u s', answer: 'Yes, on OPT'}});
    const answers = (await app.inject({method: 'GET', url: '/api/v1/answers'})).json().answers;
    assert.equal(answers.length, 1); assert.equal(answers[0].answer_text, 'Yes, on OPT');
  } finally { await app.close(); db.close(); rmSync(dir, {recursive: true, force: true}); }
});

test('People and the job show the same contact reminder after snoozing it', async () => {
  const db = database(':memory:'), store = new Store(db), app = await createApp(store);
  store.enqueue('import', 'manual', 'reminder-job', {title: 'Data Engineer', company: 'Example', location: 'Boston, MA', text: 'Python.'});
  await new Worker(store).run(store.claim('test')!);
  const job = store.jobs()[0].id, headers = {host: '127.0.0.1:4328'};
  const post = (url: string, payload: any) => app.inject({method: 'POST', url: '/api/v1'+url, headers, payload});
  const read = async (url: string) => (await app.inject({url: '/api/v1'+url, headers})).json();
  try {
    const {id: contactId} = (await post(`/jobs/${job}/contacts`, {name: 'Pat', relationship: 'known'})).json();
    const {id: messageId} = (await post(`/jobs/${job}/messages`, {contactId, channel: 'other', direction: 'out', body: 'Hi Pat'})).json();
    await post(`/messages/${messageId}/state`, {state: 'copied'});
    assert.equal((await read(`/people?id=${contactId}`)).people[0].followups.length, 0);
    await post(`/messages/${messageId}/state`, {state: 'sent'});
    const existing = (await read(`/people?id=${contactId}`)).people[0].followups[0];
    assert.equal(existing.message_id, messageId);
    const target = (await post(`/followups/${existing.id}`, {action: 'snooze', days: 2}));
    assert.equal(target.statusCode, 200);
    const fromPerson = (await read(`/people?id=${contactId}`)).people[0].followups[0];
    const fromJob = (await read(`/jobs/${job}/tracking`)).followups[0];
    assert.deepEqual(fromPerson, fromJob);
    assert.notEqual(fromJob.due_at, existing.due_at);
    await post(`/followups/${existing.id}`, {action: 'done'});
    assert.equal((await read(`/people?id=${contactId}`)).people[0].followups.length, 0);
  } finally { await app.close(); db.close(); }
});

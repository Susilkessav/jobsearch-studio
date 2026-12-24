// The email-receipt reader against a stubbed Gmail: shadow mode records nothing, "on" records only a clear
// confirmation, unknowns wait for your answer, each message is decided once, unrelated mail is never read, undo works.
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
import {scanMail, mailReceipts, textOf} from '../../apps/server/src/mail.ts';

const T = Date.parse('2026-11-07T15:00:00Z'), H = 3600000;
const b64 = (s: string) => Buffer.from(s).toString('base64url');

test('mail receipts: shadow, on, unknowns, once per message, unrelated mail unread, undo', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mail-'));
  const db = database(join(dir, 'd.sqlite')), store = new Store(db);
  const seed = await createApp(store);
  for (const [n, [title, company]] of [['Software Engineer I', 'Smartsheet'], ['Software Engineer, Early Career (SF)', 'Affirm'], ['Software Engineer I, Fullstack (Search)', 'Affirm'], ['ML/AI Engineer', 'Ludo Robotics']].entries())
    await seed.inject({method: 'POST', url: '/api/v1/imports', headers: {host: '127.0.0.1:4328', 'content-type': 'application/json', 'idempotency-key': `mail-seed-${n}-xxxx`}, payload: {title, company, location: 'Remote', text: 'Python. 0-2 years.'}});
  for (let i = 0; i < 4; i++) await new Worker(store).tick();
  await seed.close();
  const job = (company: string, title?: string) => store.jobs().find(j => j.company === company && (!title || j.title === title))!;
  // A Fill an hour before "now" on each job.
  for (const j of store.jobs()) { store.event(j.id, 'autofill', {attempt: 'a-' + j.id, url: 'https://example.com/apply'}); db.prepare("UPDATE job_events SET created_at=? WHERE job_id=? AND kind='autofill'").run(T - H, j.id); }

  const inbox: Record<string, {from: string; subject: string; at: number; body: string}> = {
    early: {from: 'no-reply@us.greenhouse-mail.io', subject: 'Thank you for applying to Smartsheet', at: T - 5 * 24 * H, body: 'Thanks for applying to Smartsheet.'},
    ludo: {from: 'no-reply@us.greenhouse-mail.io', subject: 'Thank you for applying to Ludo Robotics', at: T - H / 2, body: 'We have received your application for ML/AI Engineer.'},
    affirm: {from: 'no-reply@us.greenhouse-mail.io', subject: 'Thank you for applying to Affirm', at: T - H / 2, body: 'Thank you for applying to Affirm.'},
    other: {from: 'Nordstrom <nordstrom@myworkday.com>', subject: 'Nordstrom: Application Confirmation', at: T - H / 2, body: 'secret text of an unrelated email'},
    code: {from: 'no-reply@us.greenhouse-mail.io', subject: 'Security code for your application to Smartsheet', at: T - H / 2, body: 'Copy and paste this code: 48291736'},
  };
  const fullFetched: string[] = [];
  const get = async (url: string) => {
    if (url.startsWith('https://oauth2')) return {access_token: 'tok'};
    const m = /messages\/([a-z0-9]+)\?format=(\w+)/.exec(url);
    if (!m) return {messages: Object.keys(inbox).map(id => ({id}))};
    const e = inbox[m[1]], headers = [{name: 'From', value: e.from}, {name: 'Subject', value: e.subject}];
    if (m[2] === 'full') { fullFetched.push(m[1]); return {internalDate: String(e.at), payload: {mimeType: 'multipart/alternative', headers, parts: [{mimeType: 'text/plain', body: {data: b64('\n')}}, {mimeType: 'text/html', body: {data: b64(`<p>${e.body}</p>`)}}]}}; }
    return {internalDate: String(e.at), payload: {headers}};
  };
  const creds = {account: 'me@gmail.com', secret: JSON.stringify({clientId: 'c', clientSecret: 's', refreshToken: 'r'})};
  const app = Fastify(); mailReceipts(app, store);
  try {
    // Shadow mode (default): nothing recorded.
    let r = await scanMail(store, {get, creds, now: T});
    assert.deepEqual([r.scanned, r.decided], [5, 5]);
    const row = (id: string) => db.prepare('SELECT * FROM mail_receipts WHERE message_id=?').get(id) as any;
    assert.equal(row('ludo').state, 'shadow', 'would record, but shadow mode records nothing');
    assert.equal(row('early').state, 'ask'); assert.match(row('early').reason, /before you pressed Fill/);
    assert.equal(row('affirm').state, 'ask'); assert.equal(JSON.parse(row('affirm').job_ids_json).length, 2);
    assert.equal(row('other').state, 'ignored'); assert.equal(row('other').excerpt, null, 'unrelated mail keeps no text');
    assert.equal(row('code').state, 'ignored');
    assert.ok(!fullFetched.includes('other'), 'an email about an application this tool never saw is never read');
    assert.equal((db.prepare("SELECT count(*) n FROM job_events WHERE kind='submitted'").get() as any).n, 0);
    // Each message is decided once.
    r = await scanMail(store, {get, creds, now: T}); assert.equal(r.decided, 0);

    // On: a new clear confirmation records the submission, with the email as evidence.
    assert.equal((await app.inject({method: 'PUT', url: '/api/v1/mail-receipts/mode', payload: {mode: 'on'}})).json().mode, 'on');
    inbox.rejected = {from: 'no-reply@us.greenhouse-mail.io', subject: 'Thank you for applying to Smartsheet', at: T - H / 3, body: 'Thank you for applying. ' + 'Our team appreciates your time. '.repeat(60) + 'Unfortunately, we have decided to move forward with other candidates.'};
    inbox.smart = {from: 'no-reply@us.greenhouse-mail.io', subject: 'Thank you for applying to Smartsheet', at: T - H / 4, body: 'We have received your application.'};
    await scanMail(store, {get, creds, now: T});
    assert.equal(row('smart').state, 'recorded');
    assert.deepEqual([row('rejected').state, row('rejected').suggest], ['suggest', 'rejection'], 'classify the full message: a late rejection is suggested, never recorded');
    const sub = JSON.parse((db.prepare("SELECT details_json d FROM job_events WHERE kind='submitted' AND job_id=?").get(job('Smartsheet').id) as any).d);
    assert.deepEqual([sub.evidence, sub.mailId], ['email', 'smart']);

    // Your answer to the one employer question records that job; the wrong job is refused.
    assert.equal((await app.inject({method: 'POST', url: '/api/v1/mail-receipts/affirm/answer', payload: {jobId: job('Ludo Robotics').id}})).statusCode, 422);
    const fullstack = job('Affirm', 'Software Engineer I, Fullstack (Search)').id;
    assert.equal((await app.inject({method: 'POST', url: '/api/v1/mail-receipts/affirm/answer', payload: {jobId: fullstack}})).json().ok, true);
    assert.equal(row('affirm').state, 'answered');
    assert.ok(db.prepare("SELECT 1 FROM job_events WHERE kind='submitted' AND job_id=?").get(fullstack));
    // "Not a confirmation" dismisses the early one employer email.
    await app.inject({method: 'POST', url: '/api/v1/mail-receipts/early/answer', payload: {jobId: null}});
    assert.equal(row('early').state, 'dismissed');
    const listed = (await app.inject({method: 'GET', url: '/api/v1/mail-receipts'})).json();
    assert.equal(listed.mode, 'on'); assert.ok(listed.rows.every((x: any) => x.state !== 'ignored'));

    // Undo: the one employer receipt goes, its follow-up is cancelled, history keeps a line.
    const sid = job('Smartsheet').id;
    assert.equal((await app.inject({method: 'POST', url: `/api/v1/jobs/${sid}/submitted/undo`, payload: {}})).json().ok, true);
    assert.equal(db.prepare("SELECT 1 FROM job_events WHERE kind='submitted' AND job_id=?").get(sid), undefined);
    assert.ok(db.prepare("SELECT 1 FROM job_events WHERE kind='submission_undone' AND job_id=?").get(sid));
    assert.equal((db.prepare("SELECT count(*) n FROM followups WHERE job_id=? AND state='pending'").get(sid) as any).n, 0);
    assert.equal(row('smart').state, 'undone');

    await app.inject({method: 'POST', url: `/api/v1/jobs/${fullstack}/submitted/undo`, payload: {}});
    assert.equal(row('affirm').state, 'undone', 'undo also clears a manually confirmed email');

    // Gmail not connected: one clear message, nothing thrown.
    inbox.late = {...inbox.ludo}; const off = await scanMail(store, {get, creds: null, now: T});
    assert.equal(off.error, 'not connected');
    assert.match((await app.inject({method: 'GET', url: '/api/v1/mail-receipts'})).json().error, /npm run gmail:connect/);
  } finally { await app.close(); db.close(); rmSync(dir, {recursive: true, force: true}); }
});

test('mail text: an empty plain part falls back to the HTML', () => {
  assert.equal(textOf({mimeType: 'multipart/alternative', parts: [{mimeType: 'text/plain', body: {data: b64('\n')}}, {mimeType: 'text/html', body: {data: b64('<p>Thank you&nbsp;for applying</p>')}}]}), 'Thank you for applying');
});

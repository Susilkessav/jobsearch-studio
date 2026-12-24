// The submission tracker ("track it without me clicking I submitted"): LinkedIn showing you applied to
// the job you have open, a confirmation page in a tab Studio filled (an ad's job filled on the employer's form), and
// LinkedIn's "application sent" email with no Fill in Studio each record the job; an email kept unread is read again.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {createApp} from '../../apps/server/src/api.ts';
import {extensionToken} from '../../apps/server/src/extension.ts';
import {scanMail} from '../../apps/server/src/mail.ts';
import {kindOf} from '../../apps/server/src/receipts.ts';

const b64 = (s: string) => Buffer.from(s).toString('base64url');
test('submissions are recorded from LinkedIn, the filled tab and email, with no click', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tracker-')), store = new Store(database(join(dir, 'd.sqlite'))), db = store.db;
  const add = async (title: string, company: string, url: string) => {
    store.enqueue('import', 'manual', url, {title, company, location: 'United States', text: 'Python and SQL.', url});
    await new Worker(store).run(store.claim('t')!); return store.jobs().find(j => j.url === url)!.id;
  };
  const easy = await add('Data Engineer', 'Haystack', 'https://www.linkedin.com/jobs/view/data-engineer-at-haystack-4447000111');
  const ad = await add('Software Engineer', 'Flint', 'https://www.linkedin.com/jobs/view/software-engineer-at-flint-4447000222');
  const mailed = await add('Forward Deployed Engineer', 'Dex', 'https://www.linkedin.com/jobs/view/forward-deployed-engineer-at-dex-4447000333');
  const old = await add('Software Engineer II', 'Relativity Space', 'https://www.relativityspace.com/careers/8959063002');
  const submitted = (id: string) => db.prepare("SELECT json_extract(details_json,'$.evidence') e FROM job_events WHERE job_id=? AND kind='submitted'").get(id) as any;
  const app = await createApp(store);
  const headers = {host: '127.0.0.1:4328', origin: 'chrome-extension://x', 'x-studio-token': extensionToken()};
  const post = (url: string, payload: object) => app.inject({method: 'POST', url, payload, headers});
  try {
    // 1. LinkedIn shows "Applied" on the job you have open.
    let r = (await post('/api/v1/extension/linkedin-applied', {linkedinJobId: '4447000111', text: 'Applied 2 minutes ago'})).json();
    assert.equal(r.recorded, true, JSON.stringify(r)); assert.equal(submitted(easy)?.e, 'confirmation_page');
    assert.equal((await post('/api/v1/extension/linkedin-applied', {linkedinJobId: '4447000111', text: 'Applied 3 minutes ago'})).json().already, true);
    assert.equal((await post('/api/v1/extension/linkedin-applied', {linkedinJobId: '999999999', text: 'Applied 1 day ago'})).json().recorded, false);

    // 2. An ad's job filled on the employer's form: the tab's confirmation page (its own address) records it.
    const form = 'https://jobs.ashbyhq.com/flint/0f65ed4b-2de8-4603-8295-8c2ea0000000';
    store.event(ad, 'employer_link', {url: form});
    store.event(ad, 'autofill', {attempt: 'att-1', url: `${form}/application`, summary: {filled: 9}});
    r = await post(`/api/v1/jobs/${ad}/submitted`, {evidence: 'confirmation_page', attempt: 'att-1', url: `${form}/application`,
      text: 'Application submitted! Thanks for your interest in Flint.'});
    assert.equal(r.statusCode, 200, r.body); assert.equal(submitted(ad)?.e, 'confirmation_page');

    // 3. LinkedIn's email after Easy Apply, no Fill anywhere; and an employer's receipt kept unread before is read again.
    assert.equal(kindOf({subject: 'Jane, your application was sent to Dex', excerpt: ''}), 'confirmation');
    const T = Date.now();
    db.prepare("INSERT INTO mail_receipts (message_id,received_at,from_addr,subject,excerpt,kind,verdict,job_id,job_ids_json,reason,state,created_at) VALUES ('old1',?,?,?,NULL,NULL,'ignored',NULL,'[]','no open application for this employer','ignored',?)")
      .run(T - 3 * 86400000, 'no-reply@us.greenhouse-mail.io', 'Thank you for applying to Relativity Space', T - 3 * 86400000);
    // One kept unread that the search no longer returns: it keeps its row (B5: it was deleted up front and lost).
    db.prepare("INSERT INTO mail_receipts (message_id,received_at,from_addr,subject,excerpt,kind,verdict,job_id,job_ids_json,reason,state,created_at) VALUES ('gone1',?,?,?,NULL,NULL,'ignored',NULL,'[]','no open application for this employer','ignored',?)")
      .run(T - 4 * 86400000, 'no-reply@ashbyhq.com', 'Thank you for applying to Nowhere Co', T - 4 * 86400000);
    const inbox: Record<string, {from: string; subject: string; at: number; body: string}> = {
      li1: {from: 'LinkedIn <jobs-noreply@linkedin.com>', subject: 'Jane, your application was sent to Dex', at: T - 3600000,
        body: 'Your application was sent to Dex\nForward Deployed Engineer\nDex · New York, NY'},
      old1: {from: 'no-reply@us.greenhouse-mail.io', subject: 'Thank you for applying to Relativity Space', at: T - 3 * 86400000,
        body: 'Thank you for applying to Relativity Space for the Software Engineer II role. We have received your application.'},
    };
    const queries: string[] = [];
    const get = async (url: string) => {
      if (url.startsWith('https://oauth2')) return {access_token: 'tok'};
      const m = /messages\/([a-z0-9]+)\?format=(\w+)/.exec(url);
      if (!m) { queries.push(decodeURIComponent(url)); return {messages: Object.keys(inbox).map(id => ({id}))}; }
      const e = inbox[m[1]], hs = [{name: 'From', value: e.from}, {name: 'Subject', value: e.subject}];
      return m[2] === 'full' ? {internalDate: String(e.at), payload: {mimeType: 'text/plain', headers: hs, body: {data: b64(e.body)}}} : {internalDate: String(e.at), payload: {headers: hs}};
    };
    const creds = {account: 'me@gmail.com', secret: JSON.stringify({clientId: 'c', clientSecret: 's', refreshToken: 'r'})};
    db.prepare("INSERT INTO app_settings (key,value_json) VALUES ('mail_receipts_mode','\"on\"') ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json").run();
    await scanMail(store, {get, creds, now: T});
    assert.match(queries[0], /"your application was sent to"/);
    assert.equal(submitted(mailed)?.e, 'email', 'LinkedIn Easy Apply email');
    assert.equal(submitted(old)?.e, 'email', 'the receipt kept unread is read again');
    assert.equal((db.prepare("SELECT state FROM mail_receipts WHERE message_id='old1'").get() as any).state, 'recorded');
    assert.ok(db.prepare("SELECT 1 FROM mail_receipts WHERE message_id='gone1'").get(), 'an unread email the search missed is kept');
  } finally { await app.close(); }
});

test('your own Fill of a LinkedIn job is recorded from its form\'s thank-you page, with no employer link saved', async () => {
  const {sameForm} = await import('../../apps/server/src/posting-match.ts');
  assert.ok(sameForm('https://jobs.lever.co/acme/abc-123/apply', 'https://jobs.lever.co/acme/abc-123/thanks'));
  assert.ok(sameForm('https://jobs.ashbyhq.com/b/fc6e/application', 'https://jobs.ashbyhq.com/b/fc6e/application?submitted=true'));
  assert.ok(!sameForm('https://jobs.lever.co/acme/abc-123/apply', 'https://jobs.lever.co/other/zzz-999/thanks'), 'another posting');
  assert.ok(!sameForm('https://jobs.lever.co/acme/abc-123/apply', 'https://evil.example/acme/abc-123/thanks'), 'another site');
  const dir = mkdtempSync(join(tmpdir(), 'tracker2-')), store = new Store(database(join(dir, 'd.sqlite'))), db = store.db;
  const url = 'https://www.linkedin.com/jobs/view/ai-engineer-at-acme-4447000444';
  store.enqueue('import', 'manual', url, {title: 'AI Engineer', company: 'Acme', location: 'United States', text: 'Python.', url});
  await new Worker(store).run(store.claim('t')!); const id = store.jobs()[0].id;
  const app = await createApp(store), headers = {host: '127.0.0.1:4328', origin: 'chrome-extension://x', 'x-studio-token': extensionToken()};
  const post = (payload: object) => app.inject({method: 'POST', url: `/api/v1/jobs/${id}/submitted`, payload, headers});
  try {
    const form = 'https://jobs.lever.co/acme/abc-123/apply';
    store.event(id, 'autofill', {attempt: 'att-9', url: form, summary: {filled: 12, manualIdentityConfirmed: true}});
    const other = await post({evidence: 'confirmation_page', attempt: 'att-9', url: 'https://jobs.lever.co/other/zzz-999/thanks', text: 'Thank you for applying!'});
    assert.equal(other.statusCode, 422, 'another posting\'s thank-you page is not this one');
    const r = await post({evidence: 'confirmation_page', attempt: 'att-9', url: 'https://jobs.lever.co/acme/abc-123/thanks', text: 'Application submitted! Thank you for applying to Acme.'});
    assert.equal(r.statusCode, 200, r.body);
    assert.equal((db.prepare("SELECT json_extract(details_json,'$.evidence') e FROM job_events WHERE job_id=? AND kind='submitted'").get(id) as any)?.e, 'confirmation_page');
  } finally { await app.close(); db.close(); }
});

// What an email is not: of the first 7 "replies" the owner decided none was one (own sent mail, surveys,
// marketing), and all 3 interviews suggested were thank-yous, while a real answer about an interview was dropped.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {scanMail, recheckSuggestions} from '../../apps/server/src/mail.ts';
import {kindOf, decide, worthTelling} from '../../apps/server/src/receipts.ts';

const T = Date.parse('2026-12-20T15:00:00Z'), H = 3600000;

test('an "if selected" is no invitation, a plain one still is, and a rejection that says "continue to apply" stays one', () => {
  const kind = (subject: string, excerpt: string) => kindOf({subject, excerpt});
  assert.equal(kind('Thank you for applying to Lambda!', "Thanks for applying! We've received your application.\n - We'll contact you if we need any additional information or to schedule an interview"), 'confirmation');
  assert.equal(kind('Thank you for applying to Acme!', 'If selected for an interview, a recruiter will reach out within three weeks to schedule a call.'), 'confirmation');
  assert.equal(kind('Thank you for applying to HackerRank - Engineer', 'Thank you for your application to HackerRank.'), 'confirmation');
  assert.equal(kind('Thank you for applying to Acme', 'We would like to invite you to an interview. Pick a time below.'), 'interview');
  assert.equal(kind('Next steps', "If you're available this week, please schedule an interview here."), 'interview');
  assert.equal(kind('Acme next step', 'Please complete the online assessment on HackerRank.'), 'assessment');
  assert.equal(kind('Your application', 'Unfortunately you are no longer being considered, but please continue to apply for other positions.'), 'rejection');
});

test('surveys, event mail, list mail and an ordinary word are not replies; a person at the employer is', () => {
  const job = (company: string) => [{jobId: 'j', company, title: 'Engineer', url: null, startedAt: T - H}];
  const is = (company: string, from: string, subject: string, excerpt: string, bulk = false) => { const v = decide({id: 'm', from, subject, excerpt, date: T, bulk}, job(company)); return v.verdict === 'status' ? v.suggest : v.verdict; };
  assert.equal(is('Acme', 'Jane Doe <jane@acme.com>', 'Quick question', 'Hi, thanks for writing about Acme. Which team interests you?'), 'reply');
  assert.equal(is('Acme', 'Jane Doe <jane@acme.com>', 'Quick question', 'News from Acme this week.', true), 'ignored');
  assert.equal(is('Waymo', 'Talent Team Waymo <feedback@invites.starred.com>', 'Your Feedback Matters', 'Waymo would love your thoughts.'), 'ignored');
  assert.equal(is('Corgi', 'Corgi <usecorgi@calendar.luma-mail.com>', 'Registration approved: Corgi Night', 'See you there.'), 'ignored');
  assert.equal(is('Apply', 'Sam Roe <sam@tool.example>', 'Reach people at the companies you apply to', 'A new way to write to them.'), 'ignored');
  assert.equal(worthTelling({id: 'm', from: 'Judy Lee <judy@rokt.example>', subject: 'Re: Follow-Up on Video Interview', date: T}), 'interview');
  assert.equal(worthTelling({id: 'm', from: 'News <news@x.example>', subject: 'Ace your interview', date: T}), null);
});

test('a scan: your sent mail keeps its job but asks nothing, an unmatched interview is shown; old wrong guesses go once', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mailkinds-')), db = database(join(dir, 'd.sqlite')), store = new Store(db);
  try {
    store.enqueue('import', 'manual', 'seed', {title: 'Data Engineer', company: 'Acme Robotics', location: 'US', text: 'Python'}); await new Worker(store).run(store.claim('t')!);
    const job = store.jobs()[0].id;
    store.event(job, 'autofill', {attempt: 'a', url: 'https://x'}); store.event(job, 'submitted', {evidence: 'user_report'});
    db.prepare("UPDATE job_events SET created_at=? WHERE job_id=? AND kind IN ('autofill','submitted')").run(T - 48 * H, job);
    const box: Record<string, any> = {
      mine: {from: 'Me <me@mail.example>', subject: 'A question about Acme Robotics', labels: ['SENT'], at: T - 3 * H, thread: 't1'},
      back: {from: 'Jane Doe <jane@acmerobotics.com>', subject: 'Re: a question', at: T - 2 * H, thread: 't1'},
      rokt: {from: 'Judy Lee <judy@rokt.example>', subject: 'Re: Follow-Up on Video Interview', at: T - H, thread: 't2'},
    };
    const get = async (url: string) => {
      if (url.includes('/token')) return {access_token: 'x'};
      const id = /messages\/(\w+)\?/.exec(url)?.[1]; if (!id) return {messages: ['mine', 'back', 'rokt'].map(id => ({id}))};
      const m = box[id], headers = [{name: 'From', value: m.from}, {name: 'Subject', value: m.subject}];
      return {internalDate: String(m.at), threadId: m.thread, labelIds: m.labels || ['INBOX'], payload: {headers, mimeType: 'text/plain', body: {data: Buffer.from('Happy to talk about it.').toString('base64url')}}};
    };
    const creds = {account: 'me@mail.example', secret: JSON.stringify({clientId: 'a', clientSecret: 'b', refreshToken: 'c'})};
    const r: any = await scanMail(store, {get, creds, now: T}); assert.equal(r.error, undefined);
    const row = (id: string) => db.prepare('SELECT state, suggest, kind, job_id FROM mail_receipts WHERE message_id=?').get(id) as any;
    assert.deepEqual([row('mine').state, row('mine').suggest, row('mine').job_id], ['ignored', null, job]);
    assert.deepEqual([row('back').state, row('back').suggest, row('back').job_id], ['suggest', 'reply', job], 'the answer lands on the job your mail was about');
    assert.deepEqual([row('rokt').state, row('rokt').kind, row('rokt').job_id], ['notice', 'interview', null]);

    // Guesses made before: your own mail goes, an answer you gave and a real reply stay.
    const old = (id: string, from: string, state: string) => db.prepare(`INSERT INTO mail_receipts (message_id,received_at,from_addr,subject,excerpt,kind,verdict,job_id,job_ids_json,reason,state,created_at,suggest)
      VALUES (?,?,?,'About Acme Robotics','Hello','reply','status',?,?,'a reply',?,?,'reply')`).run(id, T, from, job, JSON.stringify([job]), state, T);
    old('o1', 'me@mail.example', 'suggest'); old('o2', 'me@mail.example', 'accepted');
    assert.deepEqual(recheckSuggestions(store, 'me@mail.example', T), {withdrawn: 1, shown: 0});
    assert.deepEqual([row('o1').state, row('o2').state, row('back').state], ['ignored', 'accepted', 'suggest']);
  } finally { db.close(); rmSync(dir, {recursive: true, force: true}); }
});

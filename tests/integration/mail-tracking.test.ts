// R2 email tracking: rejections, interviews, assessments, offers and replies are suggestions that wait for your Yes,
// weeks after submitting; quoted history can't decide; a conversation stays on its job; same-company jobs ask.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import Fastify from 'fastify';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {scanMail, mailReceipts} from '../../apps/server/src/mail.ts';
import {kindOf, stripQuoted, isPerson} from '../../apps/server/src/receipts.ts';

const T = Date.parse('2026-11-09T15:00:00Z'), H = 3600000, D = 24 * H;
const b64 = (s: string) => Buffer.from(s).toString('base64url');

test('kinds: strong phrases for interview, assessment and offer; a receipt mentioning interviews stays a receipt; people vs systems; quotes dropped', () => {
  assert.equal(kindOf({subject: 'Next steps with Acme', excerpt: 'We would like to invite you to an interview next week.'}), 'interview');
  // one employer: plural "Assessments", no "complete the assessment" phrase; was filed as an update and ignored.
  assert.equal(kindOf({subject: '[Action Required] Your Roblox Assessments Invitation', excerpt: "We're thrilled to invite you to the next step of the recruiting process — the assessments!"}), 'assessment');
  assert.equal(kindOf({subject: 'Acme coding challenge', excerpt: 'Please complete the online assessment on HackerRank within 5 days.'}), 'assessment');
  assert.equal(kindOf({subject: 'Your offer from Acme', excerpt: 'We are pleased to extend you an offer.'}), 'offer');
  assert.equal(kindOf({subject: 'Thank you for applying to Acme', excerpt: 'If you are selected for an interview, we will contact you.'}), 'confirmation');
  assert.equal(isPerson('Jane Doe <jane.doe@acme.com>'), true);
  assert.equal(isPerson('Acme Careers <careers@acme.com>'), false);
  assert.equal(isPerson('no-reply@us.greenhouse-mail.io'), false);
  assert.equal(stripQuoted('Unfortunately we will not move forward.\n\nOn Mon, Nov 2, 2026 at 9:00 AM Acme <no-reply@acme.com> wrote:\n> Thank you for applying!'), 'Unfortunately we will not move forward.');
});

test('tracking: weeks after submitting, suggestions wait for you; Yes changes the stage and stops follow-ups; threads and same-company jobs', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mailtrack-')), db = database(join(dir, 'd.sqlite')), store = new Store(db);
  for (const [i, [title, company]] of [['Data Engineer', 'Acme Robotics'], ['ML Engineer', 'Zed Labs'], ['Analyst I', 'Zed Labs']].entries()) {
    store.enqueue('import', 'manual', `seed-${i}`, {title, company, location: 'US', text: 'Python'}); await new Worker(store).run(store.claim('t')!);
  }
  const job = (company: string, title?: string) => store.jobs().find(j => j.company === company && (!title || j.title === title))!;
  // Acme: filled and submitted 30 days ago (outside the 7-day Fill window). Zed Labs: two jobs submitted 10 days ago.
  for (const [j, ago] of [[job('Acme Robotics'), 30 * D], [job('Zed Labs', 'ML Engineer'), 10 * D], [job('Zed Labs', 'Analyst I'), 10 * D]] as const) {
    store.event(j.id, 'autofill', {attempt: 'a', url: 'https://x'}); store.event(j.id, 'submitted', {evidence: 'user_report'});
    db.prepare("INSERT INTO followups (id,job_id,kind,note,due_at,created_at) VALUES (?,?,'application','check',?,?)").run('f-' + j.id, j.id, T + D, T - ago);
    db.prepare("UPDATE job_events SET created_at=? WHERE job_id=? AND kind IN ('autofill','submitted')").run(T - ago, j.id);
  }
  const inbox: Record<string, {from: string; subject: string; at: number; body: string; thread: string}> = {
    rej: {from: 'no-reply@us.greenhouse-mail.io', subject: 'Your application to Acme Robotics', at: T - 2 * H, thread: 't1',
      body: 'Unfortunately, we have decided not to move forward.\n\nOn Oct 10, 2026 Acme Robotics wrote:\n> Thank you for applying to Acme Robotics! Your application has been received.'},
    zed: {from: 'no-reply@us.greenhouse-mail.io', subject: 'Zed Labs: interview', at: T - 2 * H, thread: 't2', body: 'We would like to invite you to an interview.'},
  };
  const queries: string[] = [];
  const get = async (url: string) => {
    if (url.startsWith('https://oauth2')) return {access_token: 'tok'};
    const m = /messages\/([a-z0-9]+)\?format=(\w+)/.exec(url);
    if (!m) { queries.push(decodeURIComponent(url)); return {messages: Object.keys(inbox).map(id => ({id}))}; }
    const e = inbox[m[1]], headers = [{name: 'From', value: e.from}, {name: 'Subject', value: e.subject}];
    if (m[2] === 'full') return {internalDate: String(e.at), threadId: e.thread, payload: {mimeType: 'text/plain', headers, body: {data: b64(e.body)}}};
    return {internalDate: String(e.at), threadId: e.thread, payload: {headers}};
  };
  const creds = {account: 'me@gmail.com', secret: JSON.stringify({clientId: 'c', clientSecret: 's', refreshToken: 'r'})};
  const app = Fastify(); mailReceipts(app, store);
  const row = (id: string) => db.prepare('SELECT * FROM mail_receipts WHERE message_id=?').get(id) as any;
  const stage = (jobId: string) => (db.prepare("SELECT json_extract(details_json,'$.status') s FROM job_events WHERE job_id=? AND kind='status' ORDER BY rowid DESC LIMIT 1").get(jobId) as any)?.s ?? null;
  try {
    await scanMail(store, {get, creds, now: T});
    assert.match(queries[0], /"Acme Robotics"/, "the employer's name is searched, for replies from its own address");
    assert.deepEqual([row('rej').state, row('rej').suggest, row('rej').job_id], ['suggest', 'rejection', job('Acme Robotics').id], 'a rejection 30 days after applying, despite the quoted thank-you');
    assert.equal(stage(job('Acme Robotics').id), null, 'nothing changes before your Yes');
    assert.deepEqual([row('zed').state, row('zed').suggest, row('zed').job_id, JSON.parse(row('zed').job_ids_json).length], ['suggest', 'interview', null, 2], 'two Zed Labs jobs and the email names neither: you pick which');
    // A person replies in the Acme conversation without naming the company: it stays on that job.
    inbox.re = {from: 'Jane Doe <jane@acmerobotics.com>', subject: 'Re: quick question', at: T - H, thread: 't1', body: 'Happy to chat about the role.'};
    await scanMail(store, {get, creds, now: T});
    assert.deepEqual([row('re').state, row('re').suggest, row('re').job_id], ['suggest', 'reply', job('Acme Robotics').id]);
    await scanMail(store, {get, creds, now: T});
    assert.equal((db.prepare('SELECT count(*) n FROM mail_receipts').get() as any).n, 3, 'repeated scans decide each email once');
    // Your answers.
    const say = (id: string, answer: string) => app.inject({method: 'POST', url: `/api/v1/mail-receipts/${id}/suggestion`, payload: {answer}});
    assert.equal((await say('re', 'no')).statusCode, 200);
    // A note to someone about that job, waiting on their reply: a rejection closes it too.
    db.prepare("INSERT INTO followups (id,job_id,kind,note,due_at,created_at) VALUES ('fm',?,'message','No reply to your note',?,?)").run(job('Acme Robotics').id, T + D, T);
    const yes = (await say('rej', 'yes')).json();
    assert.equal(stage(job('Acme Robotics').id), 'rejected');
    assert.deepEqual((db.prepare("SELECT DISTINCT state FROM followups WHERE job_id=?").all(job('Acme Robotics').id) as any[]).map(r => r.state), ['cancelled'], 'every pending follow-up on the job stops');
    assert.deepEqual(yes.accuracy, {rejection: {right: 1, wrong: 0}, reply: {right: 0, wrong: 1}});
    assert.equal((await say('rej', 'yes')).statusCode, 409, 'answered once');
    assert.equal((await app.inject({method: 'POST', url: '/api/v1/mail-receipts/zed/suggestion', payload: {answer: 'yes'}})).statusCode, 422, 'Yes needs the job when there are two');
    assert.equal((await app.inject({method: 'POST', url: '/api/v1/mail-receipts/zed/suggestion', payload: {answer: 'yes', jobId: job('Acme Robotics').id}})).statusCode, 422, 'and it must be one of them');
    assert.equal((await app.inject({method: 'POST', url: '/api/v1/mail-receipts/zed/suggestion', payload: {answer: 'yes', jobId: job('Zed Labs', 'Analyst I').id}})).statusCode, 200);
    assert.deepEqual([stage(job('Zed Labs', 'Analyst I').id), stage(job('Zed Labs', 'ML Engineer').id)], ['interviewing', null], 'only the job you picked');
  } finally { await app.close(); db.close(); rmSync(dir, {recursive: true, force: true}); }
});

test('Assistants are not people: a scheduler bot asking you to finish a screening chat is an assessment, not a reply', () => {
  assert.equal(isPerson('Sage from Western Governors University <sagescheduling@wgu.edu>'), false);
  assert.equal(isPerson('Olivia from Acme <olivia@acme.com>'), false, '"<name> from <company>" is how assistants sign');
  assert.equal(isPerson('Recruiting Scheduler <scheduler@acme.com>'), false);
  assert.equal(isPerson('Jane Doe <jane.doe@acme.com>'), true);
  assert.equal(kindOf({subject: 'Complete your Conversation for Western Governors University', excerpt: 'Please complete your conversation with Sage.'}), 'assessment');
});

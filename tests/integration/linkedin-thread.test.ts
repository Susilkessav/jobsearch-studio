// The open LinkedIn conversation reconciled with the record: the text you really sent corrects the record, a message you
// sent by hand is added (and its follow-up reminder is done), every reply is added once, a hand-recorded reply takes
// the real text, and anyone Studio never recorded you messaging is ignored. Reading the same thread again changes nothing.
import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {outreach, reconcileThread} from '../../apps/server/src/outreach.ts';

test('reconcileThread: from the first message on record; edits, hand-sent messages, replies, placeholders', () => {
  const rec = [{id: 'o1', direction: 'out', body: 'Hi Alex, would you refer me for the data role?'}];
  const thread = [
    {from: 'them' as const, text: 'Congrats on the new job! (an old message from 2023)'},
    {from: 'me' as const, text: 'Hi Alex, would you refer me for the data engineer role?'},
    {from: 'them' as const, text: 'Sure, send your resume.'},
    {from: 'me' as const, text: 'Thanks, attached.'},
  ];
  assert.deepEqual(reconcileThread(rec, thread), {corrected: [{id: 'o1', body: 'Hi Alex, would you refer me for the data engineer role?'}], sent: ['Thanks, attached.'], replies: ['Sure, send your resume.'], added: thread.slice(2)},
    'the old message before the one on record is left alone');
  const blank = [...rec, {id: 'i1', direction: 'in', body: '(reply recorded)'}];
  assert.deepEqual(reconcileThread(blank, thread.slice(1, 3)).corrected.at(-1), {id: 'i1', body: 'Sure, send your resume.'}, 'a reply you recorded by hand takes the real text');
  assert.deepEqual(reconcileThread(rec, [{from: 'them', text: 'Happy to help'}]), {corrected: [], sent: [], replies: ['Happy to help'], added: [{from: 'them', text: 'Happy to help'}]}, 'nothing on record visible: a last reply still counts');
  assert.deepEqual(reconcileThread(rec, [{from: 'me', text: 'Hey, quick question'}]), {corrected: [], sent: [], replies: [], added: []}, 'nothing on record and not theirs: nothing');
});

test('linkedin-thread: a known contact is reconciled once; a stranger is ignored', async () => {
  const db = database(':memory:'), store = new Store(db);
  store.enqueue('import', 'manual', 'lt', {title: 'Software Engineer', company: 'Twitch', location: 'US', text: 'Python and SQL.'});
  await new Worker(store).run(store.claim('lt')!); const jobId = store.jobs()[0].id;
  const app = Fastify(); outreach(app, store, {ask: async () => null});
  const post = (url: string, payload: object) => app.inject({method: 'POST', url, payload}).then(r => r.json());
  const count = (sql: string) => (db.prepare(sql).get() as {n: number}).n;
  try {
    await post('/api/v1/outreach/linkedin-sent', {jobId, name: 'Alex Example', profileUrl: 'https://www.linkedin.com/in/alex-example/', box: 'message', text: 'Hi Alex, would you refer me?'});
    assert.equal(count("SELECT count(*) n FROM followups WHERE state='pending'"), 1);
    const thread = {name: 'Alex Example', profileUrl: 'https://www.linkedin.com/in/alex-example', messages: [
      {from: 'me', text: 'Hi Alex, would you refer me? Thank you!'}, {from: 'them', text: 'Sure, send me your resume.'}, {from: 'me', text: 'Thanks, attached.'}, {from: 'them', text: 'Got it, passing it on.'}]};
    assert.deepEqual(await post('/api/v1/outreach/linkedin-thread', {name: 'Sam Stranger', messages: [{from: 'them', text: 'Hello'}]}), {ok: true, known: false});
    const r = await post('/api/v1/outreach/linkedin-thread', thread);
    assert.deepEqual([r.known, r.corrected, r.sent, r.replies], [true, 1, 1, 2]);
    // In the conversation's order, as People's timeline shows it.
    assert.deepEqual((db.prepare("SELECT direction, body FROM messages WHERE channel='linkedin' ORDER BY created_at, rowid").all() as any[]).map(m => `${m.direction}: ${m.body}`),
      ['out: Hi Alex, would you refer me? Thank you!', 'in: Sure, send me your resume.', 'out: Thanks, attached.', 'in: Got it, passing it on.']);
    assert.equal(count("SELECT count(*) n FROM followups WHERE state='pending'"), 0, 'their follow-up reminder stops');
    const again = await post('/api/v1/outreach/linkedin-thread', thread);
    assert.deepEqual([again.corrected, again.sent, again.replies], [0, 0, 0], 'reading the same thread again changes nothing');
    assert.equal(count("SELECT count(*) n FROM messages WHERE channel='linkedin'"), 4);
  } finally { await app.close(); db.close(); }
});

test('linkedin-thread: a reply is recorded when the header names them with credentials, pronouns or an accent', async () => {
  const db = database(':memory:'), store = new Store(db);
  store.enqueue('import', 'manual', 'lt2', {title: 'Software Engineer', company: 'Acme', location: 'US', text: 'Python and SQL.'});
  await new Worker(store).run(store.claim('lt2')!); const jobId = store.jobs()[0].id;
  const app = Fastify(); outreach(app, store, {ask: async () => null});
  const post = (url: string, payload: object) => app.inject({method: 'POST', url, payload}).then(r => r.json());
  try {
    await post('/api/v1/outreach/linkedin-sent', {jobId, name: 'Susan Addison, PHR, SHRM-CP', profileUrl: 'https://www.linkedin.com/in/susan-addison/', box: 'message', text: 'Hi Susan, would you refer me?'});
    await post('/api/v1/outreach/linkedin-sent', {jobId, name: 'Brandon Poonèr', profileUrl: 'https://www.linkedin.com/in/bpooner/', box: 'message', text: 'Hi Brandon, would you refer me?'});
    // The messaging page links people by an internal id, not the address you messaged.
    const a = await post('/api/v1/outreach/linkedin-thread', {name: 'Susan Addison (She/Her)', profileUrl: 'https://www.linkedin.com/in/ACoAAB123', messages: [{from: 'me', text: 'Hi Susan, would you refer me?'}, {from: 'them', text: 'Happy to.'}]});
    const b = await post('/api/v1/outreach/linkedin-thread', {name: 'Brandon Pooner', messages: [{from: 'me', text: 'Hi Brandon, would you refer me?'}, {from: 'them', text: 'Sure.'}]});
    assert.deepEqual([a.known, a.replies, b.known, b.replies], [true, 1, true, 1]);
    assert.deepEqual(await post('/api/v1/outreach/linkedin-thread', {name: 'Susan Smith', messages: [{from: 'them', text: 'Hi'}]}), {ok: true, known: false}, 'another last name is someone else');
    // Saved by first name only; the header gives the full name and links an internal id.
    await post('/api/v1/outreach/linkedin-sent', {jobId, name: 'Akshada', profileUrl: 'https://www.linkedin.com/in/akshada-patil-5135861b3/', box: 'message', text: 'Hi Akshada, would you refer me?'});
    const c = await post('/api/v1/outreach/linkedin-thread', {name: 'Akshada Patil', profileUrl: 'https://www.linkedin.com/in/ACoAADG9n18B', messages: [{from: 'me', text: 'Hi Akshada, would you refer me?'}, {from: 'them', text: 'Happy to refer.'}]});
    assert.deepEqual([c.known, c.replies], [true, 1]);
    assert.equal((await post('/api/v1/outreach/linkedin-thread', {name: 'Akshada Rao', messages: [{from: 'them', text: 'Hi'}]})).known, false, 'another Akshada');
  } finally { await app.close(); db.close(); }
});

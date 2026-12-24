// ✦ Draft a reply: the model answers their last message, a draft that states anything about visa or pay is rewritten,
// and the answer you send on LinkedIn becomes that draft (not a second copy), leaving Reply needed for Waiting.
import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {outreach} from '../../apps/server/src/outreach.ts';

test('a reply is drafted from their message, checked, and recorded once you send it', async () => {
  const db = database(':memory:'), store = new Store(db);
  store.enqueue('import', 'manual', 'rd', {title: 'Software Engineer', company: 'Twitch', location: 'US', text: 'Python and SQL.'});
  await new Worker(store).run(store.claim('rd')!); const jobId = store.jobs()[0].id;
  const prompts: string[] = [], drafts = ['Hi Alex, yes, and I would need visa sponsorship. Thanks!', 'Hi Alex, thank you! I will send my resume today. I am free [times]. Thanks!'];
  const app = Fastify(); outreach(app, store, {ask: async p => { prompts.push(p); return {text: drafts[prompts.length - 1]}; }});
  try {
    const post = (url: string, payload: object) => app.inject({method: 'POST', url, payload});
    await post('/api/v1/outreach/linkedin-sent', {jobId, name: 'Alex Example', profileUrl: 'https://www.linkedin.com/in/alex-example/', box: 'note', text: 'Hi Alex, would you refer me?'});
    const cid = (db.prepare('SELECT id FROM contacts').get() as any).id, next = async () => (await app.inject('/api/v1/people')).json().people[0].next;
    assert.equal((await post(`/api/v1/contacts/${cid}/reply-draft`, {})).statusCode, 409, 'nothing to answer yet');
    await post(`/api/v1/contacts/${cid}/reply`, {body: 'Sure, send me your resume. When are you free?', channel: 'linkedin'});
    assert.match(await next(), /^They replied/);
    const r = await post(`/api/v1/contacts/${cid}/reply-draft`, {});
    assert.equal(r.statusCode, 200, r.body);
    assert.match(prompts[0], /Alex: Sure, send me your resume/);
    assert.match(prompts[1], /visa, sponsorship/, 'the visa draft was sent back to be fixed');
    assert.equal(r.json().text, drafts[1]);
    assert.match(await next(), /^Review the draft/);
    assert.equal((await post(`/api/v1/contacts/${cid}/reply-draft`, {})).statusCode, 409, 'one draft at a time');
    // You send it on LinkedIn (edited) and open the thread: the draft becomes the sent message.
    await post('/api/v1/outreach/linkedin-thread', {name: 'Alex Example', profileUrl: 'https://www.linkedin.com/in/alex-example/', messages: [
      {from: 'me', text: 'Hi Alex, would you refer me?'}, {from: 'them', text: 'Sure, send me your resume. When are you free?'}, {from: 'me', text: 'Hi Alex, thank you! Resume attached. Free Tuesday.'}]});
    const out = db.prepare("SELECT state, body FROM messages WHERE direction='out' ORDER BY created_at").all() as any[];
    assert.deepEqual(out.map(m => m.state), ['sent', 'sent']);
    assert.equal(out[1].body, 'Hi Alex, thank you! Resume attached. Free Tuesday.');
    assert.equal(await next(), 'Wait for their answer');
  } finally { await app.close(); db.close(); }
});

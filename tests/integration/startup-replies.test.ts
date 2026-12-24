// Replies that turn into calls (docs/archive/STARTUP-FLOW.md phase 5): a startup whose last message is theirs is
// waiting on your answer (and stops waiting once you answer); the call prep has the brief, the post and the
// conversation; the reply kit keeps your scheduling link (https only) and your own saved replies.
import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {startups} from '../../apps/server/src/startups.ts';
import {callPrep, prepRoutes, replyKit} from '../../apps/server/src/startup-prep.ts';

test('Replies waiting on you, call prep, reply kit', async () => {
  const db = database(':memory:'), store = new Store(db), app = Fastify(); prepRoutes(app, store);
  try {
    db.prepare(`INSERT INTO targets (company_key,company,status,note,created_at,updated_at,signal_kind,signal_url,signal_text,signal_at,details_json)
      VALUES ('pond','Pond','researching','',1,1,'hiring','https://news.ycombinator.com/item?id=1','Pond | SF | We build voice agents.',1,'{"source":"yc"}')`).run();
    db.prepare("INSERT INTO contacts (id,name,role,email,relationship,source,created_at,company_key,company_name) VALUES ('dz','Dylan Zhang','Founder','dylan@pond.example','public','user',1,'pond','Pond')").run();
    db.prepare(`INSERT INTO company_briefs (company_key,company,brief_json,updated_at) VALUES ('pond','Pond',?,1)`).run(JSON.stringify({facts: {product: {value: 'Voice agents for clinics', quote: 'x'}, stage: null}, askThem: ['How do you evaluate the agents?']}));
    const msg = (id: string, dir: string, state: string, body: string, at: number) => db.prepare("INSERT INTO messages (id,contact_id,channel,direction,state,body,created_at,sent_at) VALUES (?,?,'email',?,?,?,?,?)").run(id, 'dz', dir, state, body, at, dir === 'out' ? at : null);
    msg('m1', 'out', 'sent', 'Hi Dylan, I saw your post…', 1000); msg('r1', 'in', 'received', 'Happy to chat. What times work next week?', 2000);
    const row = () => startups(store, 5000).find(r => r.key === 'pond')!;
    assert.deepEqual(row().awaiting, {contactId: 'dz', name: 'Dylan Zhang', role: 'Founder', channel: 'email', at: 2000, body: 'Happy to chat. What times work next week?'});
    const prep = callPrep(store, 'pond')!;
    assert.deepEqual(prep.facts, [{fact: 'product', value: 'Voice agents for clinics'}]); assert.deepEqual(prep.askThem, ['How do you evaluate the agents?']);
    assert.deepEqual(prep.convo.map((m: any) => m.direction), ['out', 'in']); assert.match(prep.post!, /voice agents/);
    msg('m2', 'out', 'sent', 'Here is my calendar…', 3000);
    assert.equal(row().awaiting, null, 'answered: nothing waiting');

    assert.equal((await app.inject({method: 'PUT', url: '/api/v1/startups/reply-kit', payload: {scheduling: 'http://cal.example/me', saved: []}})).statusCode, 400, 'https only');
    const ok = await app.inject({method: 'PUT', url: '/api/v1/startups/reply-kit', payload: {scheduling: 'https://cal.example/me', saved: [{label: 'Start date', text: 'I can start in January.'}]}});
    assert.equal(ok.statusCode, 200);
    assert.deepEqual(replyKit(store), {scheduling: 'https://cal.example/me', saved: [{label: 'Start date', text: 'I can start in January.'}]});
  } finally { await app.close(); db.close(); }
});

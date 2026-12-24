// Make it stronger (docs/archive/STARTUP-FLOW.md phase 8): a rewrite is checked like every draft and returned, not
// saved; one that invents a number, drops a link or isn't shorter when asked is refused; notes that got replies are
// listed and given to the writer as a shape hint.
import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {outreach} from '../../apps/server/src/outreach.ts';

test('Rewrites are checked, shown, and never saved by themselves', async () => {
  const db = database(':memory:'), store = new Store(db), app = Fastify(), prompts: string[] = [];
  let reply = (p: string) => ({text: ''});
  outreach(app, store, {ask: async p => { prompts.push(p); return reply(p); }});
  try {
    db.prepare(`INSERT INTO targets (company_key,company,status,note,created_at,updated_at,signal_kind,signal_url,signal_text,signal_at)
      VALUES ('acme','Acme','researching','',1,1,'hiring','https://news.ycombinator.com/item?id=1','We are rebuilding our Airflow pipelines in Python and SQL.',1)`).run();
    db.prepare("INSERT INTO contacts (id,name,role,email,relationship,source,created_at,company_key,company_name) VALUES ('mia','Mia Chen','CTO','mia@acme.example','public','user',1,'acme','Acme')").run();
    const draft = (await app.inject({method: 'POST', url: '/api/v1/contacts/mia/draft', payload: {intent: 'hiring_inquiry', channel: 'email'}})).json();
    const body = (db.prepare('SELECT body FROM messages WHERE id=?').get(draft.id) as any).body as string;
    const links = body.match(/https?:\/\/\S+/g) || [];
    const rewrite = (how: string) => app.inject({method: 'POST', url: `/api/v1/messages/${draft.id}/rewrite`, payload: {how}});

    // A shorter one that keeps the greeting, the ask and the links: returned, not saved.
    reply = () => ({text: `Hi Mia, I saw your post on Hacker News about Acme. Are you planning to hire an engineer for this work in the next few months?\n\nThanks\n${links.join('\n')}`});
    const ok = await rewrite('shorter');
    assert.equal(ok.statusCode, 200, ok.body); assert.ok(ok.json().words < ok.json().was);
    assert.equal((db.prepare('SELECT body FROM messages WHERE id=?').get(draft.id) as any).body, body, 'not saved: you choose');
    // An invented result, twice: refused, your draft unchanged.
    reply = () => ({text: `Hi Mia, I cut Acme-size pipeline costs by 97% at a company of 4,321 people. Would you hire me?\n${links.join('\n')}`});
    const bad = await rewrite('proof');
    assert.equal(bad.statusCode, 422); assert.match(bad.json().message, /Your draft is unchanged/);
    // A link dropped: refused.
    if (links.length) { reply = () => ({text: 'Hi Mia, short note. Are you hiring?'}); assert.equal((await rewrite('shorter')).statusCode, 422); }

    // A reply to the first note: it's a winner, and its shape goes to the writer.
    db.prepare("UPDATE messages SET state='sent', sent_at=? WHERE id=?").run(1000, draft.id);
    db.prepare("INSERT INTO messages (id,contact_id,channel,direction,state,body,created_at) VALUES ('r1','mia','email','in','received','Sure, let us talk',2000)").run();
    const w = (await app.inject({url: '/api/v1/outreach/winners'})).json();
    assert.deepEqual(w.notes.map((n: any) => n.id), [draft.id]);
    db.prepare("INSERT INTO contacts (id,name,role,email,relationship,source,created_at,company_key,company_name) VALUES ('lee','Lee Park','Engineer','lee@acme.example','public','user',1,'acme','Acme')").run();
    const d2 = (await app.inject({method: 'POST', url: '/api/v1/contacts/lee/draft', payload: {intent: 'hiring_inquiry', channel: 'email'}})).json();
    prompts.length = 0; reply = () => ({text: ''});
    await app.inject({method: 'POST', url: `/api/v1/messages/${d2.id}/rewrite`, payload: {how: 'specific'}});
    assert.ok(prompts[0].includes('Notes of mine that got replies'), 'the winning note is a shape hint');
  } finally { await app.close(); db.close(); }
});

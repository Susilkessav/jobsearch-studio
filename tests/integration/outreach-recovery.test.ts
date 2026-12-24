import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {outreach} from '../../apps/server/src/outreach.ts';

for (const unsafeMessage of [false, true]) test(`failed outreach rewrites recover checked short templates (unsafe message: ${unsafeMessage})`, async () => {
  const db = database(':memory:'), store = new Store(db), app = Fastify();
  const url = 'https://www.example.com/job/crowe-junior-ai-platform-engineer-568';
  const message = "Hi {{FirstName}}, I'm interested in the Junior AI Platform Engineer role at Crowe and would appreciate your advice. Would you be open to referring me?";
  let asked = 0;
  outreach(app, store, {ask: async () => {asked++; return {templates:['school','company','recruiter','engineer','general'].map(kind => ({kind,
    note:`Hi {{FirstName}}, I built compliance systems. ${'This is much too long. '.repeat(30)} Would you refer me?`,
    message:unsafeMessage ? 'Hi {{FirstName}}, I built compliance systems and cut costs 999999%. Would you refer me?' : message,
  }))};}});
  try {
    store.enqueue('import', 'manual', 'crowe', {company:'Crowe', title:'Junior AI Platform Engineer', location:'US',
      text:'Build AI platforms in Python and SQL.', url});
    await new Worker(store).run(store.claim('test')!);
    const jobId = store.jobs()[0].id;
    const r = await app.inject({method:'POST', url:`/api/v1/jobs/${jobId}/outreach/templates`, payload:{}});
    assert.equal(r.statusCode, 200, r.body);
    assert.equal(asked, 2, 'one rewrite before deterministic recovery');
    assert.equal(r.json().templates.length, 5);
    for (const t of r.json().templates) {
      assert.equal(t.fallback, true);
      assert.ok(t.note.length <= Math.max(150, 298-url.length));
      assert.match(t.note, /^Hi \{\{FirstName\}\}, I'm interested/);
      assert.match(t.note, /Would you be open to referring me\?$/);
      assert.doesNotMatch(t.note+t.message, /compliance|999999/);
      if (!unsafeMessage) assert.equal(t.message, message, 'keep the checked longer message');
      assert.equal(t.problems, undefined);
    }
    const available = (await app.inject('/api/v1/outreach/templates')).json().jobs;
    assert.equal(available[0].templates.length, 5, 'the extension receives the recovered templates');
    assert.equal(db.prepare('SELECT count(*) FROM messages').pluck().get(), 0, 'recovery creates templates, never sends or creates per-person messages');
  } finally {await app.close(); db.close();}
});

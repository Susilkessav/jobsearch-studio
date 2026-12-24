// Outreach sounds like a person and carries the job link. The template prompt asks for a human tone,
// templates saved before that style are written again, and every LinkedIn note and message ends with the posting's
// link: a note that can't fit it in 300 characters becomes the short one.
import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {outreach} from '../../apps/server/src/outreach.ts';

const URL = 'https://job-boards.greenhouse.io/acme/jobs/7';
const KINDS = ['school', 'company', 'recruiter', 'engineer', 'general'];

test('LinkedIn outreach: human tone asked for, old-style templates rewritten, the job link on every draft', async () => {
  const db = database(':memory:'), store = new Store(db), prompts: string[] = [];
  store.enqueue('import', 'manual', 'acme', {title: 'Data Engineer', company: 'Acme', location: 'US', text: 'Data Engineer\nPython and SQL.', url: URL});
  await new Worker(store).run(store.claim('t')!); const jobId = store.jobs()[0].id;
  const app = Fastify(); outreach(app, store, {ask: async p => { prompts.push(p);
    return {templates: KINDS.map(kind => ({kind, note: "Hi {{FirstName}}, I'm interested in the Data Engineer role at Acme. Would you be open to referring me?",
      message: "Hi {{FirstName}}, I came across the Data Engineer role at Acme and I'm putting my application together. Would you be open to referring me, or pointing me to the right person?"}))}; }});
  const draft = (box: string) => app.inject({method: 'POST', url: '/api/v1/outreach/linkedin-draft', payload: {name: 'Amy Lee', headline: 'Software Engineer at Acme', company: 'Acme', box}}).then(r => r.json());
  try {
    // Saved before the new style: not used; the quick note (with the link) comes at once.
    store.event(jobId, 'outreach_templates', {templates: KINDS.map(kind => ({kind, label: kind, note: 'Hi {{FirstName}}, I am applying for the Data Engineer role at Acme. Would you refer me?', message: 'Hi {{FirstName}}, I am applying for the Data Engineer role at Acme. Would you refer me?'}))});
    const quick = await draft('note');
    assert.equal(quick.label, 'Quick note');
    assert.ok(quick.text.endsWith(`\n\n${URL}`) && quick.text.length <= 300, quick.text);
    await app.inject({method: 'POST', url: `/api/v1/jobs/${jobId}/outreach/templates`, payload: {}});
    assert.match(prompts.at(-1)!, /Use contractions/);
    assert.match(prompts.at(-1)!, new RegExp(`at most ${298 - URL.length} characters`), 'the note leaves room for the link');
    for (const box of ['note', 'message']) {
      const d = await draft(box);
      assert.equal(d.kind, 'engineer', 'the new template, not the quick note');
      assert.ok(d.text.startsWith('Hi Amy, ') && d.text.endsWith(`\n\n${URL}`), d.text);
      assert.equal(d.text.split(URL).length, 2, 'the link once');
    }
    // A note too long for the link becomes the short one, link included.
    store.event(jobId, 'outreach_templates', {style: 3, templates: [{kind: 'engineer', label: 'e', note: `Hi {{FirstName}}, ${'I build data pipelines. '.repeat(11)}Would you refer me?`, message: 'Hi {{FirstName}}, would you refer me?'}]});
    const short = await draft('note');
    assert.equal(short.text, `Hi Amy, I'm interested in the Data Engineer role at Acme. Would you be open to referring me?\n\n${URL}`);
  } finally { await app.close(); db.close(); }
});

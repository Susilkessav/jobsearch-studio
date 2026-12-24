// Every LinkedIn note and message ends with the referral ask (AGENTS.md). 1,093 of 2,065 saved notes didn't (
// Procore's "Hi {{FirstName}}, Applying for the Forward Deployed AI Engineer role at Procore Technologies."). Dropping
// such templates left the button with only the generic quick note; the ask is added instead, keeping the fitted
// words, to saved templates and to new drafts alike (no second model call).
import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {outreach} from '../../apps/server/src/outreach.ts';

const JD = 'Software Engineer\nAcme builds payroll software for restaurants.\nRequirements\nPython and SQL.';

test('templates end with the referral ask: added where missing, fitted words kept', async () => {
  const db = database(':memory:'), store = new Store(db);
  store.enqueue('import', 'manual', 'acme', {title: 'Software Engineer', company: 'Acme', location: 'US', text: JD});
  await new Worker(store).run(store.claim('t')!); const jobId = store.jobs()[0].id;
  const prompts: string[] = [];
  const t = (kind: string, end: string) => ({kind, note: `Hi {{FirstName}}, I'm applying for the Software Engineer role at Acme. ${end}`, message: `Hi {{FirstName}}, I'm applying for the Software Engineer role at Acme. ${end}`});
  const app = Fastify(); outreach(app, store, {ask: async p => { prompts.push(p);
    return {templates: ['school', 'company', 'recruiter', 'engineer', 'general'].map(k => t(k, k === 'general' ? 'Would you be open to a quick chat?' : k === 'engineer' ? 'Would you refer me for this role? Thank you!' : 'Would you refer me for this role, or point me to the right person?'))}; }});
  try {
    const r = (await app.inject({method: 'POST', url: `/api/v1/jobs/${jobId}/outreach/templates`, payload: {}})).json();
    assert.deepEqual(r.templates.map((x: any) => [x.kind, !!x.note]), [['school', true], ['company', true], ['recruiter', true], ['engineer', true], ['general', true]]);
    assert.equal(r.templates[4].note, "Hi {{FirstName}}, I'm applying for the Software Engineer role at Acme. Would you be open to referring me for this role, or pointing me to the right person?", 'the chat question is replaced by the ask');
    assert.equal(r.templates[3].note, "Hi {{FirstName}}, I'm applying for the Software Engineer role at Acme. Would you refer me for this role? Thank you!", 'an ask with a closing thanks is kept as written');
    assert.equal(prompts.length, 1, 'no second model call for it');
    // Templates saved before (Procore's: the role and nothing else): used, with the ask added, not thrown away.
    store.event(jobId, 'outreach_templates', {style: 3, templates: ['school', 'company', 'recruiter', 'engineer', 'general'].map(k => ({kind: k, label: k, note: `Hi {{FirstName}}, Applying for the Software Engineer role at Acme.`, message: `Hi {{FirstName}}, Applying for the Software Engineer role at Acme.`}))});
    const d = (await app.inject({method: 'POST', url: '/api/v1/outreach/linkedin-draft', payload: {name: 'Amy Lee', headline: 'Software Engineer at Acme', company: 'Acme', box: 'note'}})).json();
    assert.equal(d.kind, 'engineer', 'the fitted template, not the quick note');
    assert.equal(d.text, 'Hi Amy, Applying for the Software Engineer role at Acme. Would you be open to referring me for this role, or pointing me to the right person?');
    // Saved before that: volunteer work called a job. Never offered; the others are.
    const saved = (kind: string, text: string) => ({kind, label: kind, note: `Hi {{FirstName}}, ${text}`, message: `Hi {{FirstName}}, ${text}`});
    store.event(jobId, 'outreach_templates', {style: 3, templates: [saved('company', 'Former Mapleroot employee here.'), saved('engineer', 'Applying at Acme.')]});
    const list = (await app.inject({url: '/api/v1/outreach/templates'})).json().jobs[0].templates;
    assert.deepEqual(list.map((x: any) => x.kind), ['engineer']);
  } finally { await app.close(); db.close(); }
});

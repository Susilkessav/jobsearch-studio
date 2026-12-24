// R3 outreach: one entry per person per company, no shared mailboxes, drafts only from sourced reasons and KB facts,
// overlap warnings, replies stop follow-ups, startup targets without duplicates and with one next step.
import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {outreach} from '../../apps/server/src/outreach.ts';
import {tracking} from '../../apps/server/src/tracking.ts';
import {insightRoutes} from '../../apps/server/src/insights.ts';
import {startupSignalSkills} from '../../apps/server/src/briefs.ts';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {KB} from '../../apps/server/src/studio.ts';

const JD = 'Acme Payroll builds payroll software for independent restaurants and is hiring a Data Engineer to own its data platform: Python, SQL and Airflow pipelines.';

test('People can read archived LinkedIn drafts without blocking a current draft', async () => {
  const db = database(':memory:'), app = Fastify(), store = new Store(db);
  const now = Date.now();
  outreach(app, store, {now: () => now});
  const write = (path: string, payload: object, method: 'POST' | 'PUT' = 'POST') =>
    app.inject({method, url: '/api/v1' + path, payload});
  try {
    const company = 'Example Health';
    const {id} = (await write('/people', {company, name: 'Alex Example', relationship: 'public'})).json();
    db.prepare("INSERT INTO app_settings (key,value_json) VALUES ('outreach_drafts_hidden_before',?)").run(String(now));
    db.prepare(`INSERT INTO messages (id,contact_id,channel,direction,state,body,created_at) VALUES ('archived',?,'linkedin','out','draft','Older text',?)`).run(id, now - 1);
    await write('/targets', {company, signal: {kind: 'launch', url: 'https://example.com/launch', text: 'Python data pipelines.', observedAt: now}}, 'PUT');
    const draft = await write(`/contacts/${id}/draft`, {intent: 'hiring_inquiry', channel: 'linkedin'});
    assert.equal(draft.statusCode, 200, draft.body);
    const [contact] = (await app.inject('/api/v1/people')).json().people;
    assert.equal(contact.messages[0].id, draft.json().id);
    assert.deepEqual(contact.archivedDrafts, [{id: 'archived', subject: null, body: 'Older text', created_at: now - 1}]);
  } finally { await app.close(); db.close(); }
});

test('People: a LinkedIn note about a job goes to the ✦ Studio draft button', async () => {
  const db = database(':memory:'), store = new Store(db), app = Fastify();
  store.enqueue('import', 'manual', 'acme', {title: 'Data Engineer', company: 'Acme Payroll', location: 'US', text: JD});
  await new Worker(store).run(store.claim('t')!); const jobId = store.jobs()[0].id;
  outreach(app, store);
  try {
    const {id} = (await app.inject({method: 'POST', url: '/api/v1/people', payload: {company: 'Acme Payroll', name: 'Jo Lee', relationship: 'public', email: 'jo@acmepayroll.com', jobId}})).json();
    const li = await app.inject({method: 'POST', url: `/api/v1/contacts/${id}/draft`, payload: {intent: 'posted_role', channel: 'linkedin', jobId}});
    assert.deepEqual([li.statusCode, /✦ Studio draft/.test(li.json().message)], [409, true]);
    assert.equal((db.prepare('SELECT count(*) n FROM messages').get() as any).n, 0, 'nothing drafted');
  } finally { await app.close(); db.close(); }
});

test('company-only outreach matches data integration described in plain language and keeps the original source', async () => {
  const db = database(':memory:'), app = Fastify(), store = new Store(db);
  outreach(app, store, {ask: async () => { throw new Error('no model expected'); }});
  const post = (url: string, payload: object, method: 'POST' | 'PUT' = 'POST') => app.inject({method, url: '/api/v1' + url, payload});
  const text = 'Its public launch describes unifying claims, EHR, pharmacy, lab and hospital feeds into a canonical record.';
  const url = 'https://example.com/launch';
  try {
    assert.ok(startupSignalSkills(text).has('data integration'));
    assert.ok(startupSignalSkills('The product connects to dental practice software.').has('data integration'));
    assert.ok(!startupSignalSkills('We bring people together. Read our privacy policy about your data.').has('data integration'));
    const company = 'Example Health';
    const signal = {kind: 'launch', text, url, observedAt: Date.now() - 1000};
    assert.equal((await post('/targets', {company, signal}, 'PUT')).statusCode, 200);
    const targets = (await app.inject({url: '/api/v1/targets'})).json().targets;
    assert.ok(targets[0].projectMap.some((item: {matches: string[]}) => item.matches.includes('data integration')));
    const {id} = (await post('/people', {company, name: 'Alex Example', relationship: 'public'})).json();
    const result = await post(`/contacts/${id}/draft`, {intent: 'hiring_inquiry', channel: 'linkedin'});
    assert.equal(result.statusCode, 200, result.body);
    assert.equal(result.json().evidence.excerpt, text);
    assert.equal(result.json().evidence.sourceUrl, url);
    assert.ok(result.json().evidence.claimId.startsWith('copperfern.'));
    const people = (await app.inject({url: '/api/v1/people'})).json().people;
    assert.equal(people[0].messages[0].state, 'draft');
    assert.equal(people[0].messages[0].sent_at, null);
  } finally { await app.close(); db.close(); }
});

test('a stealth signal produces a sourced brief, a draft and a reminder before any job exists', async () => {
  const db = database(':memory:'), store = new Store(db), app = Fastify();
  let time = new Date(2026, 10, 9, 10).getTime();
  outreach(app, store, {now: () => time, ask: async () => { throw new Error('no model expected'); }});
  tracking(app, store, () => time);
  insightRoutes(app, store);
  const post = (url: string, payload: object, method: 'POST' | 'PUT' = 'POST') => app.inject({method, url: '/api/v1' + url, payload});
  const get = async (url: string) => (await app.inject({url: '/api/v1' + url})).json();
  const company = 'Undisclosed Care Integration';
  try {
    const base = {company, signal: {kind: 'stealth', text: 'Own Python, SQL and Airflow pipelines', observedAt: time - 1}};
    assert.equal((await post('/targets', base, 'PUT')).statusCode, 400, 'an intermediary is required');
    const target = await post('/targets', {...base, signal: {...base.signal, intermediary: 'Jane Doe'}}, 'PUT');
    assert.equal(target.statusCode, 200, target.body);
    const key = encodeURIComponent(target.json().companyKey);
    const brief = await post(`/targets/${key}/brief`, {});
    assert.equal(brief.statusCode, 200, brief.body);
    assert.equal(brief.json().brief.jobs, 0);
    assert.equal(brief.json().brief.facts.product, null, 'an intro cannot establish a public fact');
    const {id: person} = (await post('/people', {company, name: 'Jane Doe', relationship: 'recruiter'})).json();
    assert.equal((await post(`/contacts/${person}/draft`, {channel: 'linkedin', intent: 'posted_role'})).statusCode, 422);
    const response = await post(`/contacts/${person}/draft`, {channel: 'linkedin', intent: 'hiring_inquiry'});
    assert.equal(response.statusCode, 200, response.body);
    const {id: draft, evidence} = response.json();
    assert.ok(evidence.claimId);
    assert.equal(evidence.excerpt, base.signal.text);
    assert.equal((await post(`/contacts/${person}/draft`, {channel: 'linkedin', intent: 'hiring_inquiry'})).statusCode, 409);
    assert.equal((await get('/today')).unsent[0].id, draft);
    await post(`/messages/${draft}/state`, {state: 'copied'});
    assert.equal((await get('/insights')).startupOutreach.length, 0, 'copy is not a send');
    await post(`/messages/${draft}/state`, {state: 'sent'});
    assert.equal((await post(`/contacts/${person}/draft`, {channel: 'linkedin', intent: 'follow_up'})).statusCode, 409);
    time += 7 * 86400000;
    assert.equal((await get('/today')).followups[0].contact_name, 'Jane Doe');
    assert.deepEqual((await get('/insights')).outreachByChannel, [
      {channel: 'linkedin', contacted: 1, replied: 0, useful: 0, offered: 0, confirmed: 0, screens: 0},
    ]);
    for (const outcome of ['referral_offered', 'referred', 'screen']) {
      const result = await post(`/contacts/${person}/reply`, {channel: 'linkedin', outcome});
      assert.equal(result.statusCode, 200, result.body);
    }
    assert.deepEqual((await get('/insights')).outreachByChannel, [
      {channel: 'linkedin', contacted: 1, replied: 1, useful: 1, offered: 1, confirmed: 1, screens: 1},
    ]);
    assert.equal((await get('/today')).followups.length, 0);
    assert.deepEqual((await get('/insights')).startupOutreach, [{source: 'stealth', contacted: 1, replied: 1, qualified: 1, referred: 1, applications: 0, interviews: 0}]);
    store.enqueue('import', 'manual', 'revealed', {title: 'Data Engineer', company: 'Revealed Care', location: 'US', text: JD});
    await new Worker(store).run(store.claim('startup-test')!);
    const job = store.jobs()[0];
    assert.equal((await post('/targets', {company, jobLink: {id: job.id, evidence: ''}}, 'PUT')).statusCode, 400);
    assert.equal((await post('/targets', {company, jobLink: {id: job.id, evidence: 'Jane confirmed the employer name in her reply.'}}, 'PUT')).statusCode, 200);
    const g = (await get('/targets')).targets[0];
    assert.deepEqual([g.company, g.roles[0].id, g.people[0].id], [company, job.id, person]);
    store.event(job.id, 'submitted', {evidence: 'user_report'});
    store.event(job.id, 'status', {status: 'interviewing'});
    assert.deepEqual((await get('/insights')).startupOutreach, [{source: 'stealth', contacted: 1, replied: 1, qualified: 1, referred: 1, applications: 1, interviews: 1}]);
  } finally { await app.close(); db.close(); }
});

test('People, replies and targets', async () => {
  const db = database(':memory:'), store = new Store(db);
  store.enqueue('import', 'manual', 'acme', {title: 'Data Engineer', company: 'Acme Payroll', location: 'US', text: JD});
  await new Worker(store).run(store.claim('t')!); const jobId = store.jobs()[0].id;
  let reply: (prompt: string) => any = () => null;
  const app = Fastify(); outreach(app, store, {ask: async p => reply(p)}); tracking(app, store);
  const post = (url: string, payload: object, method: 'POST' | 'PUT' | 'PATCH' = 'POST') => app.inject({method, url, payload});
  try {
    // People: merged by email, profile link or name at the same company; shared mailboxes refused.
    const a = (await post('/api/v1/people', {company: 'Acme Payroll', name: 'Jane Doe', role: 'Engineering Manager', relationship: 'public', profileUrl: 'https://www.linkedin.com/in/janedoe/'})).json();
    assert.deepEqual((await post('/api/v1/people', {company: 'Acme Payroll Inc.', name: 'Jane D.', relationship: 'public', profileUrl: 'https://linkedin.com/in/janedoe'})).json(), {id: a.id, merged: true}, 'same profile link, same company');
    assert.equal((await post(`/api/v1/jobs/${jobId}/contacts`, {name: 'jane doe', relationship: 'public', email: 'jane@acmepayroll.com'})).json().id, a.id, 'same name from the job page');
    assert.equal((await post('/api/v1/people', {company: 'Acme Payroll', name: 'Careers', relationship: 'recruiter', email: 'careers@acmepayroll.com'})).statusCode, 400, 'careers@ is not a person');
    const b = (await post('/api/v1/people', {company: 'Acme Payroll', name: 'Raj Patel', role: 'Recruiter', relationship: 'recruiter', jobId})).json();
    assert.equal((db.prepare('SELECT count(*) n FROM contacts').get() as any).n, 2);

    // A message to Jane, then marked sent.
    const d = {id: 'm-jane'}; db.prepare("INSERT INTO messages (id,job_id,contact_id,channel,direction,state,body,created_at) VALUES ('m-jane',?,?,'email','out','draft','Hi Jane',1)").run(jobId, a.id);
    assert.equal((await post(`/api/v1/messages/${d.id}/state`, {state: 'sent'})).statusCode, 200);
    const people = (await app.inject({url: '/api/v1/people'})).json().people, jane = people.find((p: any) => p.id === a.id);
    assert.match(jane.next, /Wait for a reply/); assert.equal(jane.company, 'Acme Payroll');

    // A reply stops the follow-up for her message.
    assert.equal((db.prepare("SELECT count(*) n FROM followups WHERE contact_id=? AND state='pending'").get(a.id) as any).n, 1);
    await post(`/api/v1/contacts/${a.id}/reply`, {channel: 'linkedin'});
    assert.equal((db.prepare("SELECT count(*) n FROM followups WHERE contact_id=? AND state='pending'").get(a.id) as any).n, 0);
    assert.match((await app.inject({url: '/api/v1/people'})).json().people.find((p: any) => p.id === a.id).next, /replied/);

    await post(`/api/v1/contacts/${b.id}`, {doNotContact: true}, 'PATCH');

    // Targets: one per company; next step from what's true; a company with nothing sourced can't get a draft.
    await post('/api/v1/targets', {company: 'Acme Payroll'}, 'PUT'); await post('/api/v1/targets', {company: 'Acme Payroll, Inc.', status: 'reach_out'}, 'PUT');
    await post('/api/v1/targets', {company: 'Quiet Startup'}, 'PUT');
    const t = (await app.inject({url: '/api/v1/targets'})).json().targets;
    assert.equal(t.length, 2, 'no duplicate targets');
    const acme = t.find((x: any) => x.company === 'Acme Payroll');
    assert.deepEqual([acme.status, acme.roles.length, acme.people.length, acme.next], ['reach_out', 1, 2, 'Prepare the resume for Data Engineer']);
    assert.equal(t.find((x: any) => x.company === 'Quiet Startup').next, 'Build or refresh the company brief');
  } finally { await app.close(); db.close(); }
});

test('Project map: your facts that share skills with a company\'s postings, with what matched', async () => {
  const {projectMap} = await import('../../apps/server/src/outreach.ts');
  const m = projectMap([{term: 'airflow', postings: 3}, {term: 'python', postings: 2}, {term: 'cobol', postings: 5}]);
  assert.ok(m.length > 0 && m.length <= 3);
  for (const x of m) { assert.ok(x.matches.every((t: string) => ['airflow', 'python'].includes(t)), 'only stack terms you have'); assert.ok(x.where && x.text); }
});

test('LinkedIn people searches for a company: your school, your past employers, by title', async () => {
  const db = database(':memory:'), store = new Store(db);
  store.enqueue('import', 'manual', 'zed', {title: 'Data Engineer', company: 'Zed Labs', location: 'US', text: JD.replace(/Acme Payroll/g, 'Zed Labs')});
  await new Worker(store).run(store.claim('t')!); const jobId = store.jobs()[0].id;
  const app = Fastify(); outreach(app, store, {ask: async () => null});
  try {
    const links = (await app.inject({url: '/api/v1/people/links?company=Zed%20Labs'})).json().links;
    const link = (label: string) => new URL(links.find((l: any) => l.label === label).url).searchParams;
    assert.deepEqual([link('Example State University').get('company'), link('Example State University').get('schoolFreetext')], ['Zed Labs', 'Example State University'], 'people at the company now, from your school (the parameter LinkedIn reads)');
    assert.deepEqual([link('Copperfern').get('company'), link('Copperfern').get('keywords')], ['Zed Labs', '"Copperfern"'], 'at the company now, who used to work where you did (not people at Copperfern)');
    assert.deepEqual([link('recruiter').get('company'), link('recruiter').get('titleFreeText')], ['Zed Labs', 'recruiter']);
  } finally { await app.close(); db.close(); }
});

test('Message templates per job: five kinds with {{FirstName}}, each checked; an unsafe draft gets a checked fallback', async () => {
  const db = database(':memory:'), store = new Store(db);
  store.enqueue('import', 'manual', 'tw', {title: 'Software Engineer', company: 'Twitch', location: 'US', text: JD.replace(/Acme Payroll/g, 'Twitch')});
  await new Worker(store).run(store.claim('t')!); const jobId = store.jobs()[0].id;
  let calls = 0;
  const app = Fastify(); outreach(app, store, {ask: async p => { calls++;
    const fact = /CANDIDATE FACTS:[\s\S]*?\n- ([^\n(]+)/.exec(p)![1].trim(), ev = fact.split(/\s+/).slice(0, 10).join(' ');
    const ok = (kind: string) => ({kind, note: `Hi {{FirstName}}, I saw Twitch builds payroll software for independent restaurants. ${fact.slice(0, 120)}. Would you refer me?`, message: `Hi {{FirstName}}, I saw Twitch builds payroll software for independent restaurants. ${fact}. Would you refer me for this role, or point me to the right person?`, reason: 'builds payroll software for independent restaurants', evidence: ev});
    return {templates: [ok('school'), ok('company'), ok('recruiter'), {...ok('engineer'), message: 'Hi {{FirstName}}, I cut costs 97% at Twitch. Chat?'}, ok('general')]}; }});
  try {
    assert.deepEqual((await app.inject({url: `/api/v1/jobs/${jobId}/outreach/templates`})).json(), {templates: null, writing: false});
    const r = (await app.inject({method: 'POST', url: `/api/v1/jobs/${jobId}/outreach/templates`, payload: {}})).json();
    assert.deepEqual(r.templates.map((t: any) => [t.kind, !!t.note]), [['school', true], ['company', true], ['recruiter', true], ['engineer', true], ['general', true]]);
    assert.equal(r.templates[3].fallback, true);
    assert.doesNotMatch(r.templates[3].message, /97%/);
    assert.equal(calls, 2, 'one rewrite for the bad one');
    assert.ok(r.templates[0].note.startsWith('Hi {{FirstName}},') && r.templates[0].note.length <= 300);
    const list = (await app.inject({url: '/api/v1/outreach/templates'})).json().jobs;
    assert.deepEqual([list[0].company, list[0].templates.length], ['Twitch', 5], 'the extension sees only checked templates');
    const f = async (qs: string) => (await app.inject({url: `/api/v1/outreach/for?${qs}`})).json();
    const tw = await f('company=Twitch%20Interactive');
    assert.deepEqual([tw.why, tw.matched.map((x: any) => x.jobId), tw.matched[0].templates.length, tw.others.length], ['they work at Twitch', [jobId], 5, 0], 'a profile at Twitch picks the Twitch job');
    const other = await f('company=Stripe');
    assert.deepEqual([other.why, other.matched, other.others.map((x: any) => x.jobId)], [null, [], [jobId]], 'someone at another company gets no drafts picked for them');
    assert.equal((await f(`jobId=${jobId}`)).why, 'this job page');
    // The LinkedIn button: job, who they are and format from what the page shows; first name only.
    const d = async (body: object) => (await app.inject({method: 'POST', url: '/api/v1/outreach/linkedin-draft', payload: body})).json();
    const rec = await d({name: 'Amy Martinez (She/Her)', headline: 'Technical Recruiter at Twitch', company: 'Twitch', box: 'note'});
    assert.deepEqual([rec.jobWhy, rec.kind, rec.why, rec.subject, rec.text.startsWith('Hi Amy,')], ['they work at Twitch', 'recruiter', 'they recruit for Twitch', null, true]);
    const alum = await d({name: 'Bo Li', headline: 'Software Engineer at Twitch', profileText: 'Experience Software Engineer Twitch 2018 - 2022 Education Example State University', box: 'inmail'});
    assert.deepEqual([alum.jobWhy, alum.kind, alum.why, typeof alum.subject], ['they work at Twitch', 'school', 'their profile shows Example State University', 'string']);
    const elsewhere = await d({name: 'Aaron B', headline: 'Senior Talent Acquisition Partner @ Copperfern', profileText: 'Software Engineer at Twitch from 2018', box: 'inmail', searchCompany: 'Twitch'});
    assert.deepEqual([elsewhere.needJob, elsewhere.current, elsewhere.jobs[0].company], [true, 'Copperfern', 'Twitch'], 'someone at another company gets a picker (the searched company first), never a guessed draft');
    const eng = await app.inject({method: 'POST', url: '/api/v1/outreach/linkedin-draft', payload: {name: 'Cy Doe', headline: 'Software Engineer at Twitch', company: 'Twitch', box: 'message'}});
    assert.equal(eng.json().kind, 'engineer', 'the checked engineer fallback fits, without inventing a shared school');
    assert.deepEqual([(await d({name: 'Ana Ruiz', headline: 'Product Marketing Manager at Twitch', company: 'Twitch', box: 'note'})).kind, (await d({name: 'Ana Ruiz', headline: 'Product Marketing Manager at Twitch', company: 'Twitch', box: 'note'})).why], ['general', 'no shared school or employer on their profile'], 'neither a recruiter nor an engineer: the general template');
    assert.equal((await d({name: 'Cy Doe', headline: 'Software Engineer at Twitch', company: 'Twitch', box: 'message', kind: 'school'})).why, 'you picked it');
    const filtered = await d({name: 'Di Ng', headline: 'Software Engineer at Twitch', company: 'Twitch', box: 'note', searchSchool: 'Example State University'});
    assert.deepEqual([filtered.kind, filtered.why], ['school', 'their profile shows Example State University'], 'from a search filtered to your school, though their card never says it');
  } finally { await app.close(); db.close(); }
});

test('LinkedIn button: the note is written for the person from their name and headline; one that fails a check falls back to the template', async () => {
  const db = database(':memory:'), store = new Store(db);
  store.enqueue('import', 'manual', 'tw', {title: 'Software Engineer', company: 'Twitch', location: 'US', text: JD.replace(/Acme Payroll/g, 'Twitch')});
  await new Worker(store).run(store.claim('t')!);
  const prompts: string[] = []; let personal = (p: string): any => null;
  const app = Fastify(); outreach(app, store, {ask: async p => { prompts.push(p);
    const fact = /CANDIDATE FACTS:[\s\S]*?\n- ([^\n(]+)/.exec(p)![1].trim();
    if (p.startsWith('Write one LinkedIn')) return personal(fact);
    const ok = (kind: string) => ({kind, note: `Hi {{FirstName}}, I am applying for the Software Engineer role at Twitch. ${fact.slice(0, 100)}. Would you refer me?`, message: `Hi {{FirstName}}, I am applying for the Software Engineer role at Twitch. ${fact}. Would you refer me for this role, or point me to the right person?`});
    return {templates: [ok('school'), ok('company'), ok('recruiter'), ok('engineer')]}; }});
  const d = (body: object) => app.inject({method: 'POST', url: '/api/v1/outreach/linkedin-draft', payload: {company: 'Twitch', box: 'note', ...body}}).then(r => r.json());
  try {
    // No templates yet: a quick note at once, with no model call; the job's templates are written meanwhile.
    const jobId = store.jobs()[0].id;
    const bare = await d({name: 'Andrew Courtemanche', headline: 'Engineering Manager, Security Platform at Twitch'});
    assert.deepEqual([bare.label, bare.text], ['Quick note', "Hi Andrew, I'm interested in the Software Engineer role at Twitch and would be really grateful for a referral if it seems like a fit. Thanks!"]);
    // Once you've applied, the quick note says so (one employer's said "I'm interested" after you applied).
    await new Promise(r => setTimeout(r, 50)); // the templates the first press started writing, before you applied
    const shown = async () => (await app.inject({url: `/api/v1/jobs/${jobId}/outreach/templates`})).json().templates;
    assert.ok((await shown()).length);
    store.event(jobId, 'submitted', {evidence: 'user_report'});
    assert.equal(await shown(), null, 'the job page never shows the ones that still say you are applying (Dec 23)');
    assert.equal((await d({name: 'Natalya Rodriguez', headline: 'Senior Technical Recruiter at Twitch', jobId})).text, "Hi Natalya, I just applied for the Software Engineer role at Twitch. If it looks like a fit, would you be open to referring me or passing my application to the team? Thanks!");
    // Templates written before you applied are out of date: the quick note came instead of them, and
    // they're written again saying you applied.
    await new Promise(r => setTimeout(r, 50));
    assert.ok(prompts.some(x => x.includes('I have already applied')), 'rewritten saying you applied');
    db.prepare("DELETE FROM job_events WHERE job_id=? AND kind='submitted'").run(jobId);
    await app.inject({method: 'POST', url: `/api/v1/jobs/${jobId}/outreach/templates`, payload: {}});
    personal = fact => ({text: `Hi {{FirstName}}, I saw you lead the Security Platform team. I'm applying for the Software Engineer role at Twitch. ${fact.slice(0, 90)}. Would you refer me?`});
    // Pressing the button fills the ready template at once: no note is written for the person unless asked.
    const quick = await d({name: 'Andrew Courtemanche', headline: 'Engineering Manager, Security Platform at Twitch'});
    assert.deepEqual([quick.personal, quick.kind, quick.text.startsWith('Hi Andrew, I am applying for the Software Engineer role at Twitch.'), prompts.some(x => x.startsWith('Write one LinkedIn'))], [false, 'engineer', true, false]);
    const before = prompts.length;
    for (const name of ['Jordan Example', 'Taylor Example']) {
      const next = await d({name, headline: 'Engineer at Twitch'});
      assert.equal(next.text.startsWith(`Hi ${name.split(' ')[0]}, I am applying`), true);
      assert.equal(next.personal, false);
    }
    assert.equal(prompts.length, before, 'each new profile reuses the job template without another model call');
    const r = await d({name: 'Andrew Courtemanche', headline: 'Engineering Manager, Security Platform at Twitch', personal: true});
    assert.deepEqual([r.personal, r.text.startsWith('Hi Andrew, I saw you lead the Security Platform team.')], [true, true]);
    const p = prompts.find(x => x.startsWith('Write one LinkedIn'))!;
    assert.match(p, /Andrew Courtemanche \(their LinkedIn headline: "Engineering Manager, Security Platform at Twitch"\)/);
    assert.match(p, /first person \("I"\), never "the candidate"/);
    assert.match(p, /The goal is a referral/); assert.match(p, /one short clause about their role or team/);
    personal = () => ({text: 'Hi {{FirstName}}, I know the candidate through Copperfern. The candidate cut costs 97%. Would you refer them?'});
    const bad = await d({name: 'Andrew Courtemanche', headline: 'Engineering Manager at Twitch', personal: true});
    assert.deepEqual([bad.personal, bad.text.startsWith('Hi Andrew, I am applying for the Software Engineer role at Twitch.')], [false, true], 'an invented number and "the candidate" fall back to the template');
  } finally { await app.close(); db.close(); }
});

test('LinkedIn outreach history: a sent message is recorded with a follow-up; no second first message; follow-up when due; others at the company flagged', async () => {
  const db = database(':memory:'), store = new Store(db);
  store.enqueue('import', 'manual', 'tw', {title: 'Software Engineer', company: 'Twitch', location: 'US', text: JD.replace(/Acme Payroll/g, 'Twitch')});
  await new Worker(store).run(store.claim('t')!); const jobId = store.jobs()[0].id;
  let t = Date.UTC(2026, 10, 10, 15);
  const app = Fastify(); outreach(app, store, {now: () => t, ask: async () => ({templates: ['school', 'company', 'recruiter', 'engineer'].map(kind => ({kind, note: 'Hi {{FirstName}}, I am applying for the Software Engineer role at Twitch. Would you refer me?', message: 'Hi {{FirstName}}, I am applying for the Software Engineer role at Twitch. Would you refer me?'}))})});
  try {
    const draft = (b: object) => app.inject({method: 'POST', url: '/api/v1/outreach/linkedin-draft', payload: {headline: 'Software Engineer at Twitch', company: 'Twitch', box: 'message', ...b}}).then(r => r.json());
    const sent = (b: object) => app.inject({method: 'POST', url: '/api/v1/outreach/linkedin-sent', payload: {jobId, box: 'message', headline: 'Software Engineer at Twitch', ...b}}).then(r => r.json());
    const first = await draft({name: 'Amy Martinez', profileUrl: 'https://www.linkedin.com/in/amy/'});
    assert.deepEqual([first.stop, first.warnings, first.text.startsWith('Hi Amy,')], [undefined, [], true]);
    const r = await sent({name: 'Amy Martinez', profileUrl: 'https://www.linkedin.com/in/amy/', kind: first.kind, text: 'Hi Amy, edited by me.', wording: first.wording, draft: first.text});
    // Which wording it started from, and that you changed it.
    const said = JSON.parse((db.prepare("SELECT details_json d FROM job_events WHERE kind='message_sent' ORDER BY rowid DESC LIMIT 1").get() as any).d);
    assert.deepEqual([said.wording, said.edited], [first.wording, true]); assert.ok(first.wording);
    assert.equal(r.ok, true);
    const m = db.prepare("SELECT channel, state, body, sent_at FROM messages WHERE id=?").get(r.messageId) as any;
    assert.deepEqual([m.channel, m.state, m.body, m.sent_at], ['linkedin', 'sent', 'Hi Amy, edited by me.', t], 'the text as you sent it');
    assert.equal((db.prepare("SELECT count(*) n FROM followups WHERE contact_id=? AND state='pending'").get(r.contactId) as any).n, 1, 'a follow-up in Today');
    const again = await draft({name: 'Amy Martinez', profileUrl: 'https://www.linkedin.com/in/amy'});
    assert.match(again.stop, /You messaged Amy Martinez on Nov 10 about Software Engineer\. Follow up after Nov 17/);
    assert.ok((await draft({name: 'Amy Martinez', force: true})).text, 'Draft anyway');
    const other = await draft({name: 'Bo Li', profileUrl: 'https://www.linkedin.com/in/bo/'});
    assert.deepEqual(other.warnings, ["You're already writing to Amy Martinez at Twitch (no reply yet)."]);
    t += 8 * 86400000;
    const fu = await draft({name: 'Amy Martinez'});
    assert.deepEqual([fu.kind, fu.text.startsWith('Hi Amy, just following up on my note about the Software Engineer role at Twitch')], ['followup', true]);
    await sent({name: 'Amy Martinez', kind: 'followup', text: fu.text});
    assert.equal((db.prepare("SELECT count(*) n FROM followups WHERE contact_id=? AND state='pending'").get(r.contactId) as any).n, 0, 'the reminder closes once you follow up');
    assert.match((await draft({name: 'Amy Martinez'})).stop, /twice with no reply/);
    const people = (await app.inject({url: '/api/v1/people'})).json().people;
    assert.deepEqual(people.filter((p: any) => p.name === 'Amy Martinez').map((p: any) => p.messages.length), [2], 'one person, both messages');
  } finally { await app.close(); db.close(); }
});

test('LinkedIn limits: notes counted per month, requests per week; out of notes suggests a request without a note; Premium has no note limit', async () => {
  const db = database(':memory:'), store = new Store(db);
  store.enqueue('import', 'manual', 'tw', {title: 'Software Engineer', company: 'Twitch', location: 'US', text: JD.replace(/Acme Payroll/g, 'Twitch')});
  await new Worker(store).run(store.claim('t')!); const jobId = store.jobs()[0].id;
  const app = Fastify(); outreach(app, store, {ask: async () => ({templates: ['school', 'company', 'recruiter', 'engineer'].map(kind => ({kind, note: 'Hi {{FirstName}}, I am applying for the Software Engineer role at Twitch. Would you refer me?', message: 'Hi {{FirstName}}, I am applying for the Software Engineer role at Twitch. Would you refer me?'}))})});
  try {
    const call = (method: any, url: string, payload?: object) => app.inject({method, url, payload}).then(r => r.json());
    await call('PUT', '/api/v1/outreach/linkedin-limits', {notesLimit: 2});
    for (const n of ['Ann One', 'Ben Two']) await call('POST', '/api/v1/outreach/linkedin-sent', {jobId, name: n, box: 'note', kind: 'engineer', text: `Hi ${n}`});
    await call('POST', '/api/v1/outreach/linkedin-invite', {});
    assert.deepEqual(await call('GET', '/api/v1/outreach/linkedin-limits'), {premium: false, notesUsed: 2, notesLimit: 2, invitesUsed: 3, invitesLimit: 100}, 'a request without a note counts toward the week');
    const out = await call('POST', '/api/v1/outreach/linkedin-draft', {name: 'Cy Three', headline: 'Engineer at Twitch', company: 'Twitch', box: 'note'});
    assert.match(out.stop, /No notes left this month \(2 of 2 used\)\. Send the request without a note/);
    const msg = await call('POST', '/api/v1/outreach/linkedin-draft', {name: 'Cy Three', headline: 'Engineer at Twitch', company: 'Twitch', box: 'message'});
    assert.equal(msg.stop, undefined, 'messages are not limited by notes');
    const prem = await call('POST', '/api/v1/outreach/linkedin-draft', {name: 'Cy Three', headline: 'Engineer at Twitch', company: 'Twitch', box: 'note', premiumSeen: true});
    assert.deepEqual([prem.stop, prem.limits.notesLimit, prem.limits.premium], [undefined, null, true], 'InMail credits seen: Premium, no note limit');
  } finally { await app.close(); db.close(); }
});

test('LinkedIn button: failed drafts recover without unsupported claims, keeping what passed before', async () => {
  const db = database(':memory:'), store = new Store(db);
  store.enqueue('import', 'manual', 'tw', {title: 'Software Engineer', company: 'Twitch', location: 'US', text: `${JD.replace(/Acme Payroll/g, 'Twitch')} Pipelines run in Domo.`});
  await new Worker(store).run(store.claim('t')!); const jobId = store.jobs()[0].id;
  const good = (kind: string) => ({kind, note: 'Hi {{FirstName}}, I am applying for the Software Engineer role at Twitch. Would you refer me?', message: 'Hi {{FirstName}}, I am applying for the Software Engineer role at Twitch. Would you refer me?'});
  const bad = (kind: string) => ({...good(kind), message: kind === 'engineer' ? 'Hi {{FirstName}}, I applied for the Software Engineer role at Twitch and have built pipelines in Domo for years. Chat?' : 'Hi {{FirstName}}, I cut costs 97% at Twitch. Chat?'});
  let round = 0, prompts: string[] = [];
  const app = Fastify(); outreach(app, store, {ask: async (p: string) => { prompts.push(p); return {templates: round === 0 ? [good('company'), bad('school'), bad('recruiter'), bad('engineer')] : [bad('company'), good('engineer')]}; }});
  try {
    const d = async (b: object) => (await app.inject({method: 'POST', url: '/api/v1/outreach/linkedin-draft', payload: {name: 'Cy Doe', headline: 'Software Engineer at Twitch', company: 'Twitch', box: 'note', ...b}})).json();
    await app.inject({method: 'POST', url: `/api/v1/jobs/${jobId}/outreach/templates`, payload: {}}); // written ahead
    const first = await d({});
    assert.deepEqual([first.kind, first.jobId], ['engineer', jobId], 'the checked fallback fits the person');
    assert.doesNotMatch(first.text, /Domo|97%/, 'neither unsupported tools nor invented numbers survive recovery');
    assert.match(prompts[1], /engineer: it names Domo from the posting, which your facts never mention: do not mention Domo at all/, 'a tool only the posting names is caught and named in the retry');
    round = 1;
    const again = await d({jobId, rewrite: true});
    assert.deepEqual([again.kind, again.text.startsWith('Hi Cy,')], ['engineer', true], 'written again, the engineer draft fits');
    assert.equal((await d({jobId, kind: 'company'})).kind, 'company', 'the ex-colleague draft that passed before is kept');
  } finally { await app.close(); db.close(); }
});

test('LinkedIn sent: the same text to the same person twice within 10 minutes is one message', async () => {
  const db = database(':memory:'), store = new Store(db);
  store.enqueue('import', 'manual', 'tw', {title: 'Software Engineer', company: 'Twitch', location: 'US', text: JD});
  await new Worker(store).run(store.claim('t')!); const jobId = store.jobs()[0].id;
  const app = Fastify(); outreach(app, store, {});
  try {
    const sent = (text: string) => app.inject({method: 'POST', url: '/api/v1/outreach/linkedin-sent', payload: {jobId, name: 'Melissa Sletten', headline: 'Engineer at Twitch', box: 'inmail', text}}).then(r => r.json());
    const a = await sent('Hi Melissa, hello.'), b = await sent('Hi Melissa, hello.');
    assert.deepEqual([b.duplicate, b.messageId], [true, a.messageId]);
    await sent('Hi Melissa, a different message.');
    assert.equal((db.prepare("SELECT count(*) n FROM messages WHERE channel='linkedin'").get() as any).n, 2);
  } finally { await app.close(); db.close(); }
});

// The first message has one work link. A follow-up keeps the role and its posting link in the same thread.
test('Email drafts: posting link, clear ask and your links; the follow-up gives one reason', async () => {
  const db = database(':memory:'), store = new Store(db), app = Fastify(); let t = Date.now();
  store.enqueue('import', 'manual', 'acme', {title: 'Data Engineer', company: 'Acme Payroll', location: 'US', text: JD, url: 'https://job-boards.greenhouse.io/acme/jobs/7'});
  await new Worker(store).run(store.claim('t')!); const job = store.jobs()[0];
  outreach(app, store, {now: () => t});
  const post = (path: string, payload: object) => app.inject({method: 'POST', url: '/api/v1' + path, payload});
  try {
    const {id} = (await post('/people', {company: 'Acme Payroll', name: 'Dana Smith', relationship: 'public', email: 'dana@acme.example'})).json();
    const r = await post(`/contacts/${id}/draft`, {intent: 'posted_role', channel: 'email', jobId: job.id});
    assert.equal(r.statusCode, 200, r.body);
    const m = db.prepare('SELECT * FROM messages WHERE id=?').get(r.json().id) as any;
    assert.match(m.body, /^Hi Dana, /);
    assert.match(m.body, /Would you be open to a brief conversation about the role/);
    assert.doesNotMatch(m.body, /The posting mentioned/);
    assert.ok(m.body.includes(`The posting: ${job.url}`), m.body);
    assert.ok(!m.body.includes('.”.'), 'one full stop after a quoted sentence');
    assert.match(m.body, /\n\nThanks,\n\S+\nhttps:\/\/\S+$/);
    db.prepare("UPDATE messages SET state='sent', sent_at=? WHERE id=?").run(t, m.id);
    t += 10 * 86400000;
    const f = await post(`/contacts/${id}/draft`, {intent: 'follow_up', channel: 'email'});
    assert.equal(f.statusCode, 200, f.body);
    const fu = (db.prepare('SELECT body FROM messages WHERE id=?').get(f.json().id) as any).body;
    assert.match(fu, /follow up on my earlier note about the Data Engineer role\. I am still interested, and I think my work at .+ could be useful to the team\./);
    assert.equal((fu.match(/https?:\/\//g) || []).length, 1, 'follow-up links only to the posting');
    assert.ok(fu.includes(`The posting: ${job.url}`), 'the job link in the follow-up too (owner, Dec 8)');
  } finally { await app.close(); db.close(); }
});

// Freelance pitch (crackcoldemail.vercel.app template 4): "An idea for <company>", the company's own
// sourced words, one proven fact, an offer to share ideas; never about a posted job.
test('Email drafts: a freelance pitch from a company signal, never for a posted job', async () => {
  const db = database(':memory:'), store = new Store(db), app = Fastify(); const now = Date.now();
  outreach(app, store, {now: () => now});
  const send = (method: 'POST' | 'PUT', path: string, payload: object) => app.inject({method, url: '/api/v1' + path, payload});
  try {
    const {id} = (await send('POST', '/people', {company: 'Brightloop', name: 'Sam Lee', relationship: 'public', email: 'sam@brightloop.example'})).json();
    await send('PUT', '/targets', {company: 'Brightloop', signal: {kind: 'launch', url: 'https://brightloop.example/blog', text: 'We are rebuilding our Airflow pipelines in Python and SQL.', observedAt: now}});
    const r = await send('POST', `/contacts/${id}/draft`, {intent: 'client_idea', channel: 'email'});
    assert.equal(r.statusCode, 200, r.body);
    const m = db.prepare('SELECT subject, body FROM messages WHERE id=?').get(r.json().id) as any;
    assert.equal(m.subject, 'An idea for Brightloop');
    assert.match(m.body, /^Hi Sam, I came across Brightloop and read about what your team is building\. The description I saw mentioned “We are rebuilding our Airflow pipelines in Python and SQL”\./);
    assert.match(m.body, /sharing a few ideas for how I could help with this, on a freelance or contract basis\?/);
    assert.match(m.body, /\n\nThanks,\n\S+\nhttps:\/\/\S+$/);
  } finally { await app.close(); db.close(); }
});

test('Proof of work: a look at their homepage finds what any visitor sees, and the freelance pitch names the top two', async () => {
  const db = database(':memory:'), store = new Store(db), app = Fastify(); const now = Date.now(), asked: string[] = [];
  const site: Record<string, string> = {'https://brightloop.example/': `<html><head><title>Brightloop</title><meta name="viewport" content="width=device-width"></head>
    <body><img src="a.png"><img src="b.png" alt="Team"><a href="/pricing">Pricing</a><a href="/old">Old</a><a href="https://elsewhere.example/x">x</a></body></html>`,
    'https://brightloop.example/pricing': '<html></html>'};
  const get = async (u: string) => { asked.push(u); if (!(u in site)) throw new Error('Source returned HTTP 404.'); return {body: site[u], url: u}; };
  outreach(app, store, {now: () => now, get});
  const send = (method: 'POST' | 'PUT', path: string, payload: object) => app.inject({method, url: '/api/v1' + path, payload});
  try {
    const {id} = (await send('POST', '/people', {company: 'Brightloop', name: 'Sam Lee', relationship: 'public', email: 'sam@brightloop.example'})).json();
    const {companyKey: key} = (await send('PUT', '/targets', {company: 'Brightloop', signal: {kind: 'launch', url: 'https://brightloop.example/blog', text: 'We are rebuilding our Airflow pipelines in Python and SQL.', observedAt: now}})).json();
    const p = await send('POST', `/targets/${key}/proof`, {url: 'brightloop.example'});
    assert.equal(p.statusCode, 200, p.body);
    assert.deepEqual(p.json().findings, ['the homepage has no meta description, so search engines pick their own snippet', '1 of 2 images on the homepage have no alt text, which screen readers need',
      'there are no link-preview tags, so a shared link shows no title or image', 'a link on the homepage leads to a page that doesn\'t load (/old)']);
    assert.ok(!asked.some(u => u.includes('elsewhere')), 'only their own site is opened');
    const t = (await app.inject({url: '/api/v1/targets'})).json().targets[0];
    assert.equal(t.proof.findings.length, 4);
    const r = await send('POST', `/contacts/${id}/draft`, {intent: 'client_idea', channel: 'email'});
    const m = db.prepare('SELECT body, outreach_evidence FROM messages WHERE id=?').get(r.json().id) as any;
    assert.match(m.body, /I also took a quick look at your website and noticed that the homepage has no meta description, so search engines pick their own snippet, and 1 of 2 images on the homepage have no alt text, which screen readers need\. These are quick fixes/);
    assert.equal(JSON.parse(m.outreach_evidence).siteFindings.length, 2);
    assert.equal((await send('POST', `/targets/${key}/proof`, {url: 'http://localhost/'})).statusCode, 422, 'never a private address');
  } finally { await app.close(); db.close(); }
});

test('Product proof of work: one idea that quotes their page and passes the fact checks; it leads the freelance pitch', async () => {
  const db = database(':memory:'), store = new Store(db), app = Fastify(); const now = Date.now(), prompts: string[] = [];
  const docs = `<html><body><h1>Brightloop docs</h1><p>Brightloop lets data teams schedule Python pipelines and watch every run from one dashboard.</p>
    <p>Our REST API returns the status of each run, and webhooks tell you when a run fails. You can connect alerts to email today.</p>
    <p>${'Getting started takes a few steps: create a project, add a pipeline, and choose when it runs. '.repeat(4)}</p></body></html>`;
  const get = async (u: string) => { if (!u.includes('brightloop.example')) throw new Error('Source returned HTTP 404.'); return {body: docs, url: u}; };
  // First answer misquotes the page and invents a number: the retry fixes both, so the second one is kept.
  const answers = [{quote: 'Brightloop is the fastest pipeline tool on earth', idea: 'I could cut your costs by 9137 percent.'},
    {quote: 'webhooks tell you when a run fails', idea: 'I could build a small example that sends a failed-run webhook to a chat channel, with the setup written up for your docs.'}];
  outreach(app, store, {now: () => now, get, ask: async p => { prompts.push(p); return answers.shift(); }});
  const send = (method: 'POST' | 'PUT', path: string, payload: object) => app.inject({method, url: '/api/v1' + path, payload});
  try {
    const {id} = (await send('POST', '/people', {company: 'Brightloop', name: 'Sam Lee', relationship: 'public', email: 'sam@brightloop.example'})).json();
    const {companyKey: key} = (await send('PUT', '/targets', {company: 'Brightloop', signal: {kind: 'launch', url: 'https://brightloop.example/blog', text: 'We are rebuilding our Airflow pipelines in Python and SQL.', observedAt: now}})).json();
    const r = await send('POST', `/targets/${key}/idea`, {url: 'brightloop.example/docs'});
    assert.equal(r.statusCode, 200, r.body);
    assert.equal(r.json().idea.quote, 'webhooks tell you when a run fails');
    assert.match(prompts[1], /must be copied exactly from PAGE TEXT/); assert.match(prompts[1], /use no numbers/);
    // Only their public page goes to the model (it may be hosted): nothing from your facts or profile.
    const me = JSON.parse(readFileSync(join(KB, 'profile.json'), 'utf8')), f0 = JSON.parse(readFileSync(join(KB, 'facts.json'), 'utf8')).facts[0];
    for (const p of prompts) { assert.ok(!p.includes(me.name.preferred || me.name.first) && !p.includes(f0.how) && !/CANDIDATE FACTS/.test(p), 'no facts in the idea prompt'); }
    store.db.prepare("UPDATE targets SET proof_json=json_set(proof_json,'$.findings',json('[\"the homepage has no meta description, so search engines pick their own snippet\"]'),'$.checkedAt',1) WHERE company_key=?").run(key);
    const d = await send('POST', `/contacts/${id}/draft`, {intent: 'client_idea', channel: 'email'});
    const m = db.prepare('SELECT body FROM messages WHERE id=?').get(d.json().id) as any;
    assert.match(m.body, /Reading your page, I saw “webhooks tell you when a run fails”\. I could build a small example that sends a failed-run webhook[^\n]*\n\nI also took a quick look at your website/);
    // A second idea keeps the site findings; one that fails twice is not kept, and the earlier idea stays.
    answers.push({quote: 'nothing like the page at all here', idea: 'I could do it.'}, {quote: 'still not on the page anywhere', idea: 'I could do it.'});
    const bad = await send('POST', `/targets/${key}/idea`, {url: 'brightloop.example/docs'});
    assert.equal(bad.statusCode, 422); assert.match(bad.json().message, /No idea passed the checks/);
    const kept = JSON.parse((db.prepare('SELECT proof_json FROM targets WHERE company_key=?').get(key) as any).proof_json);
    assert.equal(kept.idea.quote, 'webhooks tell you when a run fails'); assert.equal(kept.findings.length, 1);
  } finally { await app.close(); db.close(); }
});

test('Email drafts: from an HN post, it says so and quotes one sentence of it, never the "Company | Place | Onsite" line', async () => {
  const db = database(':memory:'), store = new Store(db), app = Fastify(); const now = Date.now();
  outreach(app, store, {now: () => now});
  const send = (method: 'POST' | 'PUT', path: string, payload: object) => app.inject({method, url: '/api/v1' + path, payload});
  try {
    const {id} = (await send('POST', '/people', {company: 'Brightloop', name: 'Sam Lee', relationship: 'public', email: 'sam@brightloop.example'})).json();
    await send('PUT', '/targets', {company: 'Brightloop', signal: {kind: 'hiring', url: 'https://news.ycombinator.com/item?id=1', observedAt: now,
      text: 'Brightloop | San Francisco | Onsite | https://brightloop.example\nWe help clinics book patients. We are rebuilding our Airflow pipelines in Python and SQL.'}});
    const r = await send('POST', `/contacts/${id}/draft`, {intent: 'client_idea', channel: 'email'});
    const m = db.prepare('SELECT body FROM messages WHERE id=?').get(r.json().id) as any;
    assert.match(m.body, /^Hi Sam, I saw your post on Hacker News about Brightloop\. You wrote: “We are rebuilding our Airflow pipelines in Python and SQL”\./);
    assert.doesNotMatch(m.body, /\| Onsite/);
  } finally { await app.close(); db.close(); }
});

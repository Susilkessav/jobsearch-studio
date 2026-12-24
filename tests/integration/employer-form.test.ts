// A job saved from a job-board ad (Apify's LinkedIn ad) has its form on the employer's site (Superhuman's
// Ashby form on superhuman.com). Filling it for the job you chose is accepted when the page is the employer's one
// posting for that role and place, for that Fill only: the company's name in the address was enough, and
// the link was kept (R6). Another company's page, or a job saved from its own site, is never matched this way.
import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {createApp} from '../../apps/server/src/api.ts';
import Fastify from 'fastify';
import {extension, extensionToken} from '../../apps/server/src/extension.ts';
import {employerPage} from '../../apps/server/src/resolve.ts';
import {samePosting} from '../../apps/server/src/posting-match.ts';
import {slotOf} from '../../apps/server/src/answers.ts';
import {chromium} from 'playwright';
import {readFileSync} from 'node:fs';

const JD = 'About Superhuman\nWe build the fastest email experience. You will build AI features in Python and TypeScript.';

test('employer form for a job saved from an ad', async () => {
  const ad = {url: 'https://www.linkedin.com/jobs/view/ai-engineer-at-superhuman-4491687451', company: 'Superhuman'};
  assert.ok(employerPage(ad, 'https://jobs.ashbyhq.com/superhuman/fdc2d301-8f93-408f-93c2-3a599943558a/application?embed=js'));
  assert.ok(employerPage(ad, 'https://superhuman.com/company/careers/jobs?ashby_jid=fdc2d301'));
  assert.ok(!employerPage(ad, 'https://jobs.ashbyhq.com/notion/1/application'), 'another company');
  assert.ok(!employerPage(ad, 'https://www.indeed.com/superhuman'), 'another job board');
  assert.ok(!employerPage({...ad, url: 'https://jobs.ashbyhq.com/superhuman/1'}, 'https://superhuman.com/x'), 'not saved from an ad');

  const db = database(':memory:'), store = new Store(db);
  try {
    store.enqueue('import', 'manual', 'sh', {location: 'US', text: JD, title: 'AI Engineer', ...ad});
    await new Worker(store).run(store.claim('t')!);
    const job = store.jobs()[0], app = Fastify();
    const form = 'https://jobs.ashbyhq.com/superhuman/fdc2d301-8f93-408f-93c2-3a599943558a/application';
    // Ashby's public list says what the posting is.
    extension(app, store, '.', async url => ({url, body: JSON.stringify(/ashbyhq\.com\/posting-api/.test(url)
      ? {jobs: [{title: 'AI Engineer', location: 'San Francisco, CA, US', jobUrl: form.replace('/application', '')}]} : {})}));
    const match = async (q: string) => (await app.inject({url: `/api/v1/extension/match?url=${encodeURIComponent(form)}${q}`})).json().match;
    assert.equal(await match(''), null, "not chosen: the company's name alone doesn't say which job it is");
    assert.equal((await match('&title=AI%20Engineer%20%40%20Superhuman'))?.matchedBy, 'employer page for an ad', 'its title names the role: shown as the one Superhuman ad job');
    assert.deepEqual([(await match(`&jobId=${job.id}`))?.id, (await match(`&jobId=${job.id}`))?.proof], [job.id, 'match'], 'chosen in the panel: the employer form is this job');
    assert.equal((db.prepare("SELECT count(*) n FROM job_events WHERE kind='employer_link'").get() as {n: number}).n, 0, 'and the link is not kept');
    await app.close();
  } finally { db.close(); }
});

// Chrome runs Fill only in frames the extension may read: a company page's own permission doesn't cover the job
// site's iframe inside it (superhuman.com embeds jobs.ashbyhq.com), so those sites are allowed in the manifest.
test('job-site iframes on company pages can be read', async () => {
  const {readFileSync} = await import('node:fs');
  const hosts = JSON.parse(readFileSync('extension/manifest.json', 'utf8')).host_permissions as string[];
  for (const h of ['https://jobs.ashbyhq.com/*', 'https://jobs.lever.co/*', 'https://job-boards.greenhouse.io/*']) assert.ok(hosts.includes(h), h);
});

// Superhuman, second round: Import on the careers page made a second job ("Open Roles at Superhuman") whose
// link was the careers page, and Fill refused the Ashby form inside it. An Ashby posting is one posting wherever it
// shows: its job-site page, its /application page, a company page with ?ashby_jid=.
test('an Ashby posting is the same posting on the job site and on the company page that embeds it', () => {
  const id = 'fdc2d301-8f93-408f-93c2-3a599943558a', page = `https://superhuman.com/company/careers/jobs?ashby_jid=${id}&utm_source=x&src=LinkedIn`;
  assert.ok(samePosting(page, `https://jobs.ashbyhq.com/Superhuman%20Platform%20Inc/${id}/application?embed=js`));
  assert.ok(samePosting(`https://jobs.ashbyhq.com/kira/${id}`, `https://jobs.ashbyhq.com/kira/${id}/application`), 'Ashby\'s own form page still matches');
  assert.ok(!samePosting(page, 'https://jobs.ashbyhq.com/Superhuman%20Platform%20Inc/00000000-8f93-408f-93c2-3a599943558a'), 'another posting');
  assert.ok(!samePosting('https://superhuman.com/company/careers/jobs', page), 'the careers index is not the posting');
});

test('a posting page that names the role of your one ad job there is that job; Fill stops are kept', async () => {
  const db = database(':memory:'), store = new Store(db);
  try {
    store.enqueue('import', 'manual', 'sh', {location: 'US', text: JD, title: 'AI Engineer', url: 'https://www.linkedin.com/jobs/view/ai-engineer-at-superhuman-1', company: 'Superhuman'});
    await new Worker(store).run(store.claim('t')!);
    const job = store.jobs()[0], app = await createApp(store);
    const headers = {host: '127.0.0.1:4328', origin: 'chrome-extension://abc', 'x-studio-token': extensionToken()};
    const match = async (u: string) => (await app.inject({url: `/api/v1/extension/match?url=${encodeURIComponent(u)}`, headers})).json().match;
    assert.equal(await match('https://superhuman.com/company/careers/jobs?ashby_jid=fdc2d301-8f93-408f-93c2-3a599943558a'), null, "a posting there could be any of its jobs");
    assert.equal(await match('https://superhuman.com/blog/inbox-zero'), null, 'a page that names no posting');
    const titled = async (u: string, t: string) => (await app.inject({url: `/api/v1/extension/match?url=${encodeURIComponent(u)}&title=${encodeURIComponent(t)}`, headers})).json().match;
    assert.equal((await titled('https://superhuman.com/company/careers/jobs?ashby_jid=fdc2d301-8f93-408f-93c2-3a599943558a', 'AI Engineer | Superhuman'))?.id, job.id, 'no Import offered');
    assert.equal((await titled('https://superhuman.com/careers/ai-engineer', 'AI Engineer | Superhuman Careers'))?.id, job.id, 'its own careers page, titled with the job');
    assert.equal(await titled('https://superhuman.com/careers/designer', 'Product Designer | Superhuman'), null, 'another job at the company');
    const r = await app.inject({method: 'POST', url: '/api/v1/extension/fill-stop', headers, payload: {jobId: job.id, url: 'https://superhuman.com/x', reason: 'This form could not be verified for the selected job.'}});
    assert.equal(r.statusCode, 200);
    assert.match((db.prepare("SELECT details_json d FROM job_events WHERE job_id=? AND kind='fill_stopped'").get(job.id) as any).d, /could not be verified/);
    await app.close();
  } finally { db.close(); }
});

test('full-name forms are forms, and their name and distance questions are read', async () => {
  assert.equal(slotOf('Legal Full Name', '_systemfield_name')?.slot, 'full_name', 'Ashby\'s legal name');
  assert.equal(slotOf('Name of your manager')?.slot ?? null, null);
  // Wordings the live coverage run (npm run fill-coverage) left open.
  assert.equal(slotOf('Legal Name (First Name, Last Name)')?.slot, 'full_name');
  assert.equal(slotOf('When are you available to begin employment with STR?')?.slot, 'start_date');
  assert.equal(slotOf('Please list the state that you permanently reside in.')?.slot, 'state');
  assert.equal(slotOf('Are you authorized to be employed in the United States?')?.slot, 'work_auth_now', 'Superhuman\'s wording: your approved answer applies');
  assert.equal(slotOf('Do you currently live within 50 miles of our San Francisco hub?')?.slot, 'near_office');
  assert.equal(slotOf("If you don't currently live within 50 miles of our San Francisco hub, are you willing to relocate?")?.slot, 'relocate');
  // a16z's first step: a full name, LinkedIn, email and location, no first/last name or resume (scored 2.5 of 5 before).
  const b = await chromium.launch(), p = await b.newPage();
  try {
    await p.setContent(`<form><label>Full name<span>*</span><input required placeholder="Your full name"></label>
      <label>LinkedIn profile<input inputmode="url" placeholder="linkedin.com/in/name"></label>
      <label>Email<input autocomplete="email"></label><label>Where are you based?<input role="combobox" placeholder="City, state or country"></label></form>`);
    await p.evaluate(readFileSync('extension/filler.js', 'utf8'));
    const r: any = await p.evaluate('studioScan()');
    assert.ok(r.ok, r.error); assert.deepEqual(r.fields.map((f: any) => f.label).slice(0, 2), ['Full name', 'LinkedIn profile']);
  } finally { await b.close(); }
});

// Posting pages whose form is one Apply away (SmartRecruiters' "I'm interested", Eightfold's Apply; coverage run,
//): Fill opens it, then fills. Only that exact wording, never a button inside a form. A removed posting
// ("Page not found", Cursor's Ashby jobs) reads as closed, not as a page without a form.
test('Fill opens the application from a posting page; removed postings are closed', async () => {
  const b = await chromium.launch(), p = await b.newPage(), filler = readFileSync('extension/filler.js', 'utf8');
  try {
    await p.setContent(`<h1>Backend Engineer</h1><p>About the role</p><button id="go" onclick="document.body.insertAdjacentHTML('beforeend', '<form><label>First name<input></label><label>Last name<input></label><label>Email<input></label><input type=file></form>')">I'm interested</button>`);
    await p.evaluate(filler);
    assert.equal((await p.evaluate('studioState()') as any).state, 'job_page');
    assert.deepEqual(await p.evaluate('studioOpenApplication(2000)'), {clicked: true});
    assert.equal((await p.evaluate('studioState()') as any).state, 'application_form');
    assert.deepEqual(await p.evaluate('studioOpenApplication(500)'), {clicked: false}, 'already on the form: nothing pressed');
    // "Apply Now" opens the form on Skillstorm and Eightfold; with a form already showing it may be a Submit: refused.
    await p.setContent(`<h1>Developer</h1><a id="ap" href="#" onclick="document.body.insertAdjacentHTML('beforeend', '<form><label>First name<input></label><label>Last name<input></label><label>Email<input></label><input type=file></form>'); return false">Apply Now</a>`);
    await p.evaluate(filler);
    assert.deepEqual(await p.evaluate('studioOpenApplication(2000)'), {clicked: true});
    assert.deepEqual(await p.evaluate('studioOpenApplication(500)'), {clicked: false}, 'with the form showing, Apply Now is never pressed');
    await p.setContent(`<form><button type="button">Apply</button></form>`); await p.evaluate(filler);
    assert.deepEqual(await p.evaluate('studioOpenApplication(500)'), {clicked: false}, 'an Apply inside a form is not a posting page\'s');
    await p.setContent(`<h1>Page not found</h1><p>The page you requested was not found</p>`); await p.evaluate(filler);
    assert.equal((await p.evaluate('studioState()') as any).state, 'closed');
  } finally { await b.close(); }
});

// npm run fill-coverage reaches each form as Fill does: Ashby's Application tab, Lever's /apply.
test('the coverage run opens each posting at its form', async () => {
  const {formUrl} = await import('../../ops/fill-coverage.ts');
  assert.equal(formUrl('https://jobs.ashbyhq.com/kira/d92f1ac9'), 'https://jobs.ashbyhq.com/kira/d92f1ac9/application');
  assert.equal(formUrl('https://jobs.lever.co/hive/3a98'), 'https://jobs.lever.co/hive/3a98/apply');
  assert.equal(formUrl('https://job-boards.greenhouse.io/acme/jobs/1'), 'https://job-boards.greenhouse.io/acme/jobs/1');
});

// Gem (jobs.gem.com, Imagen Technologies): each question is a plain <span> before the field's wrapper, and the
// inputs have no id, name or <label>. Fill read no question and skipped every field ("No supported application form").
test('Gem forms: questions read from the span above each field, then filled', async () => {
  const q = (t: string, i: number) => `<div class="flex-30"><span class="bodyImportant-47">${t}<span class="requiredAsterisk-76"> *</span></span><div class="textField-77"><div class="inputWrapper-80"><div><input class="input-84 input-d${i}-90" type="text" value=""></div></div></div></div>`;
  const b = await chromium.launch(), p = await b.newPage();
  try {
    await p.setContent(`<h2>Ready to apply?</h2><div>${['First name', 'Last name', 'Email', 'LinkedIn URL', 'Phone number', 'Location'].map(q).join('')}
      <div class="flex-30"><span>Resume<span> *</span></span><div><input type="file" style="display:none"><div>Click to upload or drag and drop here</div></div></div><button>Apply</button></div>`);
    await p.evaluate(readFileSync('extension/filler.js', 'utf8'));
    const s: any = await p.evaluate('studioScan()');
    assert.ok(s.ok, s.error); assert.deepEqual(s.fields.filter((f: any) => f.type !== 'file').map((f: any) => f.label), ['First name', 'Last name', 'Email', 'LinkedIn URL', 'Phone number', 'Location']);
    const r: any = await p.evaluate(() => (window as any).studioFill({values: {'First name': 'Ada', 'Last name': 'Lovelace', Email: 'ada@example.com'}, resume: {name: 'Resume.pdf', base64: 'JVBERi0='}, settleMs: 0}));
    assert.deepEqual(await p.$$eval('input[type=text]', xs => xs.slice(0, 3).map(x => (x as HTMLInputElement).value)), ['Ada', 'Lovelace', 'ada@example.com']);
    assert.equal(r.fields.find((f: any) => f.file)?.value, 'Resume.pdf', 'the resume is attached (the real Gem page then shows it: confirmed live, Nov 21)');
  } finally { await b.close(); }
});

// Importing a job from any careers page that embeds a schema.org JobPosting (Kula, Lever, Ashby, company sites).
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker, jobPostingFrom} from '../../apps/server/src/worker.ts';
import {createApp} from '../../apps/server/src/api.ts';

const page = (ld: unknown) => `<html><head><script type="application/ld+json">${JSON.stringify(ld)}</script></head><body>x</body></html>`;
const posting = {'@type': 'JobPosting', title: 'AI Engineer', description: '<p>Build agents with Python and LLMs.</p>',
  hiringOrganization: {'@type': 'Organization', name: 'AI Fund'}, jobLocation: {address: {addressLocality: 'Mountain View', addressRegion: 'California', addressCountry: 'US'}}};

test('JobPosting JSON-LD: plain, @graph, remote, and pages without one', () => {
  assert.deepEqual(jobPostingFrom(page(posting)), {title: 'AI Engineer', company: 'AI Fund', location: 'Mountain View, California, US', text: '<p>Build agents with Python and LLMs.</p>'});
  assert.equal(jobPostingFrom(page({'@graph': [{'@type': 'WebPage'}, posting]}))?.title, 'AI Engineer');
  assert.match(jobPostingFrom(page({...posting, jobLocation: undefined, jobLocationType: 'TELECOMMUTE'}))!.location, /Remote/);
  assert.equal(jobPostingFrom('<html><title>Careers</title></html>'), null);
  assert.equal(jobPostingFrom(page({'@type': 'Organization', name: 'AI Fund'})), null);
});

test('URL import from a non-Greenhouse careers page creates the job; a page with no posting fails with a clear message', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'imp-')), db = database(join(dir, 'd.sqlite')), store = new Store(db), app = await createApp(store);
  const headers = {host: '127.0.0.1:4328', 'content-type': 'application/json'};
  const fetcher = async (url: string) => ({url, status: 200, body: url.includes('65073') ? page(posting) : '<html><title>Careers</title></html>'});
  try {
    const ok = (await app.inject({method: 'POST', url: '/api/v1/imports', headers: {...headers, 'idempotency-key': 'imp-page-0001'}, payload: {url: 'https://careers.kula.ai/aifund/65073-ai-engineer'}})).json();
    const bad = (await app.inject({method: 'POST', url: '/api/v1/imports', headers: {...headers, 'idempotency-key': 'imp-page-0002'}, payload: {url: 'https://example.com/careers'}})).json();
    const w = new Worker(store, fetcher as any); await w.tick(); await w.tick();
    const job = store.jobs().find((j: any) => j.company === 'AI Fund')!;
    assert.equal(job.title, 'AI Engineer'); assert.match(job.description, /Build agents/);
    const t = (await app.inject({method: 'GET', url: `/api/v1/tasks/${bad.taskId}`, headers: {host: headers.host}})).json();
    assert.equal(t.state, 'failed'); assert.match(t.error, /no job text a server can read/);
    assert.ok(ok.taskId);
  } finally { await app.close(); db.close(); rmSync(dir, {recursive: true, force: true}); }
});

// Step 8: adapters on saved real responses (NVIDIA on Workday, Bosch on SmartRecruiters), the Stripe-style
// embedded Greenhouse hint, the readable-text fallback, and duplicate links. No network.
import {readFileSync} from 'node:fs';
import {canonicalUrl, classify, fetchPosting, readablePage} from '../../apps/server/src/importers.ts';
const WD = 'https://nvidia.wd5.myworkdayjobs.com/en-US/NVIDIAExternalCareerSite/job/US-CA-Santa-Clara/Senior-Site-Reliability-Engineer---HPC_JR2013271';
const SR = 'https://jobs.smartrecruiters.com/BoschGroup/744000160126689-key-user-sales-and-support-manager';
const files: Record<string, string> = {
  'https://nvidia.wd5.myworkdayjobs.com/wday/cxs/nvidia/NVIDIAExternalCareerSite/job/US-CA-Santa-Clara/Senior-Site-Reliability-Engineer---HPC_JR2013271': readFileSync('tests/fixtures/workday-nvidia-posting.json', 'utf8'),
  'https://api.smartrecruiters.com/v1/companies/BoschGroup/postings/744000160126689': readFileSync('tests/fixtures/smartrecruiters-bosch-posting.json', 'utf8'),
  'https://acme.example/jobs/listing/backend-engineer/4242424': `<html><head><script type="application/ld+json">${JSON.stringify({...posting, title: 'Backend Engineer', hiringOrganization: {name: 'Acme'}})}</script></head><body><a href="/careers/apply/backend-engineer/4242424">Apply</a></body></html>`,
  'https://acme.example/careers/apply/backend-engineer/4242424': '<iframe src="https://job-boards.greenhouse.io/embed/job_app?for=acme&amp;token=4242424"></iframe>',
  'https://plain.example/jobs/42': `<html><head><title>Data Engineer | Plain Co Careers</title><meta property="og:site_name" content="Plain Co Careers"></head><body><nav>Home Jobs</nav><main><h1>Data Engineer</h1><p>${'Build pipelines in Python and SQL. '.repeat(30)}</p></main></body></html>`,
  'https://thin.example/jobs/1': '<html><title>Loading…</title><div id="root"></div></html>',
};
const get = async (url: string) => { if (!(url in files)) throw new Error(`unexpected fetch ${url}`); return {url, body: files[url], status: 200}; };

test('manually importing a posting is recoverable and following its board is a separate request', async () => {
  const db = database(':memory:'), store = new Store(db), app = await createApp(store);
  const headers = {host: '127.0.0.1:4328'};
  const post = (url: string, key: string, payload: object) => app.inject({
    method: 'POST', url: '/api/v1'+url, headers: {...headers, 'idempotency-key': key}, payload,
  });
  const status = async () => (await app.inject({url: '/api/v1/tasks?scope=imports', headers})).json();
  try {
    const input = {url: SR, company: 'Bosch Group', title: 'Data Engineer', text: 'Private description', location: 'Boston, MA'};
    const first = (await post('/imports', 'phase11-import', input)).json();
    assert.equal((await post('/imports', 'phase11-import', input)).json().taskId, first.taskId);
    const queued = (await status()).tasks[0];
    assert.deepEqual([queued.id, queued.state, queued.posting.url], [first.taskId, 'queued', SR]);
    assert.doesNotMatch(JSON.stringify(queued), /Private description/);
    const w = new Worker(store, get, {followBoards: true});
    const claimed = store.claim('test')!;
    assert.equal((await status()).tasks[0].state, 'running');
    await w.run(claimed);
    const after = await status();
    assert.equal(after.tasks[0].state, 'succeeded');
    assert.deepEqual(after.tasks[0].result.jobIds, [after.jobs[0].id]);
    assert.equal(store.sources().length, 0);
    const board = {company: 'Bosch Group', board: 'boschgroup', ats: 'smartrecruiters', careersUrl: 'https://bosch.example/jobs'};
    const follow = (await post('/sources', 'phase11-board1', board)).json();
    const again = (await post('/sources', 'phase11-board2', board)).json();
    assert.deepEqual([again.sourceId, again.taskId, again.added], [follow.sourceId, follow.taskId, false]);
    assert.equal(store.sources().length, 1);
  } finally { await app.close(); db.close(); }
});

test('link recognition and tracking cleanup', () => {
  assert.equal(classify(WD).kind, 'workday'); assert.equal(classify(SR).kind, 'smartrecruiters');
  assert.equal(classify('https://job-boards.greenhouse.io/stripe/jobs/8212508').kind, 'greenhouse');
  assert.equal(classify('https://careers.kula.ai/aifund/65073-ai-engineer').kind, 'page');
  assert.equal(canonicalUrl('https://careers.kula.ai/aifund/65073-ai-engineer?jr_id=6aed&utm_source=x#apply'), 'https://careers.kula.ai/aifund/65073-ai-engineer');
  assert.equal(canonicalUrl('https://stripe.com/jobs/search?gh_jid=8212508&gh_src=abc'), 'https://stripe.com/jobs/search?gh_jid=8212508');
});

test('adapters and fallbacks: Workday, SmartRecruiters, embedded Greenhouse, page text, unreadable page', async () => {
  const wd = await fetchPosting(WD, get);
  assert.equal(wd.title, 'Senior Site Reliability Engineer - Kubernetes Platform'); assert.equal(wd.company, 'NVIDIA'); assert.ok(wd.text.length > 5000);
  const sr = await fetchPosting(SR, get);
  assert.equal(sr.company, 'Bosch Group'); assert.equal(sr.title, 'Key User Sales and Support Manager'); assert.match(sr.text, /<h3>/);
  const gh = await fetchPosting('https://acme.example/jobs/listing/backend-engineer/4242424', get);
  assert.deepEqual(gh.greenhouse, {board: 'acme', id: '4242424'}, 'the apply page\'s Greenhouse form makes it a Greenhouse job');
  const plain = await fetchPosting('https://plain.example/jobs/42', get);
  assert.deepEqual([plain.title, plain.company, plain.fromText], ['Data Engineer', 'Plain Co', true]); assert.ok(!plain.text.includes('Home Jobs'), 'navigation dropped');
  await assert.rejects(fetchPosting('https://thin.example/jobs/1', get), /Import this job/);
  assert.equal(readablePage('<h1>x</h1>', 'https://a.example'), null);
});

test('pasting the same link twice (tracking parameters differ) finds the job already in the inbox', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dup-')), db = database(join(dir, 'd.sqlite')), store = new Store(db), app = await createApp(store);
  const headers = {host: '127.0.0.1:4328', 'content-type': 'application/json'};
  const fetcher = async (url: string) => ({url, status: 200, body: page(posting)});
  try {
    const a = (await app.inject({method: 'POST', url: '/api/v1/imports', headers: {...headers, 'idempotency-key': 'dup-0001'}, payload: {url: 'https://careers.kula.ai/aifund/65073-ai-engineer?jr_id=1'}})).json();
    const w = new Worker(store, fetcher as any); await w.tick();
    const b = (await app.inject({method: 'POST', url: '/api/v1/imports', headers: {...headers, 'idempotency-key': 'dup-0002'}, payload: {url: 'https://careers.kula.ai/aifund/65073-ai-engineer?utm_source=linkedin'}})).json();
    await new Promise(r => setTimeout(r, 5)); await w.tick();
    const ta = (await app.inject({method: 'GET', url: `/api/v1/tasks/${a.taskId}`, headers: {host: headers.host}})).json();
    const tb = (await app.inject({method: 'GET', url: `/api/v1/tasks/${b.taskId}`, headers: {host: headers.host}})).json();
    assert.equal(tb.result.jobIds[0], ta.result.jobIds[0], 'same job');
    assert.deepEqual(tb.result.existing, ta.result.jobIds); assert.deepEqual(ta.result.existing, []);
    assert.equal(store.jobs().length, 1);
  } finally { await app.close(); db.close(); rmSync(dir, {recursive: true, force: true}); }
});

import {workdayIdentity, workdayCompany} from '../../apps/server/src/importers.ts';
import {samePosting} from '../../apps/server/src/posting-match.ts';
test('Workday: one posting however its link is written; the employer as people know it', () => {
  const saved = 'https://nationwide.wd1.myworkdayjobs.com/Nationwide_Career/job/Iowa---Des-Moines-1100-Locust-Street/Engineer--Software-Engineer_101075';
  for (const u of ['https://nationwide.wd1.myworkdayjobs.com/en-US/nationwide_career/job/Iowa---Des-Moines%2C-1100-Locust-Street/Engineer--Software-Engineer_101075/apply/applyManually?jr_id=6aed',
    'https://nationwide.wd1.myworkdayjobs.com/nationwide_career/job/Iowa---Des-Moines-1100-Locust-Street/Engineer--Software-Engineer_101075?jr_id=6aed',
    'https://nationwide.wd1.myworkdayjobs.com/en-US/nationwide_career/job/Iowa---Des-Moines%2C-1100-Locust-Street/Engineer--Software-Engineer_101075/apply/autofillWithResume'])
    assert.ok(samePosting(saved, u), u);
  assert.equal(samePosting(saved, saved.replace('_101075', '_101076')), false, 'another requisition');
  assert.equal(samePosting(saved, saved.replace('nationwide.wd1', 'other.wd1')), false, 'another company');
  assert.equal(workdayIdentity(saved), 'nationwide.wd1.myworkdayjobs.com:101075');
  assert.equal(workdayCompany('AB3 Nationwide Life and Annuity Insurance Co', 'nationwide'), 'Nationwide');
  assert.equal(workdayCompany('2100 NVIDIA USA', 'nvidia'), 'NVIDIA');
});

test('Workday sign-in page: matched by its redirect, only to the same job on the same Workday site', async () => {
  const {samePosting} = await import('../../apps/server/src/posting-match.ts');
  const saved = 'https://cisco.wd5.myworkdayjobs.com/Cisco_Careers/job/Austin-Texas-US/Software-Engineer-Full-Stack---Backend-I--Full-Time----United-States_2028784';
  const login = (r: string) => 'https://cisco.wd5.myworkdayjobs.com/en-US/Cisco_Careers/login?redirect=' + encodeURIComponent(r);
  assert.equal(samePosting(saved, 'https://cisco.wd5.myworkdayjobs.com/en-US/Cisco_Careers/job/Austin%2C-Texas%2C-US/Software-Engineer-Full-Stack---Backend-I--Full-Time----United-States_2028784/apply/applyManually'), true);
  assert.equal(samePosting(saved, login('/en-US/Cisco_Careers/job/Austin%252C-Texas%252C-US/Software-Engineer-Full-Stack---Backend-I--Full-Time----United-States_2028784/apply/applyManually')), true);
  assert.equal(samePosting(saved, login('https://evil.example/job/x_2028784')), false, 'a redirect off the site');
  assert.equal(samePosting(saved, login('//evil.example/Cisco/job/x/y_2028784')), false, 'a protocol-relative redirect');
  assert.equal(samePosting(saved, login('/en-US/Cisco_Careers/job/A/Other_9999')), false, 'another job');
  assert.equal(samePosting(saved, 'https://cisco.wd5.myworkdayjobs.com/en-US/Cisco_Careers/userHome'), false, 'no job named');
});

test('a company page with the Greenhouse board script and ?gh_jid= is that Greenhouse job', async () => {
  const {greenhouseEmbed} = await import('../../apps/server/src/importers.ts');
  const html = '<div id="grnhse_app"></div><script src="https://boards.greenhouse.io/embed/job_board/js?for=bridgeway"></script>';
  assert.deepEqual(greenhouseEmbed(html, 'https://www.bridgewaybentech.com/job-posting?gh_jid=8917005002&gh_src=hvl7fxmq2us'), {board: 'bridgeway', id: '8917005002'});
  assert.equal(greenhouseEmbed(html, 'https://www.bridgewaybentech.com/careers'), null, 'the board script alone names no job');
  assert.deepEqual(greenhouseEmbed('<iframe src="https://boards.greenhouse.io/embed/job_app?for=stripe&amp;token=8212508">'), {board: 'stripe', id: '8212508'});
});

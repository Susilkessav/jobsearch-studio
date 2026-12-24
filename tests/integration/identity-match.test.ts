// Proving it's the right job, on the routes (UNIVERSAL-APPLYING.md §4.5; causes R6, R7, R17, R22;). A matching
// name, title and place only find possible postings: looking a page up never saves a link, an automatic run needs the
// posting's own id (or a recorded path), and an ad's find becomes its own job instead of the ad's link. Made-up data.
import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {createApp} from '../../apps/server/src/api.ts';
import {extension, extensionToken} from '../../apps/server/src/extension.ts';
import {readablePage} from '../../apps/server/src/importers.ts';

const uuid = (n: number) => `0a1b2c3d-0000-4000-8000-${String(n).padStart(12, '0')}`;
async function setup(answers: Record<string, unknown> = {}) {
  const db = database(':memory:'), store = new Store(db), app = Fastify(), asked: string[] = [];
  // The public posting APIs, faked: anything not listed here answers as a site that has no such page.
  extension(app, store, '.', async url => { asked.push(url); if (!(url in answers)) throw new Error('Source returned HTTP 404.'); return {body: JSON.stringify(answers[url]), url}; });
  const add = async (company: string, title: string, url: string, location = 'Charlotte, NC') => {
    store.enqueue('import', 'manual', url, {title, company, location, text: `${title}\nRequirements\nPython and SQL.`, url});
    await new Worker(store).run(store.claim('t')!); return store.jobs().find(j => j.url === url)!.id; };
  const match = async (url: string, q: Record<string, string> = {}) => (await app.inject({url: `/extension/match?${new URLSearchParams({url, ...q})}`.replace('/extension', '/api/v1/extension')})).json();
  const links = () => (db.prepare("SELECT count(*) n FROM job_events WHERE kind='employer_link'").get() as {n: number}).n;
  return {db, store, app, asked, add, match, links, close: async () => { await app.close(); db.close(); }};
}

test("R17: Workday's …/details/ page is the posting saved as …/job/<place>/ (Visa)", async () => {
  const t = await setup();
  try {
    const job = await t.add('Visa', 'Software Engineer', 'https://visa.wd5.myworkdayjobs.com/en-US/Visa/job/Austin-TX/Software-Engineer_REF090714W-1', 'Austin, TX');
    const page = 'https://visa.wd5.myworkdayjobs.com/en-US/Visa/details/Software-Engineer_REF090714W-1';
    const r = await t.match(page, {jobId: job, auto: '1'});
    assert.equal(r.match?.id, job); assert.equal(r.match.proof, null, 'its own page, to look for the form from');
    assert.equal((await t.match(`${page.replace('/details/', '/job/Austin-TX/')}/apply`, {jobId: job, auto: '1', fresh: '1'})).match?.proof, 'id', 'its form');
    assert.equal((await t.match(page.replace('090714', '090715'), {jobId: job})).match, null, 'another requisition');
  } finally { await t.close(); }
});

test("R6: looking a page up never saves it as the job's link; LCE is not OMS", async () => {
  const post = (id: number, title: string, name = 'Charlotte, NC') => ({id, title, location: {name}});
  const t = await setup({'https://boards-api.greenhouse.io/v1/boards/lowes/jobs': {jobs: [post(7001, 'Senior Software Engineer - OMS'),
    post(7002, 'Software Engineer - LCE'), post(7003, 'Software Engineer - LCE', 'Seattle, WA'), post(7004, 'Data Engineer'), post(7005, 'Data Engineer')]}});
  try {
    const lce = await t.add("Lowe's", 'Software Engineer - LCE', 'https://www.linkedin.com/jobs/view/software-engineer-lce-at-lowe-s-4447000001');
    const at = (n: number) => `https://job-boards.greenhouse.io/lowes/jobs/${n}`;
    let r = await t.match(at(7001), {jobId: lce});
    assert.equal(r.match, null, "the employer's name in the address, but another role"); assert.equal(r.code, 'identity_conflict');
    assert.equal((await t.match(at(7003), {jobId: lce})).code, 'identity_conflict', 'the same role in another place');
    assert.equal((await t.match(at(7009), {jobId: lce})).code, 'identity_unknown', 'the posting could not be read: not certain, so it stops');
    // One clear match: for your pressed Fill only, and not kept.
    r = await t.match(at(7002), {jobId: lce});
    assert.deepEqual([r.match?.id, r.match?.proof], [lce, 'match']);
    r = await t.match(at(7002), {jobId: lce, auto: '1'});
    assert.deepEqual([r.match, r.code], [null, 'identity_unknown'], 'a pressed Fill never makes the job automatic');
    assert.equal(t.links(), 0, 'a GET wrote nothing');
    const two = await t.add("Lowe's", 'Data Engineer', 'https://www.linkedin.com/jobs/view/data-engineer-at-lowe-s-4447000009');
    assert.equal((await t.match(at(7004), {jobId: two})).code, 'identity_unknown', 'two openings with the same employer, title and place');
    assert.ok(t.asked.filter(u => u.endsWith('/lowes/jobs')).length < 6, "a board's list isn't read on every look-up");
    // A company page with no id: its title must be the role itself, not a longer one that contains its words.
    assert.equal((await t.match('https://www.lowes.com/careers/oms', {jobId: lce, title: "Senior Software Engineer - LCE | Lowe's"})).match, null);
    assert.equal((await t.match('https://www.lowes.com/careers/lce', {jobId: lce})).match, null, "nothing says which job it is");
    assert.equal((await t.match('https://www.lowes.com/careers/lce', {jobId: lce, title: "Software Engineer - LCE | Lowe's Careers"})).match?.proof, 'match');
    assert.equal((await t.match('https://lowes.example.com/careers/lce', {jobId: lce, title: 'Software Engineer - LCE'})).match, null, "only a part of someone else's address");
    assert.equal(t.links(), 0);
  } finally { await t.close(); }
});

test('R6: sign-in pages and front pages are never a job’s page, even with its name in the address', async () => {
  const t = await setup();
  try {
    const amazon = await t.add('Amazon', 'Machine Learning Engineer', 'https://www.linkedin.com/jobs/view/ml-engineer-at-amazon-4447000002');
    for (const url of ['https://account.amazon.com/signin?next=/jobs', 'https://www.amazon.com/ap/signin', 'https://www.amazon.com/'])
      assert.equal((await t.match(url, {jobId: amazon, title: 'Machine Learning Engineer | Amazon'})).match, null, url);
    const adp = await t.add('ADP', 'Data Engineer', 'https://www.linkedin.com/jobs/view/data-engineer-at-adp-4447000003');
    assert.equal((await t.match('https://online.adp.com/signin/v1/?APPID=WFNPortal', {jobId: adp, title: 'Data Engineer | ADP'})).match, null);
    // One saved before this rule isn't opened or matched any more.
    t.store.event(adp, 'employer_link', {url: 'https://online.adp.com/signin/v1/?APPID=WFNPortal'});
    assert.equal((await t.match('https://online.adp.com/signin/v1/?APPID=WFNPortal', {jobId: adp})).match, null);
    const {applyUrl} = await import('../../apps/server/src/stage.ts');
    assert.equal(applyUrl(t.store, adp), 'https://www.linkedin.com/jobs/view/data-engineer-at-adp-4447000003');
  } finally { await t.close(); }
});

test('Quora: a posting that is its own job in Studio is that job, not the ad you chose', async () => {
  const t = await setup();
  try {
    const form = `https://jobs.ashbyhq.com/quora/${uuid(1)}`;
    const ad = await t.add('Quora', 'AI Engineer', 'https://www.linkedin.com/jobs/view/ai-engineer-at-quora-4447000004');
    const own = await t.add('Quora', 'AI Engineer, Search', form);
    t.store.event(ad, 'employer_link', {url: form});
    const r = await t.match(`${form}/application`, {jobId: ad});
    assert.deepEqual([r.match?.id, r.code], [own, 'identity_conflict']); assert.match(r.why, /AI Engineer, Search/);
    const auto = await t.match(`${form}/application`, {jobId: ad, auto: '1'});
    assert.deepEqual([auto.match, auto.code], [null, 'identity_conflict']);
    assert.equal((await t.match(`${form}/application`, {jobId: own, auto: '1', fresh: '1'})).match?.proof, 'id', 'the job that owns it is proven');
  } finally { await t.close(); }
});

test('A saved employer link still fills on your press, and is never proof for an automatic run', async () => {
  const t = await setup();
  try {
    const ad = await t.add('Acme', 'Data Engineer', 'https://www.linkedin.com/jobs/view/data-engineer-at-acme-4447000005');
    const form = 'https://job-boards.greenhouse.io/acme/jobs/55';
    t.store.event(ad, 'employer_link', {url: form, how: 'found by the resolver: Greenhouse board acme', title: 'Data Engineer'});
    assert.deepEqual([(await t.match(form, {jobId: ad})).match?.id, (await t.match(form)).match?.proof], [ad, 'match']);
    const r = await t.match(form, {jobId: ad, auto: '1'});
    assert.deepEqual([r.match, r.code], [null, 'identity_unknown']);
    assert.equal((await t.match(form, {auto: '1'})).match, null, 'an automatic run names its job');
  } finally { await t.close(); }
});

test("A saved link that is plainly another role or place isn't filled either; a Workday page says its role in its address", async () => {
  const t = await setup({'https://boards-api.greenhouse.io/v1/boards/lowesgh/jobs': {jobs: [{id: 8001, title: 'Senior Software Engineer - OMS', location: {name: 'Charlotte, NC'}}]}});
  try {
    const wd = (slug: string) => `https://lowes.wd5.myworkdayjobs.com/LWS_External_CS/job/Charlotte-NC/${slug}`;
    const oms = wd('Senior-Software-Engineer---OMS_JR-02364568'), lce = wd('Software-Engineer---LCE_JR-02364570');
    const ad = await t.add("Lowe's", 'Software Engineer - LCE', 'https://www.linkedin.com/jobs/view/software-engineer-lce-at-lowe-s-4447000021');
    t.store.event(ad, 'employer_link', {url: oms}); // as a Fill kept it before that: no title recorded
    let r = await t.match(oms, {jobId: ad});
    assert.deepEqual([r.match, r.code], [null, 'identity_conflict']);
    assert.equal((await t.match(lce, {jobId: ad})).match?.proof, 'match', 'one clear match, for this Fill');
    assert.equal((await t.match(lce.replace('Charlotte-NC', 'Seattle-WA'), {jobId: ad})).match, null, 'not where the ad is');
    assert.deepEqual([t.asked, t.links()], [[], 1], 'Workday is never asked');
    const other = await t.add('Lowesgh', 'Software Engineer - LCE', 'https://www.linkedin.com/jobs/view/software-engineer-lce-at-lowesgh-4447000022');
    t.store.event(other, 'employer_link', {url: 'https://job-boards.greenhouse.io/lowesgh/jobs/8001'});
    r = await t.match('https://job-boards.greenhouse.io/lowesgh/jobs/8001', {jobId: other});
    assert.deepEqual([r.match, r.code], [null, 'identity_conflict']);
  } finally { await t.close(); }
});

test("A job number copied onto someone else's site isn't the job, even for your own Fill", async () => {
  const t = await setup();
  try {
    const job = await t.add('Acme', 'Data Engineer', 'https://job-boards.greenhouse.io/acme/jobs/123');
    assert.equal((await t.match('https://evil.example/apply?gh_jid=123', {jobId: job})).match, null);
    assert.equal((await t.match('https://evil.example/apply?gh_jid=123')).match, null);
    assert.equal((await t.match('https://other.recruitee.com/o/engineer?gh_jid=123', {jobId: job})).match, null, 'nor on another application system');
    assert.deepEqual([(await t.match('https://careers.acme.com/job?gh_jid=123', {jobId: job})).match?.proof, (await t.match('https://careers.acme.com/job?gh_jid=123', {jobId: job, auto: '1'})).match], ['match', null], "its employer's page: your Fill only");
  } finally { await t.close(); }
});

test('R7: “reached from its posting” never covers another posting, and never an automatic run', async () => {
  const t = await setup();
  try {
    const posting = `https://jobs.ashbyhq.com/acme/${uuid(2)}`, job = await t.add('Acme', 'Data Engineer', posting);
    const via = {jobId: job, via: posting};
    assert.equal((await t.match('https://job-boards.greenhouse.io/beta/jobs/77', via)).match, null, 'another posting on another application system');
    assert.equal((await t.match(`https://jobs.ashbyhq.com/acme/${uuid(3)}/application`, via)).match, null, 'another posting on the same board');
    assert.equal((await t.match('https://jobs.ashbyhq.com/beta/login', via)).match, null, "another employer's board");
    // From a page with no id of its own, a posting another job owns is still that job's.
    const page = await t.add('Acme', 'Platform Engineer', 'https://careers.acme.com/jobs/platform-engineer');
    const other = await t.add('Beta', 'Analyst', 'https://job-boards.greenhouse.io/beta/jobs/78');
    const r = await t.match('https://job-boards.greenhouse.io/beta/jobs/78', {jobId: page, via: 'https://careers.acme.com/jobs/platform-engineer'});
    assert.deepEqual([r.match?.id, r.code], [other, 'identity_conflict']);
    assert.equal((await t.match('https://careers.acme.com/jobs/data-engineer', {jobId: page, via: 'https://careers.acme.com/jobs/platform-engineer'})).match, null, 'the next job on the same careers page');
    const icims = 'https://careers-acme.icims.com/jobs/login', from = {jobId: page, via: 'https://careers.acme.com/jobs/platform-engineer'};
    assert.equal((await t.match(icims, from)).match?.id, page, 'your own Fill still continues to its sign-in page');
    assert.deepEqual([(await t.match(icims, {...from, auto: '1'})).match, (await t.match(icims, from)).match.proof], [null, 'match']);
  } finally { await t.close(); }
});

test('A list of jobs is not a job to import', () => {
  const page = (h1: string) => readablePage(`<main><h1>${h1}</h1><p>${'We build things. '.repeat(60)}</p></main>`, 'https://careers.acme.com/search');
  for (const t of ['Search Results', 'Job Search', 'Search for Jobs', 'Open Positions', 'Open Roles at Acme', '128 Jobs Found', 'Careers', 'All Jobs']) assert.equal(page(t), null, t);
  for (const t of ['Search Engineer', 'Search Quality Analyst', 'Careers Site Engineer', 'Software Engineer, Open Source']) assert.equal(page(t)?.title, t.split(' - ')[0], t);
});

// The resolver (docs/archive/AUTO-APPLY-AGENTS.md phase 3): a job from a LinkedIn ad gets the employer's own posting of
// the same role. First a posting Studio already has from that employer (no network), else the employer's public board
// (a Greenhouse board that says it is theirs; a lookalike board without the role is passed over). The find is kept as a
// possible posting and is its own job, never the ad's link (R22: ad-posting.test.ts); the ad stays yours to
// apply to, and both are dealt. A search that finds nothing isn't repeated for 14 days. Titles must be the same role, and several narrow by place.
import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {applyUrl, boards, pick, picksToSearch, placeFits, resolveJob, sameRole, searchPicks, toResolve} from '../../apps/server/src/resolve.ts';
import {siteOf} from '../../apps/server/src/auto.ts';
import {boardPostings} from '../../apps/server/src/careers.ts';
import {loosePick} from '../../apps/server/src/posts.ts';
import {deckOrder} from '../../apps/server/src/deck.ts';

test('Same role, and one posting by place', () => {
  assert.ok(sameRole('Software Engineer - LCE', 'Software Engineer – LCE (Remote)'));
  assert.ok(sameRole('Data Engineer II', 'Data Engineer II, R123456'));
  assert.ok(!sameRole('Data Engineer', 'Senior Data Engineer'));
  assert.ok(!sameRole('Engineer', 'Engineer'), 'one word is too little to be sure');
  const two = [{title: 'Data Engineer', location: 'Austin, TX', url: 'https://a/1'}, {title: 'Data Engineer', location: 'Boston, MA', url: 'https://a/2'}];
  assert.equal(pick({title: 'Data Engineer', location: 'Boston, MA, US'}, two)?.url, 'https://a/2');
  assert.equal(pick({title: 'Data Engineer', location: 'United States'}, two), null, 'no place to tell them apart: none chosen');
});

// of 87 matches whose places are known, one was another job: Databricks' New York ad got its Mountain View
// posting, the only one with that title that day. The pairs below are real ads and postings.
test('A posting is the ad\'s job only where the ad is, even when it is the only one with the title', () => {
  const one = (location: string) => [{title: 'Data Engineer', location, url: 'https://a/1'}];
  assert.equal(pick({title: 'Data Engineer', location: 'New York, NY'}, one('Mountain View, California')), null);
  // A hiring post's place is loose (one employer's said San Francisco for a Mountain View role), and its match is imported as
  // its own job, with its own place, for you to decide on: no application goes anywhere because of it.
  assert.equal(loosePick({title: 'Data Engineer', location: 'New York, NY'}, one('Mountain View, California'))?.url, 'https://a/1');
  const yes: [string, string][] = [['New York, NY', 'New York City'], ['New York, NY', 'New York City, New York'], ['New York, NY', 'Berlin ; New York ; London'], ['New York, United States', 'New York, United States'],
    ['San Francisco, CA', 'San Francisco Office'], ['San Francisco, CA', 'Washington, DC ; Seattle ; San Francisco'], ['Detroit, MI', 'St. Petersburg, Florida ; Detroit, Michigan'],
    ['Pittsburgh, PA', 'Arlington, Virginia, United States; Pittsburgh, Pennsylvania, United States'], ['St Louis, MO', 'St. Louis, MO - Westport'], ['Menlo Park, CA', 'US-CA-Menlo Park ; US-WA-Bellevue'],
    ['Addison, TX', 'Addison, TX (Hybrid); Durham, NC (Hybrid)'], ['Burlington, MA', 'Burlington, MA | Hybrid'], ['Denver, CO', 'Denver Office'], ['Portland, OR', 'Portland, Oregon'], ['Reston, VA', 'VA - Reston, 11951 Freedom Dr'],
    ['Washington, DC', 'Washington, District of Columbia, United States'], ['Washington, DC', 'Washington D.C.'], ['Boston, MA, US', 'San Francisco, CA, Boston, MA'],
    // Open to anyone in the US, or no place to compare.
    ['Atlanta, GA', 'Remote US'], ['Denver, CO', 'US, Remote'], ['New York, NY', 'Remote - USA'], ['New York, NY', 'San Francisco, CA • New York, NY • United States'], ['Austin, TX', 'Remote Office ; Austin, TX'],
    ['Boston, MA', 'San Francisco, CA; Remote'], ['Boston, MA', ''], ['Boston, MA', 'Hybrid'], ['', 'Austin, TX'], ['United States', 'New York City'], ['Remote', 'Austin, TX'],
    // A state, or an area and the cities in it.
    ['Florida, United States', 'Massachusetts, United States ; Florida, United States'], ['San Francisco, CA', 'California, United States'],
    ['San Francisco Bay Area', 'Palo Alto, CA'], ['San Francisco Bay Area', 'San Francisco ; New York City'], ['New York City Metropolitan Area', 'New York City Office'],
    ['Washington DC-Baltimore Area', 'Washington, District of Columbia, United States'], ['Overland Park, KS', 'San Jose, CA ; Sarasota, FL HQ ; Kansas City Metro'], ['Greater Pittsburgh Region', 'Pittsburgh, PA'],
    ['Bengaluru, India', 'Bengaluru, Karnataka, India'], ['India', 'Hyderabad, India']];
  const no: [string, string][] = [['New York, NY', 'Mountain View, California'], ['Palo Alto, CA', 'San Francisco, CA'], ['San Diego, CA', 'San Francisco'], ['Arlington, VA', 'Arlington, TX'], ['Arlington, VA', 'Seattle, Washington, USA'],
    ['Washington, DC', 'Seattle, Washington'], ['New York, NY', 'Albany, New York'], ['York, PA', 'New York, NY'], ['Dublin, OH', 'Dublin, Ireland'], ['Burlington, MA', 'Boston, MA | Hybrid'],
    ['San Francisco Bay Area', 'Los Angeles, CA'], ['San Francisco Bay Area', 'Richmond, VA'], ['Boston, MA', 'Remote - California'], ['Boston, MA', 'Remote, Canada'], ['Boston, MA', 'Austin, TX (Remote)'],
    ['Florida, United States', 'Austin, TX'], ['United States', 'London'], ['United States', 'Berlin ; London'], ['Remote', 'Remote, Canada'], ['Boston, MA', 'London; Remote'], ['United States', 'London; Remote'], ['Boston, MA', 'Toronto, Canada; Remote'], ['Bengaluru, India', 'Remote US'], ['Boston, MA', 'Bengaluru, India']];
  assert.deepEqual(yes.filter(([ad, at]) => !placeFits(ad, at)), [], 'the same job');
  assert.deepEqual(no.filter(([ad, at]) => placeFits(ad, at)), [], 'another place');
  // Several with the title still narrow to the one there; a wrong-place one no longer makes it unclear, or wins alone.
  assert.equal(pick({title: 'Data Engineer', location: 'New York, NY'}, [...one('Mountain View, California'), {title: 'Data Engineer', location: 'New York City, New York', url: 'https://a/2'}])?.url, 'https://a/2');
  assert.equal(pick({title: 'Data Engineer', location: 'Boston, MA'}, [...one('Boston, MA'), {title: 'Data Engineer', location: 'Boston', url: 'https://a/2'}]), null, 'two there: none chosen');
});

// Ashby and Lever name one main place and list the rest apart: Rillet's New York, Kobie's Detroit.
test('Every place an Ashby or Lever posting lists counts, and its own "remote"', async () => {
  const ashby = {title: 'Data Engineer', location: 'San Francisco', secondaryLocations: [{location: 'New York City'}], jobUrl: 'https://jobs.ashbyhq.com/co/1'};
  const lever = {text: 'Data Engineer', categories: {location: 'St. Petersburg, Florida', allLocations: ['St. Petersburg, Florida', 'Detroit, Michigan']}, hostedUrl: 'https://jobs.lever.co/co/1'};
  const get = (a: object | null, l: object | null) => async (url: string) => { if (a && url.includes('api.ashbyhq.com')) return {body: JSON.stringify({jobs: [a]})}; if (l && url.includes('api.lever.co')) return {body: JSON.stringify([l])}; throw new Error('404'); };
  const find = async (location: string, a: object | null, l: object | null) => (await boards(get(a, l), {company: 'Co Name', title: 'Data Engineer', location}))?.url ?? null;
  assert.deepEqual([await find('New York, NY', ashby, null), await find('Detroit, MI', null, lever)], ['https://jobs.ashbyhq.com/co/1', 'https://jobs.lever.co/co/1']);
  assert.deepEqual([await find('Boston, MA', ashby, null), await find('Boston, MA', null, lever)], [null, null]);
  assert.deepEqual([await find('Boston, MA', {...ashby, workplaceType: 'Remote'}, null), await find('Boston, MA', null, {...lever, workplaceType: 'remote'})], ['https://jobs.ashbyhq.com/co/1', 'https://jobs.lever.co/co/1']);
  assert.equal(await find('Boston, MA', {...ashby, workplaceType: 'Hybrid', isRemote: true}, null), null, 'hybrid is not remote');
  // The same lists, read through the company's own site (careers.ts).
  const [a] = await boardPostings(get(ashby, null), {ats: 'ashby', board: 'co'} as any), [l] = await boardPostings(get(null, lever), {ats: 'lever', board: 'co'} as any);
  assert.deepEqual([placeFits('New York, NY', a.location), placeFits('Detroit, MI', l.location)], [true, true]);
});

test('Resolving LinkedIn jobs to the employer posting', async () => {
  const db = database(':memory:'), store = new Store(db);
  const add = async (company: string, title: string, url: string) => {
    store.enqueue('import', 'manual', `${company}${url}`, {title, company, location: 'Boston, MA, US', text: `${title}\nRequirements\nPython and SQL.`, url});
    await new Worker(store).run(store.claim('t')!); return store.jobs().find(j => j.company === company && j.url === url)!.id; };
  const acme = await add('Acme', 'Data Engineer II', 'https://www.linkedin.com/jobs/view/1');
  const beta = await add('Beta', 'Data Engineer', 'https://www.linkedin.com/jobs/view/2');
  const betaOwn = await add('Beta', 'Data Engineer', 'https://jobs.lever.co/beta/0a1b2c3d-0000-4000-8000-000000000001');
  const gamma = await add('Gamma Labs', 'Data Engineer', 'https://www.linkedin.com/jobs/view/3');
  const otter = await add('Otter.ai', 'Software Engineer, Data Infrastructure', 'https://www.linkedin.com/jobs/view/4');
  const asked: string[] = [];
  const get = async (url: string) => { asked.push(url);
    if (url === 'https://boards-api.greenhouse.io/v1/boards/acme') return {body: JSON.stringify({name: 'Acme'})};
    if (url === 'https://boards-api.greenhouse.io/v1/boards/acme/jobs') return {body: JSON.stringify({jobs: [
      {id: 9, title: 'Senior Data Engineer', location: {name: 'Boston, MA'}, absolute_url: 'https://job-boards.greenhouse.io/acme/jobs/9'},
      {id: 123, title: 'Data Engineer II', location: {name: 'Boston, MA'}, absolute_url: 'https://acme.com/careers?gh_jid=123'}]})};
    // Otter.ai: "otter" is another company's board (no such role there); "otterai" is theirs.
    if (url === 'https://boards-api.greenhouse.io/v1/boards/otter') return {body: JSON.stringify({name: 'Otter'})};
    if (url === 'https://boards-api.greenhouse.io/v1/boards/otter/jobs') return {body: JSON.stringify({jobs: [{id: 1, title: 'Account Executive', location: {name: 'Boston'}}]})};
    if (url === 'https://boards-api.greenhouse.io/v1/boards/otterai') return {body: JSON.stringify({name: 'Otter.ai'})};
    if (url === 'https://boards-api.greenhouse.io/v1/boards/otterai/jobs') return {body: JSON.stringify({jobs: [{id: 7569012003, title: 'Software Engineer, Data Infrastructure', location: {name: 'Boston, MA'}}]})};
    throw new Error('404'); };
  try {
    db.prepare("INSERT INTO auto_apply (job_id,verdict,state,reason,created_at,updated_at) VALUES (?,'APPLY','left_for_you','Apply yourself: this is a LinkedIn job page',1,1)").run(acme);
    assert.deepEqual(siteOf(applyUrl(store, acme)).kind, 'blocked');
    // Acme: its Greenhouse board, which says it is Acme's, has the same role.
    let r = await resolveJob(store, acme, get);
    assert.equal(r.found, 'https://job-boards.greenhouse.io/acme/jobs/123', "Greenhouse's own link, not the company page it points to");
    const imports = (url: string | null) => db.prepare("SELECT count(*) n FROM tasks WHERE kind='import' AND entity_id='resolver' AND input_key=?").pluck().get(url);
    assert.equal(imports(r.found), 1, 'imported as its own job');
    assert.deepEqual([applyUrl(store, acme), siteOf(applyUrl(store, acme)).kind], ['https://www.linkedin.com/jobs/view/1', 'blocked'], "not the ad's link");
    assert.equal((db.prepare('SELECT state FROM auto_apply WHERE job_id=?').get(acme) as any).state, 'left_for_you');
    // Beta: Studio already has Beta's own Lever posting, so nothing is fetched or imported, and you choose one of them.
    asked.length = 0;
    r = await resolveJob(store, beta, get);
    assert.deepEqual([r.found, r.how, asked.length], ['https://jobs.lever.co/beta/0a1b2c3d-0000-4000-8000-000000000001', 'a posting Studio already has', 0]);
    assert.equal(imports(r.found), 0);
    assert.deepEqual(deckOrder(store, 'any').filter(j => j.company === 'Beta').map(j => j.id).sort(), [beta, betaOwn].sort());
    r = await resolveJob(store, otter, get);
    assert.deepEqual([r.found, r.how], ['https://job-boards.greenhouse.io/otterai/jobs/7569012003', 'Greenhouse board otterai'], 'a lookalike board without the role is passed over');
    // Gamma: no board has it; recorded, and not searched again for 14 days.
    r = await resolveJob(store, gamma, get);
    assert.equal(r.found, null);
    assert.equal(applyUrl(store, gamma), 'https://www.linkedin.com/jobs/view/3');
    assert.deepEqual(toResolve(store), [], 'all four were searched');
    assert.deepEqual(toResolve(store, Date.now() + 15 * 86400000), [gamma], 'Gamma again after 14 days (found ones never)');
  } finally { db.close(); }
});

// Neuralink, Snowflake and Chewy sat in Apply yourself because the hourly search hadn't reached them, and
// LangChain's "Deployed Engineer" because it never would: its title isn't one of your roles. A job you applied to is
// searched at once, whatever its title, and once a day after that while it waits there.
test('A pick left for you because of its ad link is searched at once, then daily; nothing else is', async () => {
  const db = database(':memory:'), store = new Store(db), DAY = 86400000;
  const add = async (company: string, url: string, reason: string | null) => {
    store.enqueue('import', 'manual', company, {title: 'Deployed Engineer (Atlanta)', company, location: 'Atlanta, GA', text: 'Python and SQL.', url});
    await new Worker(store).run(store.claim('t')!); const id = store.jobs().find(j => j.company === company)!.id;
    if (reason) db.prepare("INSERT INTO auto_apply (job_id,verdict,state,reason,created_at,updated_at) VALUES (?,'APPLY','left_for_you',?,1,1)").run(id, reason);
    return id; };
  const chain = await add('Chainco', 'https://www.linkedin.com/jobs/view/11', 'Apply yourself: this is a LinkedIn job page');
  const agency = await add('Some Recruiter', 'https://www.linkedin.com/jobs/view/12', 'Apply yourself: this is a LinkedIn job page');
  await add('Not Picked', 'https://www.linkedin.com/jobs/view/13', null);
  await add('Own Form', 'https://jobs.lever.co/own/0a1b2c3d-0000-4000-8000-000000000009', '1 question needs your answer');
  await add('Broken', 'https://www.linkedin.com/jobs/view/14', 'the page shows a CAPTCHA');
  const asked: string[] = [];
  const get = async (url: string) => { asked.push(url);
    if (url === 'https://api.ashbyhq.com/posting-api/job-board/chainco') return {body: JSON.stringify({jobs: [{title: 'Deployed Engineer (Atlanta)', location: 'Atlanta, GA', jobUrl: 'https://jobs.ashbyhq.com/chainco/3e31c750-67f2-4d3d-ac29-48a2b57cf4bd'}]})};
    throw new Error('404'); };
  try {
    assert.deepEqual(toResolve(store), [], 'the hourly search skips this title');
    assert.deepEqual(picksToSearch(store).sort(), [chain, agency].sort(), 'your Apply does not');
    const now = Date.now();
    assert.equal(await searchPicks(store, get), 1);
    assert.equal(db.prepare("SELECT input_key FROM tasks WHERE kind='import' AND entity_id='resolver'").pluck().get(), 'https://jobs.ashbyhq.com/chainco/3e31c750-67f2-4d3d-ac29-48a2b57cf4bd');
    const left = db.prepare('SELECT state, reason FROM auto_apply WHERE job_id=?').get(chain) as any;
    assert.equal(left.state, 'left_for_you'); assert.match(left.reason, /^Apply yourself: .*its own job: choose one/, 'you choose the ad or its posting');
    assert.equal((db.prepare('SELECT state FROM auto_apply WHERE job_id=?').get(agency) as any).state, 'left_for_you', 'no employer posting: still yours');
    assert.ok(!asked.some(u => /linkedin/i.test(u)), 'LinkedIn is never read');
    assert.deepEqual(picksToSearch(store), [], 'not again today');
    assert.deepEqual(picksToSearch(store, now + DAY + 60000), [agency], 'once a day while it waits; a found one never');
    // A search that fails outright (it records nothing) waits an hour instead of repeating every check.
    db.prepare("DELETE FROM job_events WHERE job_id=? AND kind='employer_search'").run(agency);
    assert.deepEqual(picksToSearch(store), []);
    assert.deepEqual(picksToSearch(store, now + 3600000 + 60000), [agency]);
  } finally { db.close(); }
});

test("Amazon's own search: the same title in the same US city and state, else nothing", async () => {
  const at = (location: string, n: number, title = 'Machine Learning Engineer') => ({title, location, job_path: `/en/jobs/${n}/machine-learning-engineer`});
  const find = async (company: string, location: string, jobs: object[]) => { const asked: string[] = [];
    const p = await boards(async url => { asked.push(url); if (url.startsWith('https://www.amazon.jobs/en/search.json?')) return {body: JSON.stringify({jobs})}; throw new Error('404'); }, {company, title: 'Machine Learning Engineer', location});
    return {url: p?.url ?? null, amazon: asked.some(u => u.includes('amazon.jobs'))}; };
  const seattle = at('US, WA, Seattle', 1);
  // The only posting with the title was in Seattle; the ad was for Arlington, VA: another job.
  assert.equal((await find('Amazon', 'Arlington, VA', [seattle])).url, null);
  assert.equal((await find('Amazon', 'Arlington, VA', [at('US, TX, Arlington', 2)])).url, null, 'the same city name in another state');
  assert.equal((await find('Amazon Web Services (AWS)', 'Seattle, WA', [at('BR, SP, Sao Paulo', 3), seattle, at('US, WA, Seattle', 4, 'Senior Machine Learning Engineer')])).url, 'https://www.amazon.jobs/en/jobs/1/machine-learning-engineer');
  assert.equal((await find('Amazon', 'Seattle, WA', [seattle, at('US, WA, Seattle', 5)])).url, null, 'two in one city: none chosen');
  assert.equal((await find('Amazon', 'United States', [seattle])).url, null, 'no city to check');
  assert.equal((await find('Amazon', 'Seattle, WA', [{...seattle, job_path: '//evil.example/en/jobs/1/x'}])).url, null, "only Amazon's own job pages");
  // A job page reposting Amazon's ad keeps its own name in Studio (and its cover letter), so it isn't matched.
  assert.deepEqual(await find('Tech Ladies®', 'Seattle, WA', [seattle]), {url: null, amazon: false});
});

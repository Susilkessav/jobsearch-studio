// More public job feeds (backlog item 8): Workable, Recruitee and SmartRecruiters boards are followed like Greenhouse,
// Ashby and Lever ones, keeping only roles that fit. SmartRecruiters is read page by page, a short list is not taken as
// complete, and its posting details are fetched only for fitting titles. A job imported with its page text (the
// extension always sends it) still follows its board.
import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {boardOf, boardOnPage, followBoard} from '../../apps/server/src/boards.ts';

const desc = '<p>Build pipelines in Python and SQL. 0-2 years of experience.</p>'.repeat(5);

test('Workable, Recruitee and SmartRecruiters links name their board', () => {
  assert.deepEqual(boardOf('https://apply.workable.com/rokt/'), {ats: 'workable', board: 'rokt'});
  assert.equal(boardOf('https://apply.workable.com/j/361B100E01'), null, 'a short job link names no account');
  assert.deepEqual(boardOf('https://bunq.recruitee.com/o/data-engineer'), {ats: 'recruitee', board: 'bunq'});
  assert.deepEqual(boardOf('https://jobs.smartrecruiters.com/BoschGroup/744000160126689-data-engineer'), {ats: 'smartrecruiters', board: 'BoschGroup'});
  assert.deepEqual(boardOnPage('<a href="https://apply.workable.com/acme/">Jobs</a>', 'https://acme.com/careers'), {ats: 'workable', board: 'acme'});
});

test('followed Workable, Recruitee and SmartRecruiters boards keep the roles that fit you', async () => {
  const db = database(':memory:'), store = new Store(db), asked: string[] = [];
  const sr = (n: number, name: string) => ({id: String(9000 + n), name, company: {identifier: 'Acme', name: 'Acme'}, releasedDate: '2026-11-01T00:00:00Z'});
  const srAll = [...Array.from({length: 100}, (_, i) => sr(i, `Account Executive ${i}`)), sr(100, 'Data Engineer'), sr(101, 'Store Associate')];
  const fetcher = async (url: string) => {
    asked.push(url); const body = (x: any) => ({body: JSON.stringify(x), url, status: 200});
    if (url.startsWith('https://apply.workable.com/api/v1/widget/accounts/acmew')) return body({name: 'Acme', jobs: [
      {title: 'Data Engineer', shortcode: 'AB12', url: 'https://apply.workable.com/j/AB12', description: desc, city: 'Boston', state: 'MA', country: 'United States', telecommuting: false, published_on: '2026-11-01'},
      {title: 'Account Executive', shortcode: 'CD34', url: 'https://apply.workable.com/j/CD34', description: desc, city: 'Boston', country: 'United States'}]});
    if (url === 'https://acmer.recruitee.com/api/offers/') return body({offers: [
      {id: 77, title: 'Machine Learning Engineer', careers_url: 'https://acmer.recruitee.com/o/ml', description: desc, location: 'Remote, United States', remote: true, company_name: 'AcmeR'},
      {id: 78, title: 'Office Manager', careers_url: 'https://acmer.recruitee.com/o/om', description: desc, location: 'Austin, TX'}]});
    // SmartRecruiters ignores case in a company id (Studio keeps board names lower-cased).
    if (url.toLowerCase().startsWith('https://api.smartrecruiters.com/v1/companies/acme/postings?')) return body(/offset=100/.test(url) ? {totalFound: 102, content: srAll.slice(100)} : {totalFound: 102, content: srAll.slice(0, 100)});
    if (url.toLowerCase() === 'https://api.smartrecruiters.com/v1/companies/acme/postings/9100') return body({name: 'Data Engineer', company: {name: 'Acme'}, location: {city: 'Chicago', region: 'IL', country: 'us'},
      jobAd: {sections: {jobDescription: {title: 'Job', text: desc}}}, postingUrl: 'https://jobs.smartrecruiters.com/Acme/9100'});
    return {body: '<html></html>', url, status: 200};
  };
  try {
    for (const [ats, board] of [['workable', 'acmew'], ['recruitee', 'acmer'], ['smartrecruiters', 'Acme']] as const) followBoard(store, 'Acme', {ats, board, careersUrl: 'https://acme.example/careers'});
    const w = new Worker(store, fetcher as any);
    for (let t; (t = store.claim('t'));) await w.run(t);
    assert.deepEqual(store.jobs().map(j => j.title).sort(), ['Data Engineer', 'Data Engineer', 'Machine Learning Engineer'], 'no sales, office or store roles');
    assert.ok(store.jobs().some(j => j.url === 'https://jobs.smartrecruiters.com/Acme/9100'));
    assert.equal(asked.filter(u => /postings\/\d+/.test(u)).length, 1, 'details fetched only for the fitting SmartRecruiters title');
    assert.ok(asked.some(u => /offset=100/.test(u)), 'every page read');
  } finally { db.close(); }
});

test('an Ashby board whose name has a space can be followed', () => {
  const db = database(':memory:'), store = new Store(db);
  try { assert.equal(followBoard(store, 'Bioscope AI', {ats: 'ashby', board: 'bioscope ai', careersUrl: 'https://jobs.ashbyhq.com/Bioscope%20AI'}).added, true); }
  finally { db.close(); }
});

test('a job imported with its page text still follows its board', async () => {
  const db = database(':memory:'), store = new Store(db);
  const fetcher = async (url: string) => url === 'https://boards-api.greenhouse.io/v1/boards/acme/jobs/5' ? {url, status: 200, body: JSON.stringify({id: 5, title: 'Data Engineer', location: {name: 'Boston, MA'},
    absolute_url: 'https://job-boards.greenhouse.io/acme/jobs/5', content: desc, first_published: '2026-11-01T00:00:00Z', updated_at: '2026-11-01T00:00:00Z', questions: []})} : {url, status: 200, body: '{"jobs":[],"meta":{"total":0}}'};
  try {
    store.enqueue('import', 'manual', 'gh5', {url: 'https://job-boards.greenhouse.io/acme/jobs/5', title: 'Data Engineer', company: 'Acme', text: 'Build pipelines in Python and SQL. '.repeat(10)});
    await new Worker(store, fetcher as any, {followBoards: true}).run(store.claim('t')!);
    assert.ok(db.prepare("SELECT 1 FROM sources WHERE source_key='greenhouse:acme'").get(), 'the board is followed');
  } finally { db.close(); }
});

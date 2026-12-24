// Workday boards (docs/JOB-COLLECTION.md phase 4): a followed Workday site is searched by your role terms,
// a new fitting posting is opened once and kept, one seen before is only seen again, one that doesn't fit is
// remembered and never reopened, and a posting missing from a search is never marked closed (it's a window, not a list).
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {boardOf} from '../../apps/server/src/boards.ts';
import {workdayBoardOf, workdaySearch} from '../../apps/server/src/workday.ts';

const HOST = 'nvidia.wd5.myworkdayjobs.com', SITE = 'nvidiaexternalcareersite';
const listed = (n: number, title: string) => ({title, externalPath: `/job/US-CA-Santa-Clara/${title.replace(/\W+/g, '-')}_JR${n}`, postedOn: 'Posted Today', bulletFields: [`JR${n}`]});
const detail = (n: number, title: string, text: string) => ({jobPostingInfo: {title, location: 'US, CA, Santa Clara', jobDescription: text, startDate: '2026-11-20', jobReqId: `JR${n}`,
  externalUrl: `https://${HOST}/NVIDIAExternalCareerSite/job/US-CA-Santa-Clara/${title.replace(/\W+/g, '-')}_JR${n}`}, hiringOrganization: {name: '2100 NVIDIA USA'}});

test('A Workday link names its site; any link on the site is the same board', () => {
  assert.deepEqual(workdayBoardOf('https://nvidia.wd5.myworkdayjobs.com/en-US/NVIDIAExternalCareerSite/job/X_JR1'), {host: HOST, tenant: 'nvidia', site: 'NVIDIAExternalCareerSite'});
  assert.deepEqual(boardOf('https://cadence.wd1.myworkdayjobs.com/University_Talent_NCG/job/SAN-JOSE/Software-Engineer_R1'), {ats: 'workday', board: 'cadence.wd1.myworkdayjobs.com/University_Talent_NCG'});
  assert.equal(workdayBoardOf('https://example.com/careers'), null);
});

test('The search pages until a short page, keeps only titles in your families, once each', async () => {
  const asked: any[] = [];
  const post = async (_url: string, body: string) => { const b = JSON.parse(body); asked.push([b.searchText, b.offset]);
    const page = b.offset === 0 ? Array.from({length: 20}, (_, i) => listed(i, i % 2 ? 'Software Engineer' : 'Accountant')) : [listed(100, 'Data Engineer')];
    return {body: JSON.stringify({total: 21, jobPostings: page})}; };
  const found = await workdaySearch(post, {host: HOST, tenant: 'nvidia', site: SITE}, ['software engineer']);
  assert.deepEqual(asked, [['software engineer', 0], ['software engineer', 20]]);
  assert.equal(found.length, 11, '10 engineers and 1 data engineer; accountants left out');
});

test('A followed Workday board: new fitting postings opened once, others remembered, nothing marked closed', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'workday-')), db = database(join(dir, 'd.sqlite')), store = new Store(db);
  try {
    let search = [listed(1, 'Software Engineer, New College Grad 2027'), listed(2, 'Senior Principal Software Engineer')];
    const opened: string[] = [];
    const fetcher = async (url: string, _s?: AbortSignal, _l?: number, _h?: Record<string, string>, post?: string) => {
      if (post !== undefined) return {body: JSON.stringify({total: search.length, jobPostings: JSON.parse(post).searchText === 'software engineer' ? search : []}), url, status: 200};
      opened.push(url);
      const n = Number(/_JR(\d+)$/.exec(url)![1]);
      return {body: JSON.stringify(detail(n, n === 1 ? 'Software Engineer, New College Grad 2027' : 'Senior Principal Software Engineer', n === 1 ? 'New college graduates; 0-1 years.' : '15+ years of experience required.')), url, status: 200};
    };
    const source = store.addBoard('NVIDIA', `${HOST}/${SITE}`, `https://${HOST}/${SITE}`, 'workday', {relevantOnly: true});
    const src = () => db.prepare('SELECT coverage_kind k, interval_seconds i, committed_cursor_json c FROM sources WHERE id=?').get(source) as any;
    assert.deepEqual([src().k, src().i], ['window', 21600]);
    const collect = async () => { store.enqueue('collect', source, String(Math.random())); await new Worker(store, fetcher as any).run(store.claim('w')!); };
    await collect();
    assert.deepEqual(store.jobs().map(j => [j.company, j.title, j.availability]), [['NVIDIA', 'Software Engineer, New College Grad 2027', 'open']]);
    assert.deepEqual(JSON.parse(src().c).skipped, ['jr2'], 'the senior role is remembered');
    assert.equal(opened.length, 2);
    await collect();
    assert.equal(opened.length, 2, 'nothing reopened on the next run');
    search = []; await collect();
    assert.equal(store.jobs()[0].availability, 'open', 'missing from a search is not closed');
  } finally { db.close(); rmSync(dir, {recursive: true, force: true}); }
});

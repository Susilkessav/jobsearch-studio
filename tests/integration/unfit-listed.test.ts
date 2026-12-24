// A job you already have that stops fitting your filter (now too senior, or another kind of role) is still on its
// board, so it is never marked no longer listed (40 were, and that mark also takes a job out of the
// Auto-apply queue). It is updated, so it no longer counts as a fit. A new posting that doesn't fit still isn't
// added, one off the board is still marked, and a wrong mark is corrected, in Pipeline too.
import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../../apps/server/src/db.ts';
import {Store, relevantJob} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {stageOf} from '../../apps/server/src/stage.ts';

type Post = {id: number; title: string; years?: string};
const text = (p: Post) => `<p>Build data pipelines in Python and SQL. ${p.years ?? '0-2'} years of experience required.</p>`;

for (const ats of ['greenhouse', 'smartrecruiters'] as const) test(`${ats}: a job that stops fitting stays listed`, async () => {
  const db = database(':memory:'), store = new Store(db), opened: string[] = [];
  let list: Post[] = [];
  const fetcher = async (url: string) => {
    const ok = (body: unknown) => ({body: JSON.stringify(body), url, status: 200});
    const one = /\/postings\/(\d+)$/.exec(url)?.[1];
    if (one) {
      const p = list.find(x => String(x.id) === one)!; opened.push(one);
      return ok({name: p.title, company: {name: 'Acme'}, location: {city: 'Chicago', region: 'IL', country: 'us'},
        jobAd: {sections: {jobDescription: {title: 'Job', text: text(p)}}}, postingUrl: `https://jobs.smartrecruiters.com/Acme/${one}`});
    }
    if (url.includes('/postings?')) return ok({totalFound: list.length, content: list.map(p => ({id: String(p.id), name: p.title, company: {identifier: 'Acme', name: 'Acme'}}))});
    if (url.includes('greenhouse')) return ok({meta: {total: list.length}, jobs: list.map(p => ({id: p.id, internal_job_id: p.id, title: p.title,
      location: {name: 'Chicago, IL'}, absolute_url: `https://boards.greenhouse.io/acme/jobs/${p.id}`, content: text(p)}))});
    return {body: '<html></html>', url, status: 200};
  };
  const board = store.addBoard('Acme', 'acme', 'https://acme.example/careers', ats, {relevantOnly: true});
  const check = async (...posts: Post[]) => {
    list = posts; opened.length = 0;
    const id = store.enqueue('collect', board, String(Math.random())); await new Worker(store, fetcher as any).run(store.claim('w')!);
    assert.deepEqual(db.prepare('SELECT state s, last_error_json e FROM tasks WHERE id=?').get(id), {s: 'succeeded', e: null});
  };
  const marks = () => Object.fromEntries((db.prepare('SELECT d.external_key k, l.availability a FROM listings l JOIN source_documents d ON d.id=l.document_id').all() as any[]).map(r => [r.k, r.a]));
  const jobId = (key: number) => (db.prepare('SELECT jl.job_id j FROM job_listings jl JOIN listings l ON l.id=jl.listing_id JOIN source_documents d ON d.id=l.document_id WHERE d.external_key=?').get(String(key)) as any).j as string;
  const fits = (key: number) => relevantJob(store.job(jobId(key))!);
  const fit = (id: number): Post => ({id, title: 'Data Engineer'});
  try {
    await check(fit(1), fit(2), fit(3)); assert.ok(fits(1) && fits(2) && fits(3));

    // 1 now asks for 8 years, 2 becomes another kind of role, 3 leaves the board. 4 and 5 are new and don't fit.
    const after: Post[] = [{id: 1, title: 'Data Engineer', years: '8+'}, {id: 2, title: 'Account Executive'}, {id: 4, title: 'Data Engineer', years: '8+'}, {id: 5, title: 'Account Executive'}];
    await check(...after);
    assert.deepEqual(marks(), {1: 'open', 2: 'open', 3: 'not_listed'});
    assert.deepEqual([fits(1), fits(2)], [false, false], 'updated, so neither counts as a fit');
    assert.equal(store.job(jobId(2))!.title, 'Account Executive');
    if (ats === 'smartrecruiters') assert.ok(!opened.includes('5'), 'a new posting with another kind of title is not opened');

    // Marks made before the fix: the next check of the list puts them right, once.
    for (const k of [1, 3]) { db.prepare("UPDATE listings SET availability='not_listed' WHERE document_id=(SELECT id FROM source_documents WHERE external_key=?)").run(String(k)); }
    store.event(jobId(1), 'not_listed', {}); assert.equal(stageOf(store, jobId(1)).posting, 'removed');
    await check(...after); await check(...after);
    assert.deepEqual(marks(), {1: 'open', 2: 'open', 3: 'not_listed'});
    assert.deepEqual([stageOf(store, jobId(1)).posting, stageOf(store, jobId(3)).posting], ['listed', 'removed']);
    assert.equal((db.prepare("SELECT count(*) n FROM job_events WHERE kind='listed_again'").get() as any).n, 1);
  } finally { db.close(); }
});

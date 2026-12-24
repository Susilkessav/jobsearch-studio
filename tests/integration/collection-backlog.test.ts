// The collection backlog: after the Mac slept, 764 checks waited for 193 boards, and imports and lists waited
// behind them. Now a board or list has one waiting check; copies already waiting are cleared when the worker starts,
// except ones that were tried (a wait after a refusal stands); Workday and SmartRecruiters checks run beside everything
// else, for a limited time, keeping what they found and never taking an unopened posting as gone; and one site's
// requests take turns, whichever lane asks.
import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {paced} from '../../apps/server/src/poll.ts';

const HOUR = 3600000, desc = '<p>Build data pipelines in Python and SQL. 0-2 years of experience.</p>';
const until = async (ok: () => boolean) => { for (let i = 0; i < 200 && !ok(); i++) await new Promise(r => setTimeout(r, 10)); };

test('one waiting check per board or list, and waiting copies are cleared', () => {
  const db = database(':memory:'), store = new Store(db), now = Date.now();
  const waiting = (id: string) => (db.prepare("SELECT count(*) n FROM tasks WHERE entity_id=? AND state='queued'").get(id) as any).n;
  try {
    const a = store.addBoard('A', 'a', 'https://a.example/careers'), b = store.addBoard('B', 'b', 'https://b.example/careers');
    for (let i = 0; i < 5; i++) store.schedule(now + i * 12 * HOUR); // due five times, never run
    assert.deepEqual([waiting(a), waiting(b)], [1, 1]);
    assert.equal(store.enqueueOnce('list', 'simplify-newgrad', '1'), store.enqueueOnce('list', 'simplify-newgrad', '2'), 'an hourly list too');

    // Copies from before: a's never ran; one of b's was refused and waits four hours.
    for (const k of ['x', 'y']) { store.enqueue('collect', a, k); store.enqueue('collect', b, k); }
    const refused = (db.prepare("SELECT id FROM tasks WHERE entity_id=? AND input_key='y'").get(b) as any).id;
    db.prepare('UPDATE tasks SET attempts=1, due_at=?, last_error_json=? WHERE id=?').run(now + 4 * HOUR, '{"message":"Source returned HTTP 429."}', refused);
    store.enqueue('import', 'manual', 'one', {}); store.enqueue('import', 'manual', 'two', {});
    assert.equal(store.clearWaitingCopies(), 4);
    assert.deepEqual([waiting(a), waiting(b), waiting('manual')], [1, 1, 2], 'imports are never copies');
    assert.equal((db.prepare("SELECT id FROM tasks WHERE entity_id=? AND state='queued'").get(b) as any).id, refused, 'the wait after the refusal stands');
    assert.equal(store.enqueueOnce('collect', b, 'z'), refused, 'and no new check goes around it');
  } finally { db.close(); }
});

test('a slow board does not hold up an import', async () => {
  const db = database(':memory:'), store = new Store(db);
  let release = () => {}; const held = new Promise<void>(r => { release = r; }); let asked = false;
  const fetcher = async (url: string) => {
    if (url.includes('api.smartrecruiters.com')) { asked = true; await held; return {body: JSON.stringify({totalFound: 0, content: []}), url, status: 200}; }
    return {body: '<html></html>', url, status: 200};
  };
  const worker = new Worker(store, fetcher as any), board = store.addBoard('Slow', 'slow', 'https://slow.example/careers', 'smartrecruiters');
  const state = (id: string) => (db.prepare('SELECT state FROM tasks WHERE id=?').get(id) as any).state;
  try {
    db.prepare('UPDATE sources SET next_due_at=? WHERE id=?').run(Date.now() + HOUR, board);
    const check = store.enqueue('collect', board, 'k');
    const job = store.enqueue('import', 'manual', 'i', {title: 'Data Engineer', company: 'Acme', location: 'Austin, TX', text: 'Python.'});
    await worker.tick(); await until(() => asked);
    if (state(job) === 'queued') await worker.tick();
    assert.equal(state(check), 'running', 'the slow check is still going');
    assert.equal(state(job), 'succeeded', 'and the import is done');
    release(); await until(() => state(check) === 'succeeded');
  } finally { release(); await worker.stop(); db.close(); }
});

test('a SmartRecruiters check out of time brings the new postings first and takes none as gone', async () => {
  const db = database(':memory:'), store = new Store(db), opened: string[] = [];
  const item = (n: number) => ({id: String(n), name: 'Data Engineer', company: {identifier: 'Acme', name: 'Acme'}, releasedDate: '2026-11-01T00:00:00Z'});
  let list = [item(9001), item(9002)], slow = 0;
  const sent: (string | undefined)[] = [];
  const fetcher = async (url: string, _s?: AbortSignal, _l?: number, headers?: Record<string, string>) => {
    const one = /\/postings\/(\d+)$/.exec(url);
    if (one) { opened.push(one[1]); if (slow) await new Promise(r => setTimeout(r, slow));
      return {body: JSON.stringify({name: 'Data Engineer', company: {name: 'Acme'}, location: {city: 'Chicago', region: 'IL', country: 'us'},
        jobAd: {sections: {jobDescription: {title: 'Job', text: desc}}}, postingUrl: `https://jobs.smartrecruiters.com/Acme/${one[1]}`}), url, status: 200}; }
    if (url.includes('/postings?')) { sent.push(headers?.['If-None-Match']); return {body: JSON.stringify({totalFound: list.length, content: list}), url, status: 200, etag: `v${list.length}`}; }
    return {body: '<html></html>', url, status: 200};
  };
  const board = store.addBoard('Acme', 'acme', 'https://acme.example/careers', 'smartrecruiters', {relevantOnly: true});
  const collect = async (slowMs?: number) => { store.enqueue('collect', board, String(Math.random())); await new Worker(store, fetcher as any, {slowMs}).run(store.claim('w')!); };
  const run = () => (db.prepare('SELECT state FROM source_runs ORDER BY rowid DESC LIMIT 1').get() as any).state;
  try {
    await collect(); assert.equal(run(), 'complete'); assert.equal(opened.length, 2);
    list = [item(9001), item(9002), item(9003)]; opened.length = 0; slow = 300;
    await collect(150);
    assert.deepEqual(opened, ['9003'], 'the one never opened goes first, then time is up');
    assert.equal(run(), 'partial');
    assert.deepEqual((db.prepare('SELECT availability a FROM listings').all() as any[]).map(l => l.a), ['open', 'open', 'open'], 'none taken as gone');
    slow = 0; await collect();
    assert.equal(run(), 'complete');
    assert.equal(sent.at(-1), 'v2', 'the cut-short list was not remembered as read');
  } finally { db.close(); }
});

test('a Workday check out of time keeps its place', async () => {
  const db = database(':memory:'), store = new Store(db), opened: string[] = [], HOST = 'acme.wd5.myworkdayjobs.com';
  const found = [1, 2].map(n => ({title: 'Software Engineer', externalPath: `/job/Austin/Software-Engineer_JR${n}`, bulletFields: [`JR${n}`]}));
  const fetcher = async (url: string, _s?: AbortSignal, _l?: number, _h?: Record<string, string>, post?: string) => {
    if (post !== undefined) return {body: JSON.stringify({total: 2, jobPostings: JSON.parse(post).searchText === 'software engineer' ? found : []}), url, status: 200};
    opened.push(url.slice(-3)); await new Promise(r => setTimeout(r, 300));
    return {body: JSON.stringify({jobPostingInfo: {title: 'Software Engineer', location: 'Austin, TX', jobDescription: desc, externalUrl: `https://${HOST}/Ext${new URL(url).pathname.slice(-40)}`}, hiringOrganization: {name: 'Acme'}}), url, status: 200};
  };
  const board = store.addBoard('Acme', `${HOST}/ext`, `https://${HOST}/ext`, 'workday', {relevantOnly: true});
  const collect = async (slowMs?: number) => { store.enqueue('collect', board, String(Math.random())); await new Worker(store, fetcher as any, {slowMs}).run(store.claim('w')!);
    return (db.prepare('SELECT state FROM source_runs ORDER BY rowid DESC LIMIT 1').get() as any).state; };
  try {
    assert.equal(await collect(150), 'partial'); assert.deepEqual(opened, ['JR1']);
    assert.equal(await collect(), 'complete'); assert.deepEqual(opened, ['JR1', 'JR2'], 'goes on with the next posting');
  } finally { db.close(); }
});

test('one site answers one request at a time, whichever lane asks', async () => {
  let going = 0, most = 0;
  const f = paced(async url => { going++; most = Math.max(most, going); await new Promise(r => setTimeout(r, 10)); going--; if (url.endsWith('bad')) throw new Error('no'); return {body: '', url, status: 200}; },
    {sleep: async () => {}});
  const r = await Promise.allSettled(['a', 'bad', 'b'].map(p => f(`https://api.smartrecruiters.com/${p}`)));
  assert.deepEqual(r.map(x => x.status), ['fulfilled', 'rejected', 'fulfilled'], 'a failure does not stop the next');
  assert.equal(most, 1);
});

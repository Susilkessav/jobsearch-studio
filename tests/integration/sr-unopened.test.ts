// A SmartRecruiters posting still on the board's list is never taken as gone because its page didn't open (a
// failed page dropped the posting, so it was marked no longer listed, and the list's saved ETag could keep it so). One
// off the list still is. A failed page is tried again next time, one that answers "not found" is not waited for. A
// refusal stops the check at once, keeps what was opened, takes nothing as gone, and waits as long as the site asked.
import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {createApp} from '../../apps/server/src/api.ts';

const desc = '<p>Build data pipelines in Python and SQL. 0-2 years of experience.</p>';

function setup() {
  const db = database(':memory:'), store = new Store(db), opened: string[] = [], etags: (string | undefined)[] = [], fails = new Map<number, string>();
  const at = {list: [] as number[]};
  const fetcher = async (url: string, _s?: AbortSignal, _l?: number, headers?: Record<string, string>) => {
    const one = /\/postings\/(\d+)$/.exec(url)?.[1];
    if (one) {
      opened.push(one); const why = fails.get(Number(one)); if (why) throw new Error(why);
      return {body: JSON.stringify({name: 'Data Engineer', company: {name: 'Acme'}, location: {city: 'Chicago', region: 'IL', country: 'us'},
        jobAd: {sections: {jobDescription: {title: 'Job', text: desc}}}, postingUrl: `https://jobs.smartrecruiters.com/Acme/${one}`}), url, status: 200};
    }
    if (url.includes('/postings?')) {
      etags.push(headers?.['If-None-Match']);
      const etag = at.list.join('-'); if (headers?.['If-None-Match'] === etag) return {body: '', url, status: 304};
      return {body: JSON.stringify({totalFound: at.list.length, content: at.list.map(n => ({id: String(n), name: 'Data Engineer', company: {identifier: 'Acme', name: 'Acme'}}))}), url, status: 200, etag};
    }
    return {body: '<html></html>', url, status: 200};
  };
  const board = store.addBoard('Acme', 'acme', 'https://acme.example/careers', 'smartrecruiters', {relevantOnly: true});
  const check = async (...list: number[]) => {
    at.list = list; opened.length = 0;
    const id = store.enqueue('collect', board, String(Math.random())); await new Worker(store, fetcher as any).run(store.claim('w')!);
    return {task: db.prepare('SELECT state, due_at, last_error_json e FROM tasks WHERE id=?').get(id) as any, run: (db.prepare('SELECT state FROM source_runs ORDER BY rowid DESC LIMIT 1').get() as any).state};
  };
  const jobs = () => Object.fromEntries((db.prepare('SELECT d.external_key k, l.availability a FROM listings l JOIN source_documents d ON d.id=l.document_id').all() as any[]).map(r => [r.k, r.a]));
  return {db, store, board, check, jobs, opened, etags, fails};
}

test('a posting on the list whose page fails stays open, and is tried again', async () => {
  const {db, check, jobs, opened, etags, fails} = setup();
  try {
    await check(1001, 1002); assert.deepEqual(jobs(), {1001: 'open', 1002: 'open'});
    // 1002's page times out, 1003 is new and times out too, and 1001 left the list.
    fails.set(1002, 'The operation was aborted due to timeout'); fails.set(1003, 'Source returned HTTP 500.');
    assert.equal((await check(1002, 1003, 1004)).run, 'complete');
    assert.deepEqual(jobs(), {1001: 'not_listed', 1002: 'open', 1004: 'open'}, 'only the one off the list is gone');
    // The same list again: not answered with "unchanged", so the new posting isn't missed.
    fails.clear(); await check(1002, 1003, 1004);
    assert.equal(etags.at(-1), '1001-1002', 'the list with failed pages was not remembered as read');
    assert.equal(jobs()[1003], 'open', 'the new posting arrives');
    // A page that answers "not found" isn't waited for, but what the list says stands.
    fails.set(1002, 'Source returned HTTP 404.'); await check(1002, 1004);
    assert.deepEqual([jobs()[1002], jobs()[1003]], ['open', 'not_listed']);
    await check(1002, 1004); assert.deepEqual(opened, [], 'unchanged: nothing is opened again');
  } finally { db.close(); }
});

test('when every page fails, the board is not called empty', async () => {
  const {db, check, jobs, fails} = setup();
  try {
    await check(1001, 1002);
    for (const n of [1001, 1002, 1003]) fails.set(n, 'Source returned HTTP 500.');
    const r = await check(1001, 1002, 1003);
    assert.deepEqual([r.task.state, r.task.e], ['succeeded', null]);
    assert.deepEqual(jobs(), {1001: 'open', 1002: 'open'});
  } finally { db.close(); }
});

test('a refusal stops the check, takes nothing as gone and waits', async () => {
  const {db, store, check, jobs, opened, fails} = setup();
  try {
    await check(1001, 1002);
    // New postings are opened first: 1003 opens, 1004 is refused. 1001 is off the list, but this check can't say so.
    fails.set(1004, 'Source returned HTTP 429; retry after 7200.');
    const before = Date.now(), r = await check(1002, 1003, 1004, 1005);
    assert.deepEqual(opened, ['1003', '1004'], 'nothing is asked after the refusal');
    assert.equal(r.run, 'partial');
    assert.deepEqual(jobs(), {1001: 'open', 1002: 'open', 1003: 'open'}, 'what was opened is kept');
    assert.equal(r.task.state, 'queued'); assert.ok(r.task.due_at >= before + 7200000, 'as long as it asked');
    const n = () => (db.prepare("SELECT count(*) n FROM tasks WHERE state='queued'").get() as any).n;
    store.schedule(Date.now() + 86400000); assert.equal(n(), 1, 'and no new check goes around the wait');
  } finally { db.close(); }
});

test('a block (403) on a posting also stops the check, and waits at least an hour', async () => {
  const {db, store, board, check, jobs, opened, fails} = setup(), app = await createApp(store);
  try {
    await check(1001, 1002);
    fails.set(1003, 'Source returned HTTP 403.');
    const before = Date.now(), r = await check(1002, 1003, 1004);
    assert.deepEqual(opened, ['1003']);
    assert.deepEqual(jobs(), {1001: 'open', 1002: 'open'});
    assert.ok(r.task.due_at >= before + 3600000);
    // A pressed Refresh doesn't cut the wait short (it also refuses one within a minute of the last check).
    db.prepare('UPDATE source_runs SET started_at=started_at-120000').run();
    const pressed = await app.inject({method: 'POST', url: `/api/v1/sources/${board}/refresh`, headers: {host: '127.0.0.1:4328', 'idempotency-key': 'refresh-403'}, payload: {}});
    assert.equal(pressed.statusCode, 202);
    assert.deepEqual(db.prepare("SELECT due_at FROM tasks WHERE state='queued'").all(), [{due_at: r.task.due_at}]);
  } finally { await app.close(); db.close(); }
});

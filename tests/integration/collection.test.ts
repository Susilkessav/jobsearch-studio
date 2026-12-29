// Job collection (docs/JOB-COLLECTION.md phases 1–3): each source's yield is measured; boards and lists are
// read only when they changed (304); a site that rate-limits is left alone for hours; each board is checked as often as
// it posts roles that fit you; the new-grad lists are read, and a posting on two lists is imported once.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {gunzipSync} from 'node:zlib';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {backoff, fetchIfChanged, intervalFor, paced, retryAfterMs} from '../../apps/server/src/poll.ts';
import {ageDays, markdownRows, zapplyTarget} from '../../apps/server/src/lists.ts';
import {sourceYield} from '../../apps/server/src/yield.ts';

const HOUR = 3600000;
function fixture() { const dir = mkdtempSync(join(tmpdir(), 'collection-')), db = database(join(dir, 'd.sqlite')), store = new Store(db); return {db, store, close() { db.close(); rmSync(dir, {recursive: true, force: true}); }}; }

test('A rate limit waits hours (or what the site asked), other failures minutes', () => {
  assert.deepEqual([1, 2, 3].map(n => backoff('Source returned HTTP 429.', n).wait), [HOUR, 4 * HOUR, 12 * HOUR]);
  assert.equal(backoff('Source returned HTTP 429.', 4).retry, false, 'four tries in all');
  assert.equal(backoff('Source returned HTTP 429; retry after 7200.', 1).wait, 2 * HOUR);
  assert.equal(retryAfterMs('Source returned HTTP 503; retry after Sun, 22 Nov 2026 12:00:00 GMT.', Date.parse('2026-11-22T11:00:00Z')), HOUR);
  assert.deepEqual(backoff('fetch failed', 1), {retry: true, wait: 30000});
  assert.equal(backoff('fetch failed', 5).retry, false);
});

test('A site that refused is left alone until its cool-down ends; Workday is asked at most every 3 seconds', async () => {
  let t = 0, calls = 0; const slept: number[] = [];
  const f = paced(async url => { calls++; if (url.includes('wmg')) throw new Error('Source returned HTTP 429.'); return {body: 'ok', url, status: 200}; },
    {now: () => t, sleep: async ms => { slept.push(ms); t += ms; }});
  await assert.rejects(f('https://wmg.wd1.myworkdayjobs.com/a'), /429/);
  await assert.rejects(f('https://wmg.wd1.myworkdayjobs.com/b'), /HTTP 429; retry after 3600/);
  assert.equal(calls, 1, 'the second link never reached the site');
  t += HOUR; await assert.rejects(f('https://wmg.wd1.myworkdayjobs.com/c'), /429/); assert.equal(calls, 2, 'after an hour it is asked again');
  await f('https://cadence.wd1.myworkdayjobs.com/a'); await f('https://cadence.wd1.myworkdayjobs.com/b');
  assert.deepEqual(slept, [3000], 'the second Workday request waited 3 s');
});

test('Each board is checked as often as it posts roles that fit you', () => {
  assert.deepEqual([[10, 12, false], [3, 5, false], [1, 1, false], [0, 2, false], [0, 0, false], [0, 0, true], [9, 9, true]].map(([a, b, s]) => intervalFor(a as number, b as number, s as boolean) / 3600),
    [1, 3, 6, 12, 24, 3, 1]);
});

test('Conditional requests: the validators are sent back, a 304 is "unchanged", and they are kept only once used', async () => {
  const f = fixture();
  try {
    const sent: (Record<string, string> | undefined)[] = [];
    const fetcher = async (url: string, _s?: AbortSignal, _l?: number, headers?: Record<string, string>) => { sent.push(headers);
      return headers?.['If-None-Match'] === 'W/"v1"' ? {body: '', url, status: 304} : {body: '[]', url, status: 200, etag: 'W/"v1"'}; };
    const first = await fetchIfChanged(f.store, fetcher, 'https://example.com/list');
    assert.ok(first);
    assert.ok(await fetchIfChanged(f.store, fetcher, 'https://example.com/list'), 'not saved yet: fetched in full again');
    first!.save();
    assert.equal(await fetchIfChanged(f.store, fetcher, 'https://example.com/list'), null);
    assert.deepEqual(sent.map(h => h?.['If-None-Match'] ?? null), [null, null, 'W/"v1"']);
  } finally { f.close(); }
});

test('An unchanged board: one 304, its jobs stay open, and the careers page is checked once a week', async () => {
  const f = fixture();
  try {
    const post = {id: 101, internal_job_id: 1101, title: 'Data Engineer I', location: {name: 'Chicago, IL'}, absolute_url: 'https://job-boards.greenhouse.io/example/jobs/101', content: '0-2 years.', first_published: '2026-11-20T00:00:00Z', updated_at: '2026-11-20T00:00:00Z'};
    let careers = 0, board = 0;
    const fetcher = async (url: string, _s?: AbortSignal, _l?: number, headers?: Record<string, string>) => {
      if (url === 'https://example.com/careers') { careers++; return {body: '<a href="https://job-boards.greenhouse.io/example">Jobs</a>', url, status: 200}; }
      board++; if (headers?.['If-None-Match'] === 'W/"b1"') return {body: '', url, status: 304};
      return {body: JSON.stringify({jobs: [post], meta: {total: 1}}), url, status: 200, etag: 'W/"b1"'};
    };
    const source = f.store.addBoard('Example', 'example', 'https://example.com/careers');
    const collect = async () => { f.store.enqueue('collect', source, String(Math.random())); await new Worker(f.store, fetcher as any).run(f.store.claim('w')!); };
    await collect(); await collect();
    assert.deepEqual([careers, board], [1, 2]);
    assert.equal(f.store.jobs()[0].availability, 'open', 'still listed after a 304');
    const runs = f.db.prepare("SELECT state FROM source_runs ORDER BY started_at").all() as {state: string}[];
    assert.deepEqual(runs.map(r => r.state), ['complete', 'complete']);
    const retained = f.db.prepare(`SELECT d.external_key key, v.payload FROM source_documents d
      JOIN document_versions v ON v.document_id=d.id ORDER BY d.external_key`).all() as {key: string; payload: Buffer}[];
    assert.deepEqual(retained.map(row => row.key), ['101', 'board-inventory']);
    assert.deepEqual(JSON.parse(gunzipSync(retained[0].payload).toString()), post);
    const inventory = JSON.parse(gunzipSync(retained[1].payload).toString());
    assert.deepEqual(Object.keys(inventory).sort(), ['entries', 'sha256']);
    assert.equal(inventory.entries, 1);
    assert.match(inventory.sha256, /^[0-9a-f]{64}$/);
  } finally { f.close(); }
});

test('New-grad lists: their tables read, zapply links decoded, interns and no-sponsor roles skipped, one import per posting', async () => {
  assert.equal(zapplyTarget('https://zapply.jobs/l/d/greenhouse-affirm-8201469003?s=gh'), 'https://job-boards.greenhouse.io/affirm/jobs/8201469003');
  assert.equal(zapplyTarget('https://zapply.jobs/l/d/ashby-snowflake-e194759e-3a20-47c9-868d-f47179613897'), 'https://jobs.ashbyhq.com/snowflake/e194759e-3a20-47c9-868d-f47179613897');
  assert.equal(zapplyTarget('https://zapply.jobs/l/d/workday-wmg-123'), null, 'Workday links redirect instead');
  assert.deepEqual(['14h', '2d', '3w', '1mo', ''].map(ageDays), [14 / 24, 2, 21, 30, null]);
  const speedy = `| Company | Position | Location | Salary | Posting | Age |\n|---|---|---|---|---|---|\n| <a href="https://affirm.com"><strong>Affirm</strong></a> | Software Engineer I | Remote | $150k | <a href="https://job-boards.greenhouse.io/affirm/jobs/8201469003"><img alt="Apply"/></a> | 1d |\n| <a href="https://x.com"><strong>Big Co</strong></a> | Senior Software Engineer | NYC | | <a href="https://job-boards.greenhouse.io/bigco/jobs/1"><img/></a> | 1d |`;
  assert.equal(markdownRows(speedy)[0]['posting.url'], 'https://job-boards.greenhouse.io/affirm/jobs/8201469003');
  const zapply = `| Company | Role | Location | Posted | Visa | **Apply** |\n|---|---|---|---|---|---|\n| **Affirm** | Software Engineer I | Remote US | 1d | ✅ Sponsor | [<img alt="Apply">](https://zapply.jobs/l/d/greenhouse-affirm-8201469003?s=x) |\n| **Neros** | Software Engineer Intern - Summer 2027 | Torrance | 14h | | [<img>](https://zapply.jobs/l/d/greenhouse-neros-5) |\n| **Defense Co** | Software Engineer | VA | 2d | ❌ No Sponsor | [<img>](https://zapply.jobs/l/d/greenhouse-defense-6) |\n| **Old Co** | Data Engineer | Remote | 3w | | [<img>](https://zapply.jobs/l/d/greenhouse-oldco-7) |`;
  const f = fixture();
  try {
    const fetcher = async (url: string) => ({body: url.includes('speedyapply') ? speedy : zapply, url, status: 200});
    for (const list of ['speedyapply', 'zapply']) { f.store.enqueue('list', list, '1'); await new Worker(f.store, fetcher as any).run(f.store.claim('w')!); }
    const imports = f.db.prepare("SELECT entity_id e, input_key k FROM tasks WHERE kind='import'").all();
    assert.deepEqual(imports, [{e: 'speedyapply', k: 'https://job-boards.greenhouse.io/affirm/jobs/8201469003'}],
      'Affirm on both lists is one import; Senior, the intern, no-sponsor and three-week-old roles are skipped');
  } finally { f.close(); }
});

test('What each source finds: jobs, fit, submitted, copies and how soon after posting', async () => {
  const f = fixture();
  try {
    const add = async (origin: string, key: string, title: string) => { const id = f.store.enqueue('import', origin, key, {title, company: 'Acme', location: 'US', text: 'Python.'});
      await new Worker(f.store).run(f.store.claim('w')!); return JSON.parse((f.db.prepare('SELECT payload_json p FROM tasks WHERE id=?').get(id) as any).p).jobIds[0] as string; };
    const a = await add('simplify', 'a', 'Data Engineer'), b = await add('simplify', 'b', 'ML Engineer'), c = await add('manual', 'c', 'Backend Engineer');
    f.store.event(a, 'triage', {verdict: 'APPLY'}); f.store.event(b, 'triage', {verdict: 'SKIP'}); f.store.event(c, 'triage', {verdict: 'APPLY-WITH-REFERRAL'});
    f.store.event(c, 'submitted', {});
    // The Simplify list's copy of the job you pasted, ten minutes later.
    const later = f.store.enqueue('import', 'simplify', 'c2', {title: 'Backend Engineer', company: 'Acme', location: 'US', text: 'Python.'});
    await new Worker(f.store).run(f.store.claim('w')!);
    f.db.prepare('UPDATE tasks SET created_at=created_at+600000 WHERE id=?').run(later);
    assert.equal(JSON.parse((f.db.prepare('SELECT payload_json p FROM tasks WHERE id=?').get(later) as any).p).jobIds[0], c);
    await add('manual', 'tsenta:abc', 'Software Engineer');
    const y = Object.fromEntries(sourceYield(f.store).map(r => [r.origin, [r.label, r.jobs, r.fit, r.submitted, r.copies]]));
    assert.deepEqual(y, {pasted: ['You (pasted links, side panel)', 1, 1, 1, 0], simplify: ['Simplify new-grad list', 3, 2, 1, 1], tsenta: ['Tsenta', 1, 0, 0, 0]});
  } finally { f.close(); }
});

// the random spread made next_due_at a fraction, which the strict table refused, and Studio crashed on start.
test('Scheduling a due board stores a whole-number due time', () => {
  const f = fixture();
  try {
    const source = f.store.addBoard('Example', 'example', 'https://example.com/careers');
    f.db.prepare('UPDATE sources SET next_due_at=0 WHERE id=?').run(source);
    f.store.schedule();
    const due = (f.db.prepare('SELECT next_due_at n FROM sources WHERE id=?').get(source) as {n: number}).n;
    assert.ok(Number.isInteger(due) && due > Date.now());
  } finally { f.close(); }
});

test('SimplifyJobs and Ashby have a bounded head start among due work', () => {
  const f = fixture();
  try {
    const ashby = f.store.addBoard('Ashby company', 'ashby-test', 'https://ashby.example/careers', 'ashby');
    const other = f.store.addBoard('Other company', 'other-test', 'https://other.example/careers');
    const oldest = f.store.enqueue('collect', other, 'old');
    const regular = f.store.enqueue('collect', other, 'regular');
    const preferred = f.store.enqueue('collect', ashby, 'ashby');
    const list = f.store.enqueue('list', 'simplify-newgrad', 'simplify');
    const retry = f.store.enqueue('collect', ashby, 'future');
    const now = Date.now();
    const setDue = f.db.prepare('UPDATE tasks SET due_at=? WHERE id=?');
    setDue.run(now - 15 * 60000, oldest);
    for (const task of [regular, preferred, list]) setDue.run(now, task);
    setDue.run(now + 60000, retry);
    for (const expected of [oldest, list, preferred, regular]) {
      const claimed = f.store.claim('test', now, 'quick')!;
      assert.equal(claimed.id, expected);
      f.store.complete(claimed, {});
    }
    assert.equal(f.store.claim('test', now, 'quick'), undefined);
  } finally { f.close(); }
});

test('An import you pressed goes before a backlog of board checks; a hiring post\'s link waits its turn', () => {
  const f = fixture();
  try {
    const board = f.store.addBoard('Some company', 'some-test', 'https://some.example/careers');
    const check = f.store.enqueue('collect', board, 'old');
    const post = f.store.enqueue('import', 'manual', 'post:linkedin:1', {url: 'https://a.example/1'});
    const first = f.store.enqueue('import', 'manual', 'ext-1', {url: 'https://a.example/2'});
    const second = f.store.enqueue('import', 'manual', 'pasted-1', {url: 'https://a.example/3'});
    const later = f.store.enqueue('import', 'manual', 'ext-2', {url: 'https://a.example/4'});
    const now = Date.now();
    const setDue = f.db.prepare('UPDATE tasks SET due_at=? WHERE id=?');
    setDue.run(now - 9 * HOUR, check);
    setDue.run(now - 2000, post);
    setDue.run(now - 1000, first);
    setDue.run(now, second);
    setDue.run(now + 60000, later); // a retry still waits for its time
    const claimed = f.store.claim('test', now, 'quick')!;
    assert.equal(claimed.id, first);
    // One of yours at a time: the next slot goes to the backlog.
    const beside = f.store.claim('test', now, 'quick')!;
    assert.equal(beside.id, check);
    f.store.complete(claimed, {}); f.store.complete(beside, {});
    for (const expected of [second, post]) {
      const t = f.store.claim('test', now, 'quick')!;
      assert.equal(t.id, expected);
      f.store.complete(t, {});
    }
    assert.equal(f.store.claim('test', now, 'quick'), undefined);
  } finally { f.close(); }
});

// Workday is never reached through a hidden browser:, after Workday had refused
// Studio's plain requests, its searches and postings ran in one, which went around the refusal. Now the careers-page
// browser and the form reader can't open Workday, not even by a redirect; a Workday link is imported with Studio's plain
// request, and a refusal is respected; and Workday boards can't be followed or resumed. The careers-page browser also
// ends a hung request, replaces a dead browser, and leaves a site that refused alone.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import {chromium} from 'playwright';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {createApp} from '../../apps/server/src/api.ts';
import {followBoard} from '../../apps/server/src/boards.ts';
import {scanInBrowser} from '../../apps/server/src/forms.ts';
import {closeCareersBrowser, inPage, NO_WORKDAY, WORKDAY_HOST} from '../../apps/server/src/careers-browser.ts';

test('a hidden browser cannot reach Workday, by link or by redirect', async () => {
  let opened = 0; const open = async () => { opened++; throw new Error('opened'); };
  for (const h of ['acme.wd5.myworkdayjobs.com', 'wd5.myworkdaysite.com', 'acme.myworkday.com']) {
    assert.ok(WORKDAY_HOST.test(h), h);
    await assert.rejects(inPage(`https://${h}/Careers`, async () => 1, open as any), /never opened in a hidden browser/);
    assert.equal(await scanInBrowser(`https://${h}/Careers/job/X_R1`), null, 'the form reader skips it');
  }
  assert.equal(opened, 0); assert.ok(!WORKDAY_HOST.test('notmyworkdayjobs.com'));

  // A redirect, in a real Chromium. The rule after NO_WORKDAY's sends every other name to this server, so if the block
  // ever failed, the request would land here and never at Workday.
  const hosts: string[] = [];
  const server = createServer((req, res) => { const host = String(req.headers.host); hosts.push(host.split(':')[0]);
    if (req.url?.startsWith('/to/')) { res.writeHead(302, {location: `http://${req.url.slice(4)}:${port}/jobs`}); res.end(); return; }
    res.writeHead(200, {'content-type': 'text/html'}); res.end('<p>here</p>'); });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r)); const port = (server.address() as AddressInfo).port;
  const browser = await chromium.launch({args: [`${NO_WORKDAY[0]} , MAP * 127.0.0.1`]});
  try {
    const page = await browser.newPage();
    await page.goto(`http://careers.acme.test:${port}/to/jobs.acme.test`);
    assert.ok(hosts.includes('jobs.acme.test'), 'an ordinary redirect is followed');
    for (const h of ['acme.wd5.myworkdayjobs.com', 'myworkdayjobs.com', 'wd5.myworkdaysite.com', 'acme.myworkday.com'])
      await assert.rejects(page.goto(`http://careers.acme.test:${port}/to/${h}`), /ERR_NAME_NOT_RESOLVED/, h);
    assert.deepEqual(hosts.filter(h => WORKDAY_HOST.test(h)), [], 'no request went to a Workday address');
  } finally { await browser.close(); server.close(); }
});

test('a Workday link is imported with a plain request, and a refusal is respected', async () => {
  const db = database(':memory:'), store = new Store(db), asked: string[] = []; let refuse = false;
  const fetcher = async (url: string) => { asked.push(url); if (refuse) throw new Error('Source returned HTTP 429; retry after 7200.');
    return {body: JSON.stringify({jobPostingInfo: {title: 'Data Engineer', location: 'Austin, TX', jobDescription: 'Python and SQL.', externalUrl: 'https://acme.wd5.myworkdayjobs.com/Ext/job/Austin/Data-Engineer_R1'}, hiringOrganization: {name: 'Acme'}}), url, status: 200}; };
  // As the app runs it: paced, and following the boards of imported jobs.
  const worker = new Worker(store, fetcher as any, {pace: true, followBoards: true});
  const add = async (n: number) => { const id = store.enqueue('import', 'manual', `k${n}`, {url: `https://acme.wd5.myworkdayjobs.com/Ext/job/Austin/Data-Engineer_R${n}`});
    await worker.run(store.claim('t')!); return db.prepare('SELECT state, due_at, last_error_json e FROM tasks WHERE id=?').get(id) as any; };
  try {
    assert.equal((await add(1)).state, 'succeeded');
    assert.deepEqual(asked, ['https://acme.wd5.myworkdayjobs.com/wday/cxs/acme/Ext/job/Austin/Data-Engineer_R1'], 'one plain request');
    assert.equal(store.jobs()[0].company, 'Acme');
    assert.equal((db.prepare("SELECT count(*) n FROM sources WHERE connector='workday'").get() as any).n, 0, 'its board is not followed');
    refuse = true; const t = await add(2);
    assert.equal(t.state, 'queued'); assert.ok(t.due_at >= Date.now() + 7000000, 'waits as long as Workday asked');
    refuse = false; const n = asked.length, next = await add(3);
    assert.equal(asked.length, n, 'and another link there is not asked for meanwhile'); assert.match(next.e, /HTTP 429/);
  } finally { db.close(); }
});

test('Workday boards cannot be followed or resumed', async () => {
  const db = database(':memory:'), store = new Store(db), app = await createApp(store), site = 'https://acme.wd5.myworkdayjobs.com/Ext';
  try {
    assert.throws(() => followBoard(store, 'Acme', {ats: 'workday', board: 'acme.wd5.myworkdayjobs.com/Ext', careersUrl: site}), /Workday boards are off/);
    const headers = {host: '127.0.0.1:4328', origin: 'http://127.0.0.1:4328'};
    let r = await app.inject({method: 'POST', url: '/api/v1/sources/find', headers, payload: {company: 'Acme', url: site}});
    assert.equal(r.statusCode, 409, r.body); assert.match(r.json().error, /Workday boards are off/);
    const old = store.addBoard('Acme', 'acme.wd5.myworkdayjobs.com/ext', site, 'workday'), other = store.addBoard('Beta', 'beta', 'https://beta.example/careers');
    const set = (id: string, state: string) => app.inject({method: 'PATCH', url: `/api/v1/sources/${id}`, headers, payload: {state}});
    for (const id of [old, other]) assert.equal((await set(id, 'paused')).statusCode, 200);
    r = await set(old, 'enabled'); assert.equal(r.statusCode, 409, r.body);
    assert.equal((await set(other, 'enabled')).statusCode, 200, 'other boards resume');
    store.schedule(Date.now() + 1000);
    assert.deepEqual((db.prepare("SELECT entity_id e FROM tasks WHERE kind='collect'").all() as any[]).map(t => t.e), [other], 'a paused Workday board is never checked');
  } finally { await app.close(); db.close(); }
});

test('a hung page ends, a dead browser is replaced, and a refusal is respected', async () => {
  let opens = 0, visits = 0, dead = false, status = 200, goto: () => Promise<void> = () => new Promise(() => {});
  const open = async () => { opens++; let up = true;
    return {isConnected: () => up && !dead, close: async () => { up = false; }, newContext: async () => ({newPage: async () => ({context: () => ({close: async () => {}}), waitForTimeout: async () => {},
      goto: async (url: string) => { visits++; await goto(); return {url: () => url, status: () => status, headers: () => ({'retry-after': '7200'})}; }})})} as any; };
  const read = (host: string, limit = 1000, how = open) => inPage(`https://${host}/careers`, async () => 'read', how, 0, 0, limit);
  try {
    await assert.rejects(read('hung.example', 50), /did not answer within/);
    goto = async () => {};
    assert.equal(await read('next.example'), 'read'); assert.equal(opens, 2, 'the next page opens in a new browser');
    dead = true; await read('next.example', 1000, async () => { dead = false; return open(); });
    assert.equal(opens, 3, 'a dead browser is replaced');
    status = 429; await assert.rejects(read('busy.example'), /HTTP 429; retry after 7200/);
    status = 200; const n = visits;
    await assert.rejects(read('busy.example'), /HTTP 429; retry after 7\d\d\d/); assert.equal(visits, n, 'not asked again');
    assert.equal(await read('next.example'), 'read', 'other sites go on');
  } finally { await closeCareersBrowser(); }
});

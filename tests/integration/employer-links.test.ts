// The employer links saved for jobs that nothing proves (UNIVERSAL-APPLYING.md 1.4): Settings → Auto-apply lists
// each with why, and the job to use instead when the posting is its own job. The list only reads: no link is removed.
import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'vite';
import {chromium} from 'playwright';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {createApp} from '../../apps/server/src/api.ts';
import {applyUrl} from '../../apps/server/src/stage.ts';
import {autoTarget} from '../../apps/server/src/target.ts';

test('Settings lists every saved link with no proof, and why; nothing is changed', async () => {
  const db = database(':memory:'), store = new Store(db), app = await createApp(store);
  const add = async (company: string, title: string, url: string) => {
    store.enqueue('import', 'manual', url, {title, company, location: 'Austin, TX', text: `${title}\nPython and SQL.`, url});
    await new Worker(store).run(store.claim('t')!); return store.jobs().find(j => j.url === url)!.id; };
  const ad = (n: number) => `https://www.linkedin.com/jobs/view/job-444700000${n}`, gh = (b: string, n: number) => `https://job-boards.greenhouse.io/${b}/jobs/${n}`;
  const browser = await chromium.launch();
  try {
    const lowes = await add('Lowes', 'Software Engineer - LCE', ad(1)), quora = await add('Quora', 'AI Engineer', ad(2)), adp = await add('ADP', 'Data Engineer', ad(3)), sent = await add('Acme', 'Data Engineer', ad(4));
    const own = await add('Quora', 'AI Engineer', gh('quora', 5)), direct = await add('Direct', 'Engineer I', gh('direct', 7));
    const link = (id: string, url: string, more = {}) => store.event(id, 'employer_link', {url, ...more});
    link(lowes, gh('lowes', 1), {how: 'found by the resolver: Greenhouse board lowes', title: 'Senior Software Engineer - OMS'});
    link(quora, gh('quora', 5), {how: 'found by the resolver: a posting Studio already has', title: 'AI Engineer'});
    link(adp, 'https://online.adp.com/signin/v1/?APPID=WFNPortal'); link(sent, gh('acme', 6)); store.event(sent, 'submitted', {evidence: 'user_report'});
    link(direct, gh('direct', 7)); // the job's own posting: proven
    const before = db.prepare('SELECT count(*) n FROM job_events').get();
    const {links} = (await app.inject({url: '/api/v1/employer-links', headers: {host: '127.0.0.1:4328'}})).json();
    assert.deepEqual(db.prepare('SELECT count(*) n FROM job_events').get(), before, 'reading changed nothing');
    assert.deepEqual(links.map((l: any) => l.jobId).sort(), [lowes, quora, adp, sent].sort());
    const of = (id: string) => links.find((l: any) => l.jobId === id);
    assert.match(of(lowes).why, /"Senior Software Engineer - OMS", not this role/);
    assert.equal(of(quora).use.id, own); assert.match(of(adp).why, /sign-in page/);
    assert.deepEqual([of(adp).opened, of(quora).opened, of(sent).status, of(lowes).status], [false, true, 'applied', 'open']);
    assert.equal(links.at(-1).jobId, sent, 'open jobs first');
    // None of them starts an automatic run, and the suspect one isn't opened even by hand.
    for (const id of [lowes, quora, adp]) assert.equal(autoTarget(store, id).url, null);
    assert.equal(applyUrl(store, adp), ad(3));

    const bundle: any = await build({configFile: 'apps/web/vite.config.ts', logLevel: 'silent', build: {write: false, modulePreload: false}});
    const files = new Map<string, any>(bundle.output.map((f: any) => ['/' + f.fileName, f])), page = await browser.newPage(), writes: string[] = [];
    await page.route('http://studio.test/**', async route => {
      const u = new URL(route.request().url()); if (route.request().method() !== 'GET') writes.push(u.pathname);
      if (u.pathname === '/api/v1/employer-links') return route.fulfill({json: {links}});
      if (u.pathname === '/api/v1/events') return route.fulfill({contentType: 'text/event-stream', body: 'retry: 600000\n\n'});
      if (u.pathname.startsWith('/api/')) return route.fulfill({status: 503, json: {error: 'Unavailable in fixture'}});
      const f = files.get(u.pathname === '/' ? '/index.html' : u.pathname); if (!f) return route.abort();
      return route.fulfill({contentType: f.fileName.endsWith('.js') ? 'text/javascript' : f.fileName.endsWith('.css') ? 'text/css' : 'text/html', body: f.code ?? Buffer.from(f.source)});
    });
    await page.goto('http://studio.test/#rules');
    const section = page.getByRole('region', {name: 'Saved employer links to review'});
    await section.getByText('3 open jobs').click(); // one line until opened (Settings, phase 4)
    assert.equal(await section.getByRole('link', {name: 'AI Engineer', exact: true}).last().getAttribute('href'), `#application/${own}`);
    assert.equal(await section.getByRole('button').count(), 0, 'nothing to press: it only lists');
    assert.deepEqual(writes, []);
  } finally { await browser.close(); await app.close(); db.close(); }
});

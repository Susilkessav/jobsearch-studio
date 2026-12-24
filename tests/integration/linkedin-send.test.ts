import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'vite';
import {chromium} from 'playwright';

test('LinkedIn: copy, open profile and explicitly confirm a manual send', async () => {
  const bundle: any = await build({configFile: 'apps/web/vite.config.ts', logLevel: 'silent', build: {write: false, modulePreload: false}});
  const files = new Map<string, any>(bundle.output.map((f: any) => ['/' + f.fileName, f]));
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext(); await context.grantPermissions(['clipboard-read', 'clipboard-write'], {origin: 'http://localhost:4391'});
    const page = await context.newPage(), states: any[] = [];
    let sent = false;
    const draft = () => sent ? null : {id: 'm1', channel: 'linkedin', subject: null, body: 'Hi Kim, I saw your post about Zed.', state: 'draft', send: null};
    const startup = () => ({key: 'zed', company: 'Zed', stage: sent ? 'waiting' : 'today', path: 'B', source: 'YC', size: 6, roles: [], reasons: ['startup: YC'], signal: null, website: null, prep: null,
      steps: [{key: 'reach', label: 'LinkedIn note to Kim', done: sent, at: sent ? 1 : null, required: true, href: '#people'}, {key: 'idea', label: 'Idea', done: false, required: false}],
      person: {id: 'kz', name: 'Kim', role: 'CTO', email: false, profileUrl: 'https://www.linkedin.com/in/kim'},
      people: [{id: 'kz', name: 'Kim', role: 'CTO', email: false, profileUrl: 'https://www.linkedin.com/in/kim', source: 'user', written: sent, draft: draft()}], nextDue: null, doneAt: sent ? 1 : null});
    await page.route('http://localhost:4391/**', async route => {
      const u = new URL(route.request().url());
      if (u.pathname === '/api/v1/startups') return route.fulfill({json: {day: '2026-12-10', perDay: 5, done: 0, listed: 1, streak: 0, today: [startup()], followups: [], inMotion: [], pool: [], poolCount: 0, setAside: []}});
      if (u.pathname === '/api/v1/messages/m1/state') { states.push(route.request().postDataJSON()); if (states.at(-1).state === 'sent') sent = true; return route.fulfill({json: {ok: true}}); }
      if (u.pathname.startsWith('/api/')) return route.fulfill({status: 503, json: {error: 'fixture'}});
      const f = files.get(u.pathname === '/' ? '/index.html' : u.pathname); if (!f) return route.abort();
      return route.fulfill({body: f.type === 'chunk' ? f.code : f.source, contentType: /\.m?js$/.test(u.pathname) ? 'application/javascript' : u.pathname.endsWith('.css') ? 'text/css' : 'text/html'});
    });
    await context.route('https://www.linkedin.com/**', route => route.fulfill({body: '<p>profile</p>', contentType: 'text/html'}));
    await page.goto('http://localhost:4391/#startups');
    // The guided queue opens on Start working, not by itself.
    await page.getByRole('button',{name:/^Start working/}).click();
    const copied = page.waitForResponse(r => r.url().endsWith('/messages/m1/state'));
    await page.getByRole('button',{name:'Copy draft',exact:true}).click();
    await copied;
    assert.deepEqual(states,[{state:'copied'}]);
    assert.equal(await page.evaluate(()=>navigator.clipboard.readText()),'Hi Kim, I saw your post about Zed.');
    const popup = page.waitForEvent('popup');
    await page.getByRole('link',{name:'Open LinkedIn ↗'}).click();
    assert.match((await popup).url(), /linkedin\.com\/in\/kim/);
    await page.reload();
    await page.getByRole('button',{name:/^Start working/}).click();
    await page.getByRole('button',{name:/I sent it/}).waitFor();
    page.once('dialog',dialog=>void dialog.dismiss());
    await page.getByRole('button',{name:/I sent it/}).click();
    assert.equal(states.length,1);
    page.once('dialog',dialog=>void dialog.accept());
    const recorded = page.waitForResponse(r=>r.url().endsWith('/messages/m1/state'));
    await page.getByRole('button',{name:/I sent it/}).click();
    await recorded;
    assert.deepEqual(states.at(-1),{state:'sent'});
  } finally { await browser.close(); }
});

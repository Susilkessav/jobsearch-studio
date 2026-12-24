import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'vite';
import {chromium} from 'playwright';

test('a Today email suggestion opens its exact source and the saved contact', async () => {
  const bundle: any = await build({configFile: 'apps/web/vite.config.ts', logLevel: 'silent', build: {write: false, modulePreload: false}});
  const files = new Map<string, any>(bundle.output.map((f: any) => ['/' + f.fileName, f]));
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(5000);
    const contact = {id: 'contact-1', company: 'Acme', name: 'Alex', email: 'jobs@example.test', next: 'Write a first note', messages: [], sends: [], roles: [], alsoWriting: [], relationship: 'public'};
    let added: unknown;
    await page.route('http://studio.test/**', async route => {
      const u = new URL(route.request().url());
      if (u.pathname === '/api/v1/today') return route.fulfill({json: {followups: [], unsent: [], plan: {done: {submitted: 0, sent: 0},
        sourced: [{name: 'Alex', company: 'Acme', href: '#posts/post-1', reason: 'Email listed in the post'}]}}});
      if (u.pathname === '/api/v1/posts') return route.fulfill({json: {posts: [], searches: []}});
      if (u.pathname === '/api/v1/posts/leads') return route.fulfill({json: {leads: [{
        key: 'acme', company: 'Acme', roles: ['Engineer'], posters: [{postId: 'post-1', author: 'Alex', site: 'x',
          url: 'https://x.com/acme/status/1', email: contact.email}],
      }, {key: 'other', company: 'Other company', roles: ['Designer'], posters: []}]}});
      if (u.pathname === '/api/v1/people') {
        if (route.request().method() === 'POST') {
          added = route.request().postDataJSON();
          return route.fulfill({json: {id: contact.id}});
        }
        return route.fulfill({json: {people: added ? [contact, {...contact, name: 'Other contact', id: 'other'}] : []}});
      }
      if (u.pathname.startsWith('/api/')) return route.fulfill({status: 503, json: {error: 'Unavailable in fixture'}});
      const f = files.get(u.pathname === '/' ? '/index.html' : u.pathname);
      if (!f) return route.abort();
      return route.fulfill({body: f.type === 'chunk' ? f.code : f.source,
        contentType: u.pathname.endsWith('.js') ? 'application/javascript' : u.pathname.endsWith('.css') ? 'text/css' : 'text/html'});
    });
    await page.goto('http://studio.test/#today');
    await page.getByRole('link', {name: 'Open outreach'}).click();
    assert.equal(await page.getByRole('textbox', {name: 'Email', exact: true}).inputValue(), contact.email);
    assert.equal(await page.getByText('Other company').count(), 0);
    await page.getByRole('button', {name: 'Add person', exact: true}).click();
    await page.waitForURL('**/#people/Acme/contact-1');
    await page.getByRole('heading', {name: 'Alex', exact: true}).waitFor();
    assert.equal(await page.getByText('Other contact').count(), 0);
    assert.deepEqual(added, {company: 'Acme', name: 'Alex', email: contact.email, relationship: 'public'});
  } finally { await browser.close(); }
});

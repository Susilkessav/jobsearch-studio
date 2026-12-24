import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {chromium} from 'playwright';

// A refused match must offer real next steps on every site, without filling or borrowing the ad's approval.
test('uncertain manual Fill offers import and the saved posting across sites', async () => {
  const browser = await chromium.launch();
  try {
    for (const url of [
      'https://jobs.ashbyhq.com/whatnot/32a844d2-331b-4300-a7b9-fb247d4a3e01/application?utm_source=LinkedInJobWrapping&jr_id=6b0deeb94ecd54c2a7ecc554',
      'https://jobs.lever.co/whatnot/32a844d2-331b-4300-a7b9-fb247d4a3e01/apply',
      'https://careers.whatnot.example/jobs/ml-engineer',
    ]) {
      const context = await browser.newContext(), imports: any[] = [];
      const saved = 'https://www.linkedin.com/jobs/view/ml-engineer-at-whatnot-12345';
      await context.route(url, r => r.fulfill({contentType: 'text/html', body: `
        <h1>Machine Learning Engineer, Applied AI</h1><meta property="og:site_name" content="Whatnot">
        <main>Machine Learning Engineer, Applied AI. Build machine learning systems.</main>
        <form><label>First name<input id="first_name"></label><label>Email<input type="email"></label>
        <input type="file"><button type="submit">Submit application</button></form>`}));
      const form = await context.newPage(); await form.goto(url);
      const panel = await context.newPage();
      await panel.route('http://panel.test/**', r => r.fulfill({
        contentType: r.request().url().endsWith('.js') ? 'text/javascript' : 'text/html',
        body: readFileSync(`extension/${r.request().url().split('/').pop()}`, 'utf8'),
      }));
      await panel.route('http://127.0.0.1:4328/api/v1/**', r => {
        const path = new URL(r.request().url()).pathname.replace('/api/v1', '');
        const json = (d: any) => r.fulfill({contentType: 'application/json', body: JSON.stringify(d)});
        if (path === '/extension/match') return json({match: null, code: 'identity_unknown',
          why: "Studio can't be sure this page is this job.", ready: [{id: 'ad', url: saved,
            title: 'Machine Learning Engineer, Applied AI', company: 'Whatnot', artifactSha: 'approved-ad'}]});
        if (path === '/extension/claim') return json({ok: true, until: Date.now() + 180000});
        if (path === '/imports') { imports.push(r.request().postDataJSON()); return json({taskId: 't1'}); }
        if (path === '/imports/yours/t1') return json({taskId: 't1', state: 'done', title: 'ML Engineer', company: 'Whatnot', stage: 'To decide', note: null, href: '#application/new-job'});
        if (path === '/extension/resolve') throw new Error('An uncertain form must never resolve answers');
        return json({});
      });
      await panel.exposeFunction('__load', () => form.addScriptTag({content: readFileSync('extension/filler.js', 'utf8')}).then(() => null));
      await panel.exposeFunction('__run', (src: string, args: any[]) => form.evaluate(
        ([src, args]) => (0, eval)(`(${src})`)(...args), [src, args] as const));
      await panel.addInitScript(`(() => {
        const none = {addListener() {}}, store = {token: 'test'};
        window.currentUrl = ${JSON.stringify(url)};
        crypto.randomUUID = () => 'test-import';
        window.chrome = {
          storage: {local: {get: async () => store}, session: {get: async () => ({})}},
          tabs: {query: async q => q.active ? [{id: 1, url: window.currentUrl, title: 'Machine Learning Engineer, Applied AI'}] : [],
            get: async () => ({id: 1, url: window.currentUrl}), onActivated: none, onUpdated: none},
          permissions: {contains: async () => true},
          scripting: {executeScript: async ({files, func, args = []}) => {
            if (files) { await window.__load(); return [{frameId: 0, documentId: 'd1'}]; }
            return [{result: await window.__run(func.toString(), args), frameId: 0, documentId: 'd1'}];
          }},
        };
      })();`);
      await panel.goto('http://panel.test/sidepanel.html');
      await panel.waitForFunction(() => document.querySelector('#pick'), null, {timeout: 10000}).catch(async e => { console.log(await panel.locator('#msg').textContent()); throw e; });
      await panel.evaluate("jobId = 'ad'; render();");
      await panel.click('#fill');
      await panel.locator('#manual-match').waitFor({state: 'visible'});
      await panel.click('#manual-match-no');
      await panel.locator('#posting-recovery').waitFor({state: 'visible'});
      assert.equal(await panel.locator('#open-posting').getAttribute('href'), saved);
      assert.equal(await form.locator('#first_name').inputValue(), '', 'no fill happened');
      await panel.click('#import-page');
      await panel.waitForFunction(() => document.getElementById('msg')!.textContent!.startsWith('Imported: Whatnot, ML Engineer. Now: To decide.'), null, {timeout: 10000}).catch(async e => { console.log('Import:', await panel.locator('#msg').textContent()); throw e; });
      assert.match(await panel.locator('#msg a').getAttribute('href') || '', /#application\/new-job$/, 'a link to the job it became');
      assert.equal(imports.length, 1); assert.equal(imports[0].url, url);
      assert.equal(imports[0].company, 'Whatnot');
      assert.equal(imports[0].jobId, undefined, 'the ad and its resume approval are not reused');
      assert.equal(await panel.locator('#posting-recovery').isVisible(), false);
      // A later tab change must not import the replacement page using an old handoff.
      await panel.evaluate(`postingRecovery(job(), {id: 1, url: ${JSON.stringify(url)}}, 'identity_unknown');
        window.currentUrl = 'https://other.example/jobs/another';`);
      await panel.click('#import-page');
      await panel.waitForFunction(() => /page changed/.test(document.getElementById('msg')!.textContent || ''));
      assert.equal(imports.length, 1);
      await context.close();
    }
  } finally { await browser.close(); }
});

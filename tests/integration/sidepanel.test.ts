// The side panel's Fill, end to end: the real sidepanel.html/js with Chrome's extension calls and the dashboard
// stubbed, driving a form page in a second tab through the real filler.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {chromium} from 'playwright';

const FORM = 'https://job-boards.greenhouse.io/acme/jobs/1';
// Answers reveal fields: Country → State, then State → Zip code (two rounds).
const formHtml = `<!doctype html><form id="application-form">
  <label for="first_name">First Name</label><input id="first_name"><label for="last_name">Last Name</label><input id="last_name">
  <label for="email">Email</label><input id="email"><input type="file" id="resume">
  <label for="country">Country</label><select id="country"><option value="">Select…</option><option>Canada</option><option>United States</option></select>
  <div id="more"></div></form>
  <script>
    const more = document.getElementById('more'), add = (id, label) => more.insertAdjacentHTML('beforeend', '<label for="' + id + '">' + label + '</label><input id="' + id + '">');
    document.getElementById('country').addEventListener('change', e => { if (e.target.value === 'United States' && !document.getElementById('state')) add('state', 'State'); });
    document.addEventListener('input', e => { if (e.target.id === 'state' && e.target.value && !document.getElementById('zip')) add('zip', 'Zip code'); });
  </script>`;
const answers: Record<string, string> = {'First Name': 'Ada', 'Last Name': 'Lovelace', Email: 'ada@example.com', Country: 'United States', State: 'Massachusetts', 'Zip code': '02115'};

test('Fill looks again after answering and fills fields that appeared (two rounds), keeping what it filled', async () => {
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext();
    await context.route(`${FORM}**`, r => r.fulfill({contentType: 'text/html', body: formHtml}));
    const form = await context.newPage(); await form.goto(FORM);
    const panel = await context.newPage();
    const resolved: string[][] = [], logs: any[] = [];
    await panel.route('http://panel.test/**', r => r.fulfill({contentType: r.request().url().endsWith('.js') ? 'text/javascript' : 'text/html', body: readFileSync(`extension/${r.request().url().split('/').pop()}`, 'utf8')}));
    await panel.route('http://127.0.0.1:4328/api/v1/**', async r => {
      const path = new URL(r.request().url()).pathname.replace('/api/v1', ''), body = r.request().postDataJSON?.() ?? null, json = (status: number, d: any) => r.fulfill({status, contentType: 'application/json', body: JSON.stringify(d)});
      if (path === '/extension/match') return json(200, {match: {id: 'job1', company: 'Acme', title: 'Engineer', matchedBy: 'test', artifactSha: null}, ready: []});
      if (path === '/extension/resolve') { resolved.push(body.fields.map((f: any) => f.label)); return json(200, {fields: body.fields.map((f: any) => answers[f.label] ? {id: f.id, label: f.label, type: f.type, value: answers[f.label], source: 'kb', status: 'fill'} : {id: f.id, label: f.label, type: f.type, value: null, status: 'ask'})}); }
      if (path === '/extension/fill-log') { logs.push(body); return json(200, {attempt: 'a1'}); }
      if (path.startsWith('/documents')) return json(200, {documents: []});
      return json(404, {error: 'not here'});
    });
    await panel.exposeFunction('__load', async () => { await form.addScriptTag({content: readFileSync('extension/filler.js', 'utf8')}); });
    await panel.exposeFunction('__run', (src: string, args: any[]) => form.evaluate(([src, args]) => (0, eval)(`(${src})`)(...args), [src, args] as const));
    // A string, not a function: tsx would add helpers the page doesn't have.
    await panel.addInitScript(`(() => {
      const url = ${JSON.stringify(FORM)}, store = {token: 't'}, session = {}, none = {addListener() {}, removeListener() {}};
      window.chrome = {
        storage: {local: {get: async () => store, set: async o => Object.assign(store, o)}, session: {get: async k => ({[k]: session[k]}), set: async o => Object.assign(session, o)}},
        tabs: {query: async () => [{id: 1, url, title: 'Acme'}], get: async id => ({id, url, title: 'Acme'}), onActivated: none, onUpdated: none},
        permissions: {contains: async () => true, request: async () => true},
        scripting: {executeScript: async ({files, func, args = []}) => { if (files) { await window.__load(); return [{frameId: 0, documentId: 'd1'}]; } return [{result: await window.__run(func.toString(), args), frameId: 0, documentId: 'd1'}]; }},
      };
    })();`);
    await panel.goto('http://panel.test/sidepanel.html');
    await panel.waitForFunction(() => !(document.getElementById('fill') as HTMLButtonElement).disabled);
    await panel.click('#fill');
    await panel.waitForFunction(() => /Zip code/.test(document.getElementById('report')!.innerText) && !(document.getElementById('fill') as HTMLButtonElement).disabled, null, {timeout: 30000});

    assert.deepEqual(await form.evaluate(() => ['first_name', 'country', 'state', 'zip'].map(id => (document.getElementById(id) as HTMLInputElement).value)), ['Ada', 'United States', 'Massachusetts', '02115']);
    assert.deepEqual(resolved.slice(1), [['State'], ['Zip code']], 'each round asks only about the fields that appeared');
    const report = await panel.locator('#report').innerText();
    assert.match(report, /^6 FILLED · 0 KEPT · 1 OPEN/i, 'the report counts the whole Fill, not just the last round');
    for (const l of ['Country', 'State', 'Zip code']) assert.match(report, new RegExp(`filled ${l}`, 'i'));
    assert.match(report, /resume/i, 'the resume line from the first pass stays in the report');
    assert.deepEqual(logs.at(-1).summary.sources, {kb: 6}, 'the fill log says where each filled value came from');
  } finally { await browser.close(); }
});

test('Fill on Greenhouse\'s security-code step: waits for the emailed code, types all 8 boxes, leaves Submit to you', async () => {
  const page = `<!doctype html><form id="application-form"><label for="first_name">First Name</label><input id="first_name" value="Ada">
    <fieldset id="email-verification"><legend>Enter the code sent to your email</legend>${Array.from({length: 8}, (_, i) => `<input id="security-input-${i}" type="text" maxlength="1">`).join('')}</fieldset>
    <button id="submit" type="button">Submit application</button></form><script>window.pressed = 0; document.getElementById('submit').onclick = () => window.pressed++;</script>`;
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext();
    await context.route(`${FORM}**`, r => r.fulfill({contentType: 'text/html', body: page}));
    const form = await context.newPage(); await form.goto(FORM);
    const panel = await context.newPage(), asked: any[] = [];
    await panel.route('http://panel.test/**', r => r.fulfill({contentType: r.request().url().endsWith('.js') ? 'text/javascript' : 'text/html', body: readFileSync(`extension/${r.request().url().split('/').pop()}`, 'utf8')}));
    await panel.route('http://127.0.0.1:4328/api/v1/**', async r => {
      const path = new URL(r.request().url()).pathname.replace('/api/v1', ''), body = r.request().postDataJSON?.() ?? null, json = (d: any) => r.fulfill({status: 200, contentType: 'application/json', body: JSON.stringify(d)});
      if (path === '/extension/match') return json({match: {id: 'job1', company: 'Acme', title: 'Engineer', matchedBy: 'test', artifactSha: null}, ready: []});
      if (path === '/extension/account') return json({configured: true, email: 'a@example.com', gmail: true, account: null});
      if (path === '/extension/account/code') { asked.push(body); return json({code: 'Xy7kPq2m', subject: 'Security code for your application to Acme'}); }
      if (path === '/extension/resolve') throw new Error('must not re-fill the form at the code step');
      return r.fulfill({status: 404, contentType: 'application/json', body: '{"error":"not here"}'});
    });
    await panel.exposeFunction('__load', async () => { await form.addScriptTag({content: readFileSync('extension/filler.js', 'utf8')}); });
    await panel.exposeFunction('__run', (src: string, args: any[]) => form.evaluate(([src, args]) => (0, eval)(`(${src})`)(...args), [src, args] as const));
    await panel.addInitScript(`(() => {
      const url = ${JSON.stringify(FORM)}, store = {token: 't'}, session = {}, none = {addListener() {}, removeListener() {}};
      window.chrome = {
        storage: {local: {get: async () => store, set: async o => Object.assign(store, o)}, session: {get: async k => ({[k]: session[k]}), set: async o => Object.assign(session, o)}},
        tabs: {query: async () => [{id: 1, url, title: 'Acme'}], get: async id => ({id, url, title: 'Acme'}), onActivated: none, onUpdated: none},
        permissions: {contains: async () => true, request: async () => true},
        scripting: {executeScript: async ({files, func, args = []}) => { if (files) { await window.__load(); return [{frameId: 0, documentId: 'd1'}]; } return [{result: await window.__run(func.toString(), args), frameId: 0, documentId: 'd1'}]; }},
      };
    })();`);
    await panel.goto('http://panel.test/sidepanel.html');
    await panel.waitForFunction(() => !(document.getElementById('fill') as HTMLButtonElement).disabled);
    await panel.click('#fill');
    await panel.waitForFunction(() => /Typed the 8-character code/.test(document.getElementById('msg')!.textContent || ''), null, {timeout: 20000}).catch(async e => { console.log('MSG:', await panel.locator('#msg').innerText()); throw e; });
    assert.equal(await form.evaluate(() => [...document.querySelectorAll('[id^=security-input]')].map(i => (i as HTMLInputElement).value).join('')), 'Xy7kPq2m');
    assert.equal(await form.evaluate(() => (window as any).pressed), 0, 'Submit is never pressed');
    assert.match(await panel.locator('#msg').innerText(), /press Submit on the page yourself/);
    assert.deepEqual([asked[0].host, asked[0].frameHost, asked[0].length], ['job-boards.greenhouse.io', 'job-boards.greenhouse.io', 8]);
    assert.ok(Date.now() - asked[0].since >= 10 * 60000 - 5000, 'a code that already arrived in the last 10 minutes counts');
  } finally { await browser.close(); }
});

test('automatic receipt: Smartsheet\'s real thank-you page is recorded; a job page ending "Thank you for applying!" is not', async () => {
  const browser = await chromium.launch();
  try {
    for (const [html, want] of [
      ['<h1>Thank you for your interest in Smartsheet! Your application has been received.</h1>', true],
      ['<h1>Software Engineer</h1><p>Thank you for applying!</p><a href="/apply">Apply</a>', false],
    ] as const) {
      const context = await browser.newContext();
      await context.route(`${FORM}**`, r => r.fulfill({contentType: 'text/html', body: html}));
      const form = await context.newPage(); await form.goto(FORM);
      const panel = await context.newPage(), posted: any[] = [];
      await panel.route('http://panel.test/**', r => r.fulfill({contentType: r.request().url().endsWith('.js') ? 'text/javascript' : 'text/html', body: readFileSync(`extension/${r.request().url().split('/').pop()}`, 'utf8')}));
      await panel.route('http://127.0.0.1:4328/api/v1/**', async r => {
        const path = new URL(r.request().url()).pathname.replace('/api/v1', ''), json = (d: any) => r.fulfill({status: 200, contentType: 'application/json', body: JSON.stringify(d)});
        if (path === '/extension/match') return json({match: {id: 'job1', company: 'Smartsheet', title: 'Engineer', matchedBy: 'test', artifactSha: null, submitted: false}, ready: []});
        if (path === '/jobs/job1/submitted') { posted.push(r.request().postDataJSON()); return json({ok: true}); }
        return r.fulfill({status: 404, contentType: 'application/json', body: '{"error":"not here"}'});
      });
      await panel.exposeFunction('__load', async () => { await form.addScriptTag({content: readFileSync('extension/filler.js', 'utf8')}); });
      await panel.exposeFunction('__run', (src: string, args: any[]) => form.evaluate(([src, args]) => (0, eval)(`(${src})`)(...args), [src, args] as const));
      await panel.addInitScript(`(() => {
        const url = ${JSON.stringify(FORM)}, store = {token: 't'}, session = {'attempt-1-job1': 'att-1'}, none = {addListener() {}, removeListener() {}};
        window.chrome = {
          storage: {local: {get: async () => store, set: async o => Object.assign(store, o)}, session: {get: async k => ({[k]: session[k]}), set: async o => Object.assign(session, o)}},
          tabs: {query: async () => [{id: 1, url, title: 'Smartsheet'}], onActivated: none, onUpdated: none},
          permissions: {contains: async () => true, request: async () => true},
          scripting: {executeScript: async ({files, func, args = []}) => { if (files) { await window.__load(); return [{frameId: 0, documentId: 'd1'}]; } return [{result: await window.__run(func.toString(), args), frameId: 0, documentId: 'd1'}]; }},
        };
      })();`);
      await panel.goto('http://panel.test/sidepanel.html');
      await panel.waitForTimeout(1500);
      assert.equal(posted.length, want ? 1 : 0, html);
      if (want) assert.deepEqual([posted[0].evidence, posted[0].attempt], ['confirmation_page', 'att-1']);
      await context.close();
    }
  } finally { await browser.close(); }
});

test('Save this page\'s layout: sends the page without typed values and says where it was saved', async () => {
  const WD = 'https://acme.wd1.myworkdayjobs.com/en-US/External/job/X/Y_1/apply/applyManually';
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext();
    await context.route(`${WD}**`, r => r.fulfill({contentType: 'text/html', body: '<!doctype html><main><h2>My Experience</h2><label for="t">Job Title</label><input id="t"></main>'}));
    const form = await context.newPage(); await form.goto(WD); await form.fill('#t', 'Typed Secret Title');
    const panel = await context.newPage(), posted: any[] = [];
    await panel.route('http://panel.test/**', r => r.fulfill({contentType: r.request().url().endsWith('.js') ? 'text/javascript' : 'text/html', body: readFileSync(`extension/${r.request().url().split('/').pop()}`, 'utf8')}));
    await panel.route('http://127.0.0.1:4328/api/v1/**', async r => {
      const path = new URL(r.request().url()).pathname;
      if (path.endsWith('/extension/snapshot')) { posted.push(r.request().postDataJSON()); return r.fulfill({contentType: 'application/json', body: '{"ok":true,"file":"data/snapshots/acme.html"}'}); }
      return r.fulfill({contentType: 'application/json', body: JSON.stringify(path.endsWith('/extension/match') ? {match: null, ready: []} : {})});
    });
    await panel.exposeFunction('__run', (src: string, args: any[]) => form.evaluate(([src, args]) => (0, eval)(`(${src})`)(...args), [src, args] as const));
    await panel.addInitScript(`(() => { const store = {token: 't'}, none = {addListener() {}, removeListener() {}};
      window.chrome = {storage: {local: {get: async () => store, set: async o => Object.assign(store, o)}, session: {get: async () => ({}), set: async () => {}}},
        tabs: {query: async () => [{id: 1, url: ${JSON.stringify(WD)}, title: 'x'}], onActivated: none, onUpdated: none}, permissions: {contains: async () => true, request: async () => true},
        scripting: {executeScript: async ({files, func, args = []}) => files ? [{frameId: 0}] : [{result: await window.__run(func.toString(), args), frameId: 0}]}}; })();`);
    await panel.goto('http://panel.test/sidepanel.html'); await panel.waitForTimeout(500);
    await panel.click('summary:has-text("For testing")'); // testing tools are folded (Calm Studio phase 8)
    await panel.click('#snapshot');
    await panel.waitForFunction(() => /Saved data\/snapshots\/acme\.html/.test(document.getElementById('msg')!.textContent || ''), null, {timeout: 10000});
    assert.equal(posted.length, 1); assert.ok(posted[0].html.includes('Job Title'));
    assert.ok(!posted[0].html.includes('Typed Secret Title'), 'typed values are never saved');
  } finally { await browser.close(); }
});

// Since (docs/archive/STEADY-APPLYING.md phase 3) your Fill goes on with Save and Continue once a step has nothing open,
// page by page to Review; the recipe itself still stops before it, and Fill presses it once.
// also on a page Studio can't tie to the job (a LinkedIn job's Workday page): the recipe skipped itself there.
for (const verified of [true, false]) test(`Fill on Workday My Experience with recipes on (${verified ? 'verified page' : "page Studio can't tie to the job"}): one press adds your entries, reports them, then Save and Continue once`, async () => {
  const {expandRecipe, matcherOf} = await import('../../apps/server/src/recipes.ts');
  const wd = JSON.parse(readFileSync('extension/recipes/workday-my-experience.json', 'utf8'));
  const me = {work: [{company: 'Copperfern', title: 'Data Platform Intern', location: 'Toledo, OH', start: '2024-07', end: '2025-04', current: false, summary: '• Built pipelines'}],
    education: [{institution: 'Example Institute of Technology', degreeLevel: "Bachelor's", area: 'Mathematics and Physics', gpa: '3.1', start: '2018-08', end: '2022-05'}]};
  const URL = 'https://cisco.wd5.myworkdayjobs.com/en-US/Cisco_Careers/job/X/Y_1/apply/applyManually';
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext();
    await context.route(`${URL}**`, r => r.fulfill({contentType: 'text/html', body: readFileSync('tests/fixtures/workday-experience-stand-in.html', 'utf8')}));
    const form = await context.newPage(); await form.goto(URL);
    const panel = await context.newPage(), logs: any[] = [], asked: string[] = [];
    await panel.route('http://panel.test/**', r => r.fulfill({contentType: r.request().url().endsWith('.js') ? 'text/javascript' : 'text/html', body: readFileSync(`extension/${r.request().url().split('/').pop()}`, 'utf8')}));
    await panel.route('http://127.0.0.1:4328/api/v1/**', async r => {
      const path = new globalThis.URL(r.request().url()).pathname.replace('/api/v1', ''), body = r.request().postDataJSON?.() ?? null, json = (d: any, status = 200) => r.fulfill({status, contentType: 'application/json', body: JSON.stringify(d)});
      if (path === '/extension/match') return json(verified ? {match: {id: 'job1', company: 'Cisco', title: 'Software Engineer', matchedBy: 'test', artifactSha: null}, ready: []}
        : {match: null, code: 'identity_unknown', why: "Studio can't be sure this page is the job.", ready: [{id: 'job1', company: 'Cisco', title: 'Software Engineer', artifactSha: null}]});
      if (path === '/extension/resolve') { asked.push(...body.fields.map((f: any) => f.id)); return json({fields: body.fields.map((f: any) => ({id: f.id, label: f.label, type: f.type, value: null, status: 'ask', source: null}))}); }
      if (path === '/recipes') return json({enabled: true, recipes: [matcherOf(wd)]});
      if (path.startsWith('/recipes/')) return json(expandRecipe(wd, me));
      if (path === '/extension/fill-log') { logs.push(body); return json({attempt: 'a1'}); }
      if (path === '/extension/account') return json({configured: true, gmail: false, account: null});
      return json({error: 'not here'}, 404);
    });
    await panel.exposeFunction('__load', async (files: string[]) => { for (const f of files) await form.addScriptTag({content: readFileSync(`extension/${f}`, 'utf8')}); });
    await panel.exposeFunction('__run', (src: string, args: any[]) => form.evaluate(([src, args]) => (0, eval)(`(${src})`)(...args), [src, args] as const));
    await panel.addInitScript(`(() => { const url = ${JSON.stringify(URL)}, store = {token: 't'}, none = {addListener() {}, removeListener() {}};
      window.chrome = {storage: {local: {get: async () => store, set: async o => Object.assign(store, o)}, session: {get: async () => ({}), set: async () => {}}},
        tabs: {query: async () => [{id: 1, url, title: 'Cisco'}], get: async id => ({id, url, title: 'Cisco'}), onActivated: none, onUpdated: none}, permissions: {contains: async () => true, request: async () => true},
        scripting: {executeScript: async ({files, func, args = []}) => { if (files) { await window.__load(files); return [{frameId: 0, documentId: 'd1'}]; } return [{result: await window.__run(func.toString(), args), frameId: 0, documentId: 'd1'}]; }}}; })();`);
    await panel.goto('http://panel.test/sidepanel.html');
    if (!verified) { await panel.waitForFunction(() => document.querySelector('#pick'), null, {timeout: 10000}); await panel.evaluate("jobId = 'job1'; render();"); }
    await panel.waitForFunction(() => !(document.getElementById('fill') as HTMLButtonElement).disabled);
    await panel.click('#fill');
    await panel.waitForFunction(() => /filled/.test(document.getElementById('recipe')!.innerText), null, {timeout: 40000})
      .catch(async e => { console.log('MSG:', await panel.locator('#msg').innerText(), '| RECIPE:', await panel.locator('#recipe').innerText()); throw e; });
    const box = await panel.locator('#recipe').innerText();
    assert.match(box, /Copperfern — Data Platform Intern/); assert.match(box, /stopped before Save and Continue/); assert.doesNotMatch(box, /stopped ·|· stopped/);
    assert.equal(await form.evaluate(() => (document.querySelector('[id$="--jobTitle"]') as HTMLInputElement).value), 'Data Platform Intern');
    assert.equal(await form.evaluate(() => (document.querySelector('[id$="--fieldOfStudy"]') as HTMLInputElement).value), 'Mathematics and Physics');
    // Unverified, the rest of Fill waits for your confirm of the job and address: the entries are what's tested.
    if (!verified) { assert.ok(logs.some(l => l.summary.recipe === 'workday/my-experience'), 'the recipe run is logged'); return; }
    // This stand-in stays on the same page: wait for the next-step action, not for the whole multi-page Fill to finish.
    await panel.waitForFunction(() => document.getElementById('fill-progress-stage')!.textContent === 'Opening the next application step', null, {timeout: 40000});
    await form.waitForFunction(() => ((window as any).pressed || []).some((x: string) => /save and continue/i.test(x)), null, {timeout: 10000});
    assert.equal(await panel.locator('#fill').isDisabled(), true, 'Fill stays busy while waiting for the next page');
    assert.equal((await form.evaluate(() => (window as any).pressed)).filter((x: string) => /save and continue/i.test(x)).length, 1, 'nothing open on the step: Save and Continue once');
    assert.ok(logs.some(l => l.summary.recipe === 'workday/my-experience'), 'the recipe run is logged');
    assert.ok(!asked.some(id => /^(workExperience|education)-\d+--/.test(id)), `the regular fill didn't ask about the recipe's fields: ${asked.join(', ')}`);
  } finally { await browser.close(); }
});

test('The panel reloads the extension when the one on disk is newer than the one Chrome loaded', async () => {
  const browser = await chromium.launch();
  try {
    const panel = await (await browser.newContext()).newPage();
    await panel.route('http://panel.test/**', r => r.fulfill({contentType: r.request().url().endsWith('.js') ? 'text/javascript' : 'text/html', body: readFileSync(`extension/${r.request().url().split('/').pop()}`, 'utf8')}));
    await panel.route('http://127.0.0.1:4328/api/v1/**', r => r.fulfill({contentType: 'application/json', body: JSON.stringify(new URL(r.request().url()).pathname.endsWith('/extension/match') ? {match: null, ready: [], extensionVersion: '9.9.9'} : {})}));
    await panel.addInitScript(`(() => { const none = {addListener() {}, removeListener() {}}, store = {token: 't'};
      window.chrome = {storage: {local: {get: async () => store, set: async () => {}}, session: {get: async () => ({}), set: async () => {}}},
        tabs: {query: async () => [{id: 1, url: 'https://example.com/', title: 'x'}], onActivated: none, onUpdated: none}, permissions: {contains: async () => true, request: async () => true},
        runtime: {getManifest: () => ({version: '0.9.12'}), onMessage: none, reload: () => { window.__reloaded = true; }}, scripting: {executeScript: async () => []}}; })();`);
    await panel.goto('http://panel.test/sidepanel.html');
    await panel.waitForFunction(() => /9\.9\.9/.test(document.getElementById('job')!.innerText), null, {timeout: 10000});
    assert.match(await panel.locator('#job').innerText(), /Updating the extension from 0\.9\.12 to 9\.9\.9/);
    await panel.waitForFunction(() => (window as any).__reloaded === true); // Playwright's usual 30 s: 5 s was tight under load
  } finally { await browser.close(); }
});

test('The panel shows what is supported on the page you are on: Greenhouse tested, Workday partial by step, other sites unsupported', async () => {
  const browser = await chromium.launch();
  try {
    for (const [url, want] of [['https://job-boards.greenhouse.io/acme/jobs/1', /Support on Greenhouse: tested/], ['https://wgu.wd5.myworkdayjobs.com/en-US/External/job/X', /Support on Workday: partial \/ unsupported/], ['https://careers.example.com/apply', /Support here: unsupported\. Fill only tries the fields it recognises/]] as const) {
      const panel = await (await browser.newContext()).newPage();
      await panel.route('http://panel.test/**', r => r.fulfill({contentType: r.request().url().endsWith('.js') ? 'text/javascript' : 'text/html', body: readFileSync(`extension/${r.request().url().split('/').pop()}`, 'utf8')}));
      await panel.route('http://127.0.0.1:4328/api/v1/**', r => r.fulfill({contentType: 'application/json', body: JSON.stringify(new URL(r.request().url()).pathname.endsWith('/extension/match') ? {match: null, ready: []} : {})}));
      await panel.addInitScript(`(() => { const none = {addListener() {}, removeListener() {}}, store = {token: 't'};
        window.chrome = {storage: {local: {get: async () => store, set: async () => {}}, session: {get: async () => ({}), set: async () => {}}},
          tabs: {query: async () => [{id: 1, url: ${JSON.stringify(url)}, title: 'x'}], onActivated: none, onUpdated: none}, permissions: {contains: async () => true, request: async () => true},
          scripting: {executeScript: async () => []}}; })();`);
      await panel.goto('http://panel.test/sidepanel.html');
      await panel.waitForFunction(() => /Support/.test(document.getElementById('job')!.innerText), null, {timeout: 10000});
      assert.match(await panel.locator('#job').innerText(), want);
      await panel.context().close();
    }
  } finally { await browser.close(); }
});

test('Learn from edits: after Fill, an edit relayed from the filled page is sent; one from another document is ignored', async () => {
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext();
    await context.route(`${FORM}**`, r => r.fulfill({contentType: 'text/html', body: formHtml}));
    const form = await context.newPage(); await form.goto(FORM);
    const panel = await context.newPage(), learned: any[] = [];
    await panel.route('http://panel.test/**', r => r.fulfill({contentType: r.request().url().endsWith('.js') ? 'text/javascript' : 'text/html', body: readFileSync(`extension/${r.request().url().split('/').pop()}`, 'utf8')}));
    await panel.route('http://127.0.0.1:4328/api/v1/**', async r => {
      const path = new URL(r.request().url()).pathname.replace('/api/v1', ''), body = r.request().postDataJSON?.() ?? null, json = (d: any) => r.fulfill({contentType: 'application/json', body: JSON.stringify(d)});
      // Learning's end date comes with the match; the panel no longer asks for the edit log on every page.
      if (path === '/extension/match') return json({match: {id: 'job1', company: 'Acme', title: 'Engineer', matchedBy: 'test', artifactSha: null}, ready: [], learnUntil: Date.now() + 86400000});
      if (path === '/learn-edits' && r.request().method() === 'GET') throw new Error('the edit log is not fetched on page open');
      if (path === '/learn-edits') { learned.push(body); return json({saved: body.edits.map((e: any) => e.label), skipped: []}); }
      if (path === '/extension/resolve') return json({fields: body.fields.map((f: any) => answers[f.label] ? {id: f.id, label: f.label, type: f.type, value: answers[f.label], source: 'kb', status: 'fill'} : {id: f.id, label: f.label, type: f.type, value: null, status: 'ask'})});
      if (path === '/extension/fill-log') return json({attempt: 'a1'});
      if (path.startsWith('/documents')) return json({documents: []});
      return r.fulfill({status: 404, contentType: 'application/json', body: '{"error":"not here"}'});
    });
    await panel.exposeFunction('__load', async () => { await form.addScriptTag({content: readFileSync('extension/filler.js', 'utf8')}); });
    await panel.exposeFunction('__run', (src: string, args: any[]) => form.evaluate(([src, args]) => (0, eval)(`(${src})`)(...args), [src, args] as const));
    await panel.addInitScript(`(() => {
      const url = ${JSON.stringify(FORM)}, store = {token: 't'}, session = {}, none = {addListener() {}, removeListener() {}};
      window.chrome = {
        storage: {local: {get: async () => store, set: async o => Object.assign(store, o)}, session: {get: async k => ({[k]: session[k]}), set: async o => Object.assign(session, o)}},
        tabs: {query: async () => [{id: 1, url, title: 'Acme'}], get: async id => ({id, url, title: 'Acme'}), onActivated: none, onUpdated: none},
        permissions: {contains: async () => true, request: async () => true},
        runtime: {getManifest: () => ({version: 'x'}), onMessage: {addListener: f => { window.__onMessage = f; }}},
        scripting: {executeScript: async ({files, func, args = [], world}) => { if (files) { await window.__load(); return [{frameId: 0, documentId: 'd1'}]; } if (world === 'ISOLATED') return [{result: null}]; return [{result: await window.__run(func.toString(), args), frameId: 0, documentId: 'd1'}]; }},
      };
    })();`);
    await panel.goto('http://panel.test/sidepanel.html');
    await panel.waitForFunction(() => !(document.getElementById('fill') as HTMLButtonElement).disabled);
    await panel.click('#fill');
    await panel.waitForFunction(() => /Zip code/.test(document.getElementById('report')!.innerText) && !(document.getElementById('fill') as HTMLButtonElement).disabled, null, {timeout: 30000});
    const send = (documentId: string) => panel.evaluate(d => (window as any).__onMessage({type: 'studio-edits', snap: {url: 'x', fields: [{id: 'last_name', label: 'Last Name', type: 'text', value: 'Byron'}, {id: 'first_name', label: 'First Name', type: 'text', value: 'Ada'}, {id: 'zip', label: 'Zip code', type: 'text', value: '021-15'}]}}, {tab: {id: 1}, documentId: d}), documentId);
    await send('another-document'); await panel.waitForTimeout(300);
    assert.equal(learned.length, 0, 'a relay from another document is ignored');
    await send('d1'); await panel.waitForFunction(() => /Learned 1 edit/.test(document.getElementById('msg')!.innerText)); // 30 s, not 5: tight under load
    assert.deepEqual(learned[0].edits, [{kind: 'answer', label: 'Last Name', value: 'Byron', id: 'last_name', type: 'text'}], 'only what you changed: not the unchanged first name, not the zip the site reformatted');
  } finally { await browser.close(); }
});

// What the run's check must and must not count as a question for you. 12 of 26 runs on sites that may submit had
// nothing required open: they stopped on optional blanks, a Location Studio itself picked, or a consent box it ticked.
const PLACE = (option: string) => `<label for="loc">Location</label><input id="loc" role="combobox" aria-controls="places"><div id="places" role="listbox"></div>
  <script>document.getElementById('loc').addEventListener('input', e => { if (e.target.value === 'Boston, MA') document.getElementById('places').innerHTML = '<div role="option">${option}</div>'; });
  document.getElementById('places').addEventListener('click', e => { document.getElementById('loc').value = e.target.innerText; document.getElementById('places').innerHTML = ''; });</script>`;
const EXTRA: Record<string, string> = {
  optional: `<label for="why">What excites you about Acme?</label><textarea id="why"></textarea><label for="gen">Gender</label><input id="gen">
    <label for="draft">Anything else?</label><textarea id="draft"></textarea>${PLACE('Boston, Massachusetts, United States')}
    <input type="checkbox" id="ok" required><label for="ok">I consent to the processing of my personal data</label><div id="more"></div>
    <script>document.getElementById('first_name').addEventListener('input', () => { if (!document.getElementById('zip')) document.getElementById('more').innerHTML = '<label for="zip">Zip code</label><input id="zip">'; });</script>`,
  held: `<label for="pay">Desired salary</label><input id="pay"><label for="team">Team</label><select id="team"><option value="">Select…</option><option>Sales</option></select>
    ${PLACE('Boston, Lincolnshire, United Kingdom')}<input type="checkbox" id="ok" required checked><label for="ok">I consent to the processing of my personal data</label>`,
};
const ROWS: Record<string, object> = {Gender: {value: 'X', source: 'kb', status: 'confirm', sensitive: true, eeo: true}, 'Anything else?': {value: 'A draft', source: 'model', status: 'confirm'},
  'Desired salary': {value: '1', source: 'kb', status: 'confirm', sensitive: true}, Location: {value: 'Boston, MA', source: 'kb', status: 'fill'}, Team: {value: 'Data', source: 'answer', status: 'fill'}};

test('Auto-apply run: trial fills and stops before Submit; with a grant and a passing check it submits and records the confirmation', async () => {
  const pdf = Buffer.from('%PDF-1.4\nfixture'), artifactSha = createHash('sha256').update(pdf).digest('hex');
  const form = `<!doctype html><form id="application-form"><label for="first_name">First Name</label><input id="first_name"><label for="last_name">Last Name</label><input id="last_name">
    <label for="email">Email</label><input id="email"><fieldset><label for="resume">Resume</label><input id="resume" type="file" required><span id="uploaded"></span></fieldset>EXTRA<button type="submit">Submit application</button></form>
    <script>document.getElementById('resume').addEventListener('change', e => document.getElementById('uploaded').textContent = e.target.files[0].name);
    document.querySelector('form').addEventListener('submit', e => { e.preventDefault(); window.__submitted = (window.__submitted || 0) + 1; document.body.innerHTML = '<h1>Thank you for applying!</h1><p>Your application has been submitted.</p>'; });</script>`;
  for (const variant of ['trial', 'confirmed', 'changed-form', 'lost-receipt', 'optional', 'held']) {
    const grant = ['trial', 'held'].includes(variant) ? '' : 'G1';
    const browser = await chromium.launch();
    try {
      const context = await browser.newContext();
      await context.route(`${FORM}**`, r => r.fulfill({contentType: 'text/html', body: form.replace('EXTRA', EXTRA[variant] || '')}));
      const page = await context.newPage(); await page.goto(FORM);
      const panel = await context.newPage(), reports: any[] = [], submitted: any[] = [], readyAsked: any[] = [], fills: any[] = [];
      await panel.route('http://localhost:4319/**', r => r.fulfill({contentType: r.request().url().split('?')[0].endsWith('.js') ? 'text/javascript' : 'text/html', body: readFileSync(`extension/${r.request().url().split('?')[0].split('/').pop()}`, 'utf8')}));
      await panel.route('http://127.0.0.1:4328/api/v1/**', async r => {
        const path = new URL(r.request().url()).pathname.replace('/api/v1', ''), body = r.request().postDataJSON?.() ?? null, json = (d: any, status = 200) => r.fulfill({status, contentType: 'application/json', body: JSON.stringify(d)});
        if (path === '/extension/match') return json({match: {id: 'job1', company: 'Acme', title: 'Engineer', matchedBy: 'test', proof: 'id', artifactSha, jobVersionId: 'v1', submitted: variant === 'lost-receipt' && submitted.length > 1}, ready: []});
        if (path === '/extension/resolve') return json({fields: body.fields.map((f: any) => answers[f.label] ? {id: f.id, label: f.label, type: f.type, value: answers[f.label], source: 'kb', status: 'fill'} : {id: f.id, label: f.label, type: f.type, value: null, status: 'ask', ...ROWS[f.label]})});
        if (path === `/jobs/job1/linked/${artifactSha}/resume.pdf`) return r.fulfill({contentType: 'application/pdf', body: pdf});
        if (path === '/extension/fill-log') {
          fills.push(body);
          return json({attempt: 'a1'});
        }
        if (path === '/auto/job1/ready') {
          readyAsked.push(body);
          if (variant === 'changed-form') await page.locator('#first_name').fill('Changed');
          return json(grant ? {ok: true, why: [], dispatchId: 'd1', expiresAt: Date.now() + 15000} :
            {ok: false, why: ['auto-apply is in trial mode', "this run wasn't cleared to press Submit"], reviewAvailable: true, approved: false, queued: false});
        }
        if (path === '/auto/job1/press') { assert.deepEqual(body, {dispatchId: 'd1', runId: 'r1'}); return json({ok: true}); }
        if (path === '/auto/job1/report') { reports.push(body); return json({ok: true}); }
        if (path === '/jobs/job1/submitted') {
          submitted.push(body);
          if (variant === 'lost-receipt' && submitted.length === 1) return json({error: 'connection interrupted'}, 503);
          return json({ok: true});
        }
        if (path.startsWith('/documents')) return json({documents: []});
        return json({error: 'not here'}, 404);
      });
      await panel.exposeFunction('__load', async () => { await page.addScriptTag({content: readFileSync('extension/filler.js', 'utf8')}); });
      await panel.exposeFunction('__run', (src: string, args: any[]) => page.evaluate(([src, args]) => (0, eval)(`(${src})`)(...args), [src, args] as const));
      await panel.exposeFunction('__url', () => page.url());
      await panel.addInitScript(`(() => {
        const store = {token: 't'}, session = {}, none = {addListener() {}, removeListener() {}};
        window.close = () => { window.__closed = true; };
        window.chrome = {
          storage: {local: {get: async () => store, set: async o => Object.assign(store, o)}, session: {get: async k => ({[k]: session[k]}), set: async o => Object.assign(session, o)}},
          tabs: {query: async () => [], get: async id => ({id, url: await window.__url(), status: 'complete', title: 'Acme'}), onActivated: none, onUpdated: none},
          permissions: {contains: async () => true, request: async () => true},
          runtime: {getManifest: () => ({version: 'x'}), onMessage: none},
          scripting: {executeScript: async ({files, func, args = []}) => { if (files) { await window.__load(); return [{frameId: 0, documentId: 'd1'}]; } return [{result: await window.__run(func.toString(), args), frameId: 0, documentId: 'd1'}]; }},
        };
      })();`);
      await panel.goto(`http://localhost:4319/sidepanel.html?auto=job1&tab=1&run=r1&contract=2${grant ? `&grant=${grant}` : ''}`);
      await panel.waitForFunction(() => (window as any).__closed, null, {timeout: 18000});
      assert.equal(reports.length, 1, JSON.stringify(reports));
      assert.equal(readyAsked[0].requiredOpen, 0);
      assert.equal(fills[0].uploadedSha, artifactSha); assert.equal(fills[0].jobVersionId, 'v1');
      assert.equal(readyAsked[0].uploadsVerified, true);
      assert.match(readyAsked[0].formKey, /^[0-9a-f]{64}$/);
      assert.match(fills[0].summary.resumeFile, /_Resume\.pdf$/);
      const asked = readyAsked[0].fields.map((f: any) => [f.label, f.value]);
      // Optional blanks (one drafted, one demographic), Studio's own Location pick and its consent tick, after a second
      // pass for a field that appeared: none is a question for you. Nothing unapproved went on the page.
      if (variant === 'optional') assert.deepEqual([readyAsked[0].needsYou, fills.length, asked.slice(3)], [0, 2, [['What excites you about Acme?', ''], ['Gender', ''], ['Anything else?', ''],
        ['Location', 'Boston, Massachusetts, United States'], ['I consent to the processing of my personal data', 'Ticked'], ['Zip code', '02115']]]);
      // Still yours: an optional salary waiting for your OK, an answer the list doesn't offer, the wrong Boston, and a box
      // the page ticked, not Studio.
      if (variant === 'held') assert.equal(readyAsked[0].needsYou, 4, JSON.stringify(asked));
      if (!grant) {
        assert.equal(reports[0].outcome, 'would_submit', JSON.stringify(reports[0]));
        assert.equal(await page.evaluate(() => (window as any).__submitted || 0), 0, 'trial never presses Submit');
        assert.equal(await page.inputValue('#first_name'), 'Ada', 'but it filled the form');
      } else if (variant === 'changed-form') {
        assert.equal(reports[0].outcome, 'aborted');
        assert.equal(await page.evaluate(() => (window as any).__submitted || 0), 0);
      } else {
        if (variant === 'lost-receipt') {
          assert.equal(reports[0].outcome, 'outcome_unknown');
          await panel.locator('#refresh').click();
          await panel.waitForFunction(() => /Recorded as submitted/.test(document.getElementById('msg')!.textContent || ''));
          assert.equal(submitted.length, 2, 'only the receipt was retried');
        } else assert.equal(reports[0].outcome, 'submitted', JSON.stringify(reports[0]));
        assert.equal(await page.evaluate(() => (window as any).__submitted), 1, 'Submit pressed exactly once');
        assert.equal(submitted[0].evidence, 'confirmation_page'); assert.equal(submitted[0].attempt, 'a1');
      }
    } finally { await browser.close(); }
  }
});

test('Auto-apply on Workday: fills each step, presses Save and Continue, stops at Review; a step with errors is left for you', async () => {
  const WD = 'https://acme.wd1.myworkdayjobs.com/en-US/External/job/X/Data_R1/apply/applyManually';
  const page = (failOn: string) => `<!doctype html><div data-automation-id="applyFlowPage"><ol data-automation-id="progressBar"><li data-automation-id="progressBarActiveStep"><label>current step 1 of 3</label><label id="stepname">My Information</label></li></ol>
    <div id="body"><label for="fn">First Name</label><input id="fn"><label for="ln">Last Name</label><input id="ln"><label for="em">Email</label><input id="em"></div>
    <footer><button type="button" data-automation-id="bottom-navigation-next-button">Save and Continue</button></footer></div>
    <script>window.nexts = 0; let step = 0;
      document.querySelector('[data-automation-id=bottom-navigation-next-button]').addEventListener('click', () => { window.nexts++;
        if (${JSON.stringify(failOn)} === ['My Information','My Experience'][step]) { document.body.insertAdjacentHTML('afterbegin', '<div data-automation-id="errorMessage">Error: Phone Number is required</div>'); return; }
        step++; const name = ['My Information', 'My Experience', 'Review'][step]; document.getElementById('stepname').textContent = name;
        document.getElementById('body').innerHTML = name === 'My Experience' ? '<label for="st">State</label><input id="st">' : '<h2>Review your application</h2>';
        if (name === 'Review') document.querySelector('footer').innerHTML = '<button type="button" data-automation-id="pageFooterSubmitButton">Submit</button>'; });</script>`;
  for (const failOn of ['', 'My Experience']) {
    const browser = await chromium.launch();
    try {
      const context = await browser.newContext();
      await context.route(`${WD}**`, r => r.fulfill({contentType: 'text/html', body: page(failOn)}));
      const form = await context.newPage(); await form.goto(WD);
      const panel = await context.newPage(), reports: any[] = [];
      await panel.route('http://panel.test/**', r => r.fulfill({contentType: r.request().url().split('?')[0].endsWith('.js') ? 'text/javascript' : 'text/html', body: readFileSync(`extension/${r.request().url().split('?')[0].split('/').pop()}`, 'utf8')}));
      await panel.route('http://127.0.0.1:4328/api/v1/**', async r => {
        const path = new URL(r.request().url()).pathname.replace('/api/v1', ''), body = r.request().postDataJSON?.() ?? null, json = (d: any, status = 200) => r.fulfill({status, contentType: 'application/json', body: JSON.stringify(d)});
        if (path === '/extension/match') return json({match: {id: 'job1', company: 'Acme', title: 'Engineer', matchedBy: 'test', artifactSha: null}, ready: []});
        if (path === '/extension/resolve') return json({fields: body.fields.map((f: any) => answers[f.label] ? {id: f.id, label: f.label, type: f.type, value: answers[f.label], source: 'kb', status: 'fill'} : {id: f.id, label: f.label, type: f.type, value: null, status: 'ask'})});
        if (path === '/extension/fill-log') return json({attempt: 'a1'});
        if (path === '/auto/job1/report') { reports.push(body); return json({ok: true}); }
        if (path.startsWith('/documents')) return json({documents: []});
        return json({error: 'not here'}, 404);
      });
      await panel.exposeFunction('__load', async () => { await form.addScriptTag({content: readFileSync('extension/filler.js', 'utf8')}); });
      await panel.exposeFunction('__run', (src: string, args: any[]) => form.evaluate(([src, args]) => (0, eval)(`(${src})`)(...args), [src, args] as const));
      await panel.exposeFunction('__url', () => form.url());
      await panel.addInitScript(`(() => { const store = {token: 't'}, session = {}, none = {addListener() {}, removeListener() {}}; window.close = () => { window.__closed = true; };
        window.chrome = {storage: {local: {get: async () => store, set: async o => Object.assign(store, o)}, session: {get: async k => ({[k]: session[k]}), set: async o => Object.assign(session, o)}},
          tabs: {query: async () => [], get: async id => ({id, url: await window.__url(), status: 'complete', title: 'Acme'}), onActivated: none, onUpdated: none},
          permissions: {contains: async () => true, request: async () => true}, runtime: {getManifest: () => ({version: 'x'}), onMessage: none},
          scripting: {executeScript: async ({files, func, args = []}) => { if (files) { await window.__load(); return [{frameId: 0, documentId: 'd1'}]; } return [{result: await window.__run(func.toString(), args), frameId: 0, documentId: 'd1'}]; }}}; })();`);
      await panel.goto('http://panel.test/sidepanel.html?auto=job1&tab=1');
      await panel.waitForFunction(() => (window as any).__closed, null, {timeout: 90000}).catch(() => {});
      await panel.waitForTimeout(500);
      assert.equal(reports.length, 1, JSON.stringify(reports));
      if (!failOn) {
        assert.equal(reports[0].outcome, 'left_for_you', JSON.stringify(reports[0]));
        assert.match(reports[0].reason, /My Information → My Experience → Review/);
        assert.equal(await form.evaluate(() => (window as any).nexts), 2, 'Save and Continue twice, never Submit');
      } else {
        assert.deepEqual([reports[0].outcome, /My Experience: the page says Error: Phone Number is required/.test(reports[0].reason)], ['left_for_you', true], JSON.stringify(reports[0]));
      }
    } finally { await browser.close(); }
  }
});

// Superhuman: the form is an Ashby iframe on the company's page. When Chrome hasn't let the extension into
// the iframe's site, Fill finds no form; the panel offers a button to allow that site (not the ad frames), then fills.
test('a form embedded from a site the extension may not read: Allow its site, then Fill again', async () => {
  const PAGE = 'https://www.acme.example/careers?ashby_jid=1', browser = await chromium.launch();
  try {
    const context = await browser.newContext();
    await context.route('https://www.acme.example/**', r => r.fulfill({contentType: 'text/html', body: '<!doctype html><h1>Careers</h1><iframe src="https://jobs.ashbyhq.com/acme/1?embed=js" style="width:800px;height:900px"></iframe><iframe src="https://ads.example/px" style="width:1px;height:1px"></iframe>'}));
    await context.route('https://jobs.ashbyhq.com/**', r => r.fulfill({contentType: 'text/html', body: '<p>form</p>'}));
    await context.route('https://ads.example/**', r => r.fulfill({contentType: 'text/html', body: ''}));
    const form = await context.newPage(); await form.goto(PAGE);
    const panel = await context.newPage();
    await panel.route('http://panel.test/**', r => r.fulfill({contentType: r.request().url().endsWith('.js') ? 'text/javascript' : 'text/html', body: readFileSync(`extension/${r.request().url().split('/').pop()}`, 'utf8')}));
    await panel.route('http://127.0.0.1:4328/api/v1/**', r => {
      const path = new URL(r.request().url()).pathname.replace('/api/v1', '');
      const d = path === '/extension/match' ? {match: {id: 'job1', company: 'Acme', title: 'Engineer', matchedBy: 'test', artifactSha: null}, ready: []} : {};
      return r.fulfill({status: path === '/extension/match' ? 200 : 404, contentType: 'application/json', body: JSON.stringify(d)});
    });
    await panel.exposeFunction('__load', async () => { await form.addScriptTag({content: readFileSync('extension/filler.js', 'utf8')}); });
    await panel.exposeFunction('__run', (src: string, args: any[]) => form.evaluate(([src, args]) => (0, eval)(`(${src})`)(...args), [src, args] as const));
    await panel.addInitScript(`(() => {
      const url = ${JSON.stringify(PAGE)}, store = {token: 't'}, session = {}, none = {addListener() {}, removeListener() {}};
      window.asked = [];
      window.chrome = {
        storage: {local: {get: async () => store, set: async o => Object.assign(store, o)}, session: {get: async k => ({[k]: session[k]}), set: async o => Object.assign(session, o)}},
        tabs: {query: async () => [{id: 1, url, title: 'Acme'}], get: async id => ({id, url, title: 'Acme'}), onActivated: none, onUpdated: none},
        permissions: {contains: async ({origins}) => !origins.some(o => /ashbyhq/.test(o)), request: async ({origins}) => { window.asked.push(...origins); return true; }},
        scripting: {executeScript: async ({files, func, args = []}) => { if (files) { await window.__load(); return [{frameId: 0, documentId: 'd1'}]; } return [{result: await window.__run(func.toString(), args), frameId: 0, documentId: 'd1'}]; }},
      };
    })();`);
    await panel.goto('http://panel.test/sidepanel.html');
    await panel.waitForFunction(() => !(document.getElementById('fill') as HTMLButtonElement).disabled);
    await panel.click('#fill');
    await panel.waitForFunction(() => !(document.getElementById('allowframe') as HTMLButtonElement).hidden, null, {timeout: 15000});
    assert.equal(await panel.locator('#allowframe').innerText(), 'Allow jobs.ashbyhq.com', 'the form\'s site, not the ad frame');
    await panel.click('#allowframe');
    assert.deepEqual(await panel.evaluate('window.asked'), ['https://jobs.ashbyhq.com/*']);
    await panel.waitForFunction(() => (document.getElementById('allowframe') as HTMLButtonElement).hidden);
  } finally { await browser.close(); }
});

// Ashby shows "Your application was successfully submitted" without loading a page, and a LinkedIn job's
// employer form is never its matched posting, so you pressed "I submitted" every time. After your Fill the panel looks
// at that tab every 3 seconds: the thank-you appearing in place records it, tied to the Fill's own attempt.
test('after your Fill, a thank-you shown in place (Ashby) is recorded within seconds, on a job Studio could not tie to the page', async () => {
  const ASHBY = 'https://jobs.ashbyhq.com/acme/0f65ed4b-2de8-4603-8295-8c2ea0000000/application';
  const page = `<!doctype html><html><body><div class="ashby-application-form-container"><form id="application-form">
    <label for="first_name">First Name</label><input id="first_name"><label for="last_name">Last Name</label><input id="last_name">
    <label for="email">Email</label><input id="email" type="email"><button type="button">Submit Application</button></form></div></body></html>`;
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext();
    await context.route(`${ASHBY}**`, r => r.fulfill({contentType: 'text/html', body: page}));
    const form = await context.newPage(); await form.goto(ASHBY);
    const panel = await context.newPage(), sent: any[] = [];
    await panel.route('http://panel.test/**', r => r.fulfill({contentType: r.request().url().endsWith('.js') ? 'text/javascript' : 'text/html', body: readFileSync(`extension/${r.request().url().split('/').pop()}`, 'utf8')}));
    await panel.route('http://127.0.0.1:4328/api/v1/**', async r => {
      const path = new URL(r.request().url()).pathname.replace('/api/v1', ''), body = r.request().postDataJSON?.() ?? null, json = (d: any, status = 200) => r.fulfill({status, contentType: 'application/json', body: JSON.stringify(d)});
      if (path === '/extension/match') return json({match: null, code: 'identity_unknown', why: "Studio can't be sure this page is the job.", ready: [{id: 'job1', company: 'Acme', title: 'Engineer', artifactSha: null}]});
      if (path === '/extension/resolve') return json({fields: body.fields.map((f: any) => ({id: f.id, label: f.label, type: f.type, value: f.label === 'First Name' ? 'Ada' : null, source: f.label === 'First Name' ? 'kb' : null, status: f.label === 'First Name' ? 'fill' : 'ask'}))});
      if (path === '/extension/fill-log') return json({attempt: 'a1'});
      if (path === '/extension/claim') return json({ok: true, until: Date.now() + 180000});
      if (path === '/jobs/job1/submitted') { sent.push(body); return json({ok: true}); }
      if (path.startsWith('/documents')) return json({documents: []});
      return json({error: 'not here'}, 404);
    });
    await panel.exposeFunction('__load', async () => { await form.addScriptTag({content: readFileSync('extension/filler.js', 'utf8')}); });
    await panel.exposeFunction('__run', (src: string, args: any[]) => form.evaluate(([src, args]) => (0, eval)(`(${src})`)(...args), [src, args] as const));
    await panel.addInitScript(`(() => {
      const url = ${JSON.stringify(ASHBY)}, store = {token: 't'}, session = {}, none = {addListener() {}, removeListener() {}};
      window.chrome = {
        storage: {local: {get: async () => store, set: async o => Object.assign(store, o)}, session: {get: async k => ({[k]: session[k]}), set: async o => Object.assign(session, o)}},
        tabs: {query: async () => [{id: 1, url, title: 'Acme'}], get: async id => ({id, url, title: 'Acme'}), onActivated: none, onUpdated: none},
        permissions: {contains: async () => true, request: async () => true},
        scripting: {executeScript: async ({files, func, args = []}) => { if (files) { await window.__load(); return [{frameId: 0, documentId: 'd1'}]; } return [{result: await window.__run(func.toString(), args), frameId: 0, documentId: 'd1'}]; }},
      };
    })();`);
    await panel.goto('http://panel.test/sidepanel.html');
    await panel.waitForFunction(() => document.querySelector('#pick'), null, {timeout: 10000}); await panel.evaluate("jobId = 'job1'; render();");
    await panel.click('#fill');
    await panel.locator('#manual-match').waitFor({state: 'visible', timeout: 15000}); await panel.click('#manual-match-yes');
    await form.waitForFunction(() => (document.getElementById('first_name') as HTMLInputElement)?.value === 'Ada', null, {timeout: 20000});
    assert.equal(sent.length, 0, 'nothing is recorded before you submit');
    // You press Submit: Ashby swaps the form for its thank-you, at the same address.
    await form.evaluate(() => { document.body.innerHTML = '<div><h2>Your application was successfully submitted. We will contact you if there is a fit.</h2></div>'; });
    await panel.waitForFunction(() => /Recorded as submitted/.test(document.getElementById('msg')!.textContent || ''), null, {timeout: 15000})
      .catch(async e => { console.log('MSG:', await panel.locator('#msg').innerText()); throw e; });
    assert.deepEqual([sent.length, sent[0].evidence, sent[0].attempt], [1, 'confirmation_page', 'a1']);
  } finally { await browser.close(); }
});

// Greenhouse shows "Please identify your race" only after "Are you Hispanic/Latino?" is No. Its answer was on the
// sheet already, so the revealed-questions round took it as known and it stayed "Select..." on one employer's form.
test('a question the page shows only after another answer is filled from the sheet when it appears', async () => {
  const page = `<!doctype html><form id="application-form"><label for="first_name">First Name</label><input id="first_name">
    <label for="last_name">Last Name</label><input id="last_name"><label for="email">Email</label><input id="email">
    <label for="hispanic_ethnicity">Are you Hispanic/Latino?</label><select id="hispanic_ethnicity"><option value=""></option><option>Yes</option><option>No</option></select>
    <div id="more"></div><button type="button">Submit application</button></form>
    <script>document.getElementById('hispanic_ethnicity').addEventListener('change', e => { if (e.target.value === 'No' && !document.getElementById('race'))
      document.getElementById('more').innerHTML = '<label for="race">Please identify your race</label><select id="race"><option value=""></option><option>Asian</option><option>White</option></select>'; });</script>`;
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext();
    await context.route(`${FORM}**`, r => r.fulfill({contentType: 'text/html', body: page}));
    const form = await context.newPage(); await form.goto(FORM);
    const panel = await context.newPage();
    const row = (id: string, label: string, value: string | null, extra = {}) => ({id, label, type: 'select', value, status: value ? 'fill' : 'ask', source: value ? 'answer' : null, ...extra});
    await panel.route('http://panel.test/**', r => r.fulfill({contentType: r.request().url().endsWith('.js') ? 'text/javascript' : 'text/html', body: readFileSync(`extension/${r.request().url().split('/').pop()}`, 'utf8')}));
    await panel.route('http://127.0.0.1:4328/api/v1/**', async r => {
      const path = new URL(r.request().url()).pathname.replace('/api/v1', ''), body = r.request().postDataJSON?.() ?? null, json = (d: any, status = 200) => r.fulfill({status, contentType: 'application/json', body: JSON.stringify(d)});
      if (path === '/extension/match') return json({match: {id: 'job1', company: 'Acme', title: 'Engineer', matchedBy: 'test', artifactSha: null}, ready: []});
      if (path === '/jobs/job1/application') return json({source: 'greenhouse', rows: [
        {id: 'first_name', label: 'First Name', type: 'text', value: 'Ada', status: 'fill', source: 'kb'}, {id: 'last_name', label: 'Last Name', type: 'text', value: 'Lovelace', status: 'fill', source: 'kb'},
        {id: 'email', label: 'Email', type: 'text', value: 'ada@example.com', status: 'fill', source: 'kb'},
        row('hispanic_ethnicity', 'Are you Hispanic/Latino?', 'No', {sensitive: true, eeo: true}), row('race', 'Please identify your race', 'Asian', {sensitive: true, eeo: true})]});
      if (path === '/extension/resolve') return json({fields: body.fields.map((f: any) => ({id: f.id, label: f.label, type: f.type, value: null, status: 'ask', source: null}))});
      if (path === '/extension/fill-log') return json({attempt: 'a1'});
      if (path.startsWith('/documents')) return json({documents: []});
      return json({error: 'not here'}, 404);
    });
    await panel.exposeFunction('__load', async () => { await form.addScriptTag({content: readFileSync('extension/filler.js', 'utf8')}); });
    await panel.exposeFunction('__run', (src: string, args: any[]) => form.evaluate(([src, args]) => (0, eval)(`(${src})`)(...args), [src, args] as const));
    await panel.addInitScript(`(() => {
      const url = ${JSON.stringify(FORM)}, store = {token: 't'}, session = {}, none = {addListener() {}, removeListener() {}};
      window.chrome = {
        storage: {local: {get: async () => store, set: async o => Object.assign(store, o)}, session: {get: async k => ({[k]: session[k]}), set: async o => Object.assign(session, o)}},
        tabs: {query: async () => [{id: 1, url, title: 'Acme'}], get: async id => ({id, url, title: 'Acme'}), onActivated: none, onUpdated: none},
        permissions: {contains: async () => true, request: async () => true},
        scripting: {executeScript: async ({files, func, args = []}) => { if (files) { await window.__load(); return [{frameId: 0, documentId: 'd1'}]; } return [{result: await window.__run(func.toString(), args), frameId: 0, documentId: 'd1'}]; }},
      };
    })();`);
    await panel.goto('http://panel.test/sidepanel.html');
    await panel.waitForFunction(() => !(document.getElementById('fill') as HTMLButtonElement).disabled);
    await panel.click('#fill');
    await form.waitForFunction(() => (document.getElementById('race') as HTMLSelectElement)?.value === 'Asian', null, {timeout: 20000})
      .catch(async e => { console.log('MSG:', await panel.locator('#msg').innerText(), '| race:', await form.evaluate(() => (document.getElementById('race') as HTMLSelectElement)?.value)); throw e; });
    assert.equal(await form.evaluate(() => (document.getElementById('hispanic_ethnicity') as HTMLSelectElement).value), 'No');
  } finally { await browser.close(); }
});

// The side panel says where each value came from (docs/UNIVERSAL-APPLYING.md 0.8), tells the page which answers must be
// that exact option (0.2). The real panel and
// filler.js on a made-up posting and form, with the server replaced.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {chromium} from 'playwright';
import {fillHelp} from '../../apps/server/src/fill-help.ts';

const SITE = 'https://careers.acme.test';
const FORM = `<form id="application-form"><label for="first_name">First Name</label><input id="first_name"><label for="last_name">Last Name</label><input id="last_name">
  <label for="email">Email</label><input id="email" value="typed@example.com"><label for="city">City</label><input id="city">
  <label for="why">Why Acme?</label><textarea id="why"></textarea><label for="pay">Desired pay</label><input id="pay" required>
  <label for="years">Years of Go</label><input id="years" required><label for="auth">Authorized to work?</label><select id="auth"><option value="">Select</option><option>No</option><option>Yes</option></select>
  <label for="gender">Gender</label><select id="gender"><option value="">Select</option><option>Female</option><option>Other</option></select>
  <fieldset><legend>Cover Letter</legend><label for="cl">Attach</label><input type="file" id="cl" onchange="this.nextElementSibling.textContent = this.files[0].name"><span></span></fieldset><button>Submit application</button></form>`;
// label: value, source, status, and the server's flags and words.
const ROWS: Record<string, any> = {
  'First Name': {value: 'Ada', source: 'kb', status: 'fill'}, 'Last Name': {value: 'Lovelace', source: 'answer', status: 'fill'},
  Email: {value: 'ada@example.com', source: 'kb', status: 'fill'}, City: {value: 'Boston', source: 'kb', status: 'fill'},
  'Why Acme?': {value: 'A made-up draft.', source: 'model', status: 'confirm', evidence: 'A made-up fact', note: 'Drafted from your facts'},
  'Desired pay': {value: '90000', source: 'kb', status: 'confirm', sensitive: true},
  'Years of Go': {value: '3', source: 'model', status: 'confirm', evidence: 'A made-up fact', note: 'Suggested from your facts; OK it to fill'},
  'Authorized to work?': {value: 'Yes', source: 'answer', status: 'fill', sensitive: true},
  Gender: {value: 'Male', source: 'answer', status: 'fill', sensitive: true, eeo: true},
};

// approvedLetter: the server marks only an approved letter with its pdfSha; any other is just a file in data/documents.
async function panelOn(start: string, use: (x: {panel: any; page: any; logs: any[]; asked: string[]; posted: string[]}) => Promise<void>, approvedLetter = false) {
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext(), logs: any[] = [], asked: string[] = [], posted: string[] = [];
    await context.route('**/*', r => r.abort());
    await context.route(`${SITE}/**`, r => { const path = new URL(r.request().url()).pathname;
      return r.fulfill({contentType: 'text/html', body: `<!doctype html><body>${path === '/apply' ? `<script>location.replace('/form?from=apply#top')</script>` : path === '/form' ? FORM : '<h1>Engineer</h1><a href="/apply">Apply</a>'}</body>`}); });
    const page = await context.newPage(); await page.goto(`${SITE}${start}`);
    const panel = await context.newPage();
    await panel.route('http://panel.test/**', r => { const file = new URL(r.request().url()).pathname.slice(1); return r.fulfill({contentType: file.endsWith('.js') ? 'text/javascript' : 'text/html', body: readFileSync(`extension/${file}`, 'utf8')}); });
    await panel.route('http://127.0.0.1:4328/api/v1/**', async r => {
      const path = new URL(r.request().url()).pathname.replace('/api/v1', ''), body = r.request().postDataJSON?.() ?? null, json = (status: number, d: any) => r.fulfill({status, contentType: 'application/json', body: JSON.stringify(d)});
      asked.push(path); if (r.request().method() === 'POST') posted.push(path);
      if (path === '/extension/match') return json(200, {match: {id: 'job1', company: 'Acme', title: 'Engineer', matchedBy: 'test', artifactSha: null}, ready: []});
      if (path === '/extension/resolve') return json(200, {fields: body.fields.map((f: any) => ({id: f.id, label: f.label, type: f.type, options: f.options, value: null, status: 'ask', source: null, sensitive: false, eeo: false, ...ROWS[f.label]}))});
      if (path === '/extension/fill-log') { logs.push(body); return json(200, {attempt: 'a1'}); }
      if (path === '/extension/answers') return json(200, {ok: true});
      if (path.startsWith('/documents')) return json(200, {documents: [{name: 'cover-letter', base64: 'JVBERi0=', ...(approvedLetter ? {pdfSha: 'made-up'} : {})}]});
      return json(404, {error: 'not here'});
    });
    await panel.exposeFunction('__load', async () => { await page.addScriptTag({content: readFileSync('extension/filler.js', 'utf8')}); });
    await panel.exposeFunction('__run', (src: string, args: any[]) => page.evaluate(([src, args]) => (0, eval)(`(${src})`)(...args), [src, args] as const));
    await panel.exposeFunction('__url', () => page.url());
    await panel.addInitScript(`(() => {
      const store = {token: 't'}, session = {}, none = {addListener() {}, removeListener() {}};
      const tab = async id => ({id, url: await window.__url(), title: 'Acme', ...(window.__opener ? {openerTabId: window.__opener} : {})});
      window.chrome = {
        storage: {local: {get: async () => store, set: async o => Object.assign(store, o)}, session: {get: async k => ({[k]: session[k]}), set: async o => Object.assign(session, o)}},
        tabs: {query: async () => [await tab(1)], get: tab, onActivated: none, onUpdated: none},
        permissions: {contains: async () => true, request: async () => true},
        scripting: {executeScript: async ({files, func, args = []}) => { if (files) { await window.__load(); return [{frameId: 0, documentId: 'd1'}]; } return [{result: await window.__run(func.toString(), args), frameId: 0, documentId: 'd1'}]; }},
      };
    })();`);
    await panel.goto('http://panel.test/sidepanel.html');
    await panel.waitForFunction(() => !(document.getElementById('fill') as HTMLButtonElement).disabled);
    await use({panel, page, logs, asked, posted});
  } finally { await browser.close(); }
}
const fillDone = (panel: any) => panel.waitForFunction(() => /filled ·/i.test(document.getElementById('report')!.innerText) && !(document.getElementById('fill') as HTMLButtonElement).disabled, null, {timeout: 30000});

test('Each value says where it came from, and a model value is never called yours or from your facts', async () => {
  await panelOn('/form', async ({panel, page, logs}) => {
    await panel.click('#fill'); await fillDone(panel);
    const lines: string[] = await panel.evaluate(() => [...document.querySelectorAll('#report li')].map(l => (l as HTMLElement).innerText.replace(/\s+/g, ' ')));
    const line = (label: string) => lines.find(l => l.includes(label))!;
    assert.match(line('First Name'), /Your facts/i); assert.match(line('Last Name'), /Your saved answer/i);
    assert.match(line('Authorized to work?'), /Approved/i, "a sensitive answer fills only with your OK");
    assert.match(line('Why Acme?'), /Model suggestion/i);
    assert.doesNotMatch(line('Email'), /Your facts/i, "it was on the page already: not Studio's value");
    assert.match(line('Cover Letter'), /^filled/i); assert.doesNotMatch(line('Cover Letter'), /Approved/i, 'a file you put in data/documents was not approved for this job');
    assert.match(line('Desired pay'), /Your facts: "90000"\. OK it under Needs you above/);
    assert.match(line('Years of Go'), /Model suggestion: "3"\. OK it under Needs you above/);
    // The server's form help still reads these notes.
    const event = {prepare: () => ({get: () => ({d: JSON.stringify(logs[0]), at: 1})})};
    const help = fillHelp({db: event} as any, 'job1')!.groups.find(g => /Yours to OK/.test(g.reason))!;
    assert.deepEqual(help.fields.sort(), ['Desired pay', 'Years of Go']);
    const review: string[] = await panel.evaluate(() => [...document.querySelectorAll('#review li')].map(l => (l as HTMLElement).innerText.replace(/\s+/g, ' ')));
    const asks = (label: string) => review.find(l => l.includes(label))!;
    assert.match(asks('Years of Go'), /Model suggestion/i); assert.match(asks('Years of Go'), /The model cites: “A made-up fact”/);
    for (const l of [line('Why Acme?'), line('Years of Go'), asks('Years of Go')]) assert.doesNotMatch(l, /your facts|\bKB\b|your saved/i, l);
    assert.match(asks('Desired pay'), /Your facts/i);
    // Gender: "Male" isn't offered, and the page must not take "Female" for it (0.2).
    assert.equal(await page.inputValue('#gender'), ''); assert.equal(await page.inputValue('#auth'), 'Yes');
    // OK'd as it was offered: approved. Changed first: your own answer.
    await panel.fill('#review [data-id="years"]', '4'); await panel.click('#fillmore');
    await panel.waitForFunction(() => document.querySelectorAll('#review li').length < 2 && /Years of Go[\s\S]*4/.test(document.getElementById('report')!.innerText), null, {timeout: 30000});
    const after: string[] = await panel.evaluate(() => [...document.querySelectorAll('#report li')].map(l => (l as HTMLElement).innerText.replace(/\s+/g, ' ')));
    assert.match(after.find(l => l.includes('Years of Go'))!, /Your saved answer/i);
    assert.match(after.find(l => l.includes('Desired pay'))!, /Approved/i);
  });
});

test('A cover letter is called approved only when it is the approved one', async () => {
  await panelOn('/form', async ({panel}) => {
    await panel.click('#fill'); await fillDone(panel);
    assert.match(await panel.evaluate(() => [...document.querySelectorAll<HTMLElement>('#report li')].find(l => /Cover Letter/.test(l.innerText))!.innerText), /Approved/i);
  }, true);
});

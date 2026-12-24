// Fill these after switching tabs (UW: you went to your inbox for the verification link, came back to the panel
// and pressed Fill these): it goes back to the form's own tab and fills it, instead of "Refresh and scan this form
// again". And a Fill that stops with only a message (a confirmation page here) is reported with the job, like a thrown
// error, so a Fill that didn't work can be traced afterwards.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {chromium} from 'playwright';

const FORM = 'https://job-boards.greenhouse.io/acme/jobs/1';
const formHtml = `<!doctype html><form id="application-form">
  <label for="first_name">First Name</label><input id="first_name"><label for="last_name">Last Name</label><input id="last_name">
  <label for="email">Email</label><input id="email"><label for="color">Favorite color</label><input id="color"></form>`;
const known: Record<string, string> = {'First Name': 'Ada', 'Last Name': 'Lovelace', Email: 'ada@example.com'};

async function panelFor(page: string) {
  const browser = await chromium.launch(), context = await browser.newContext();
  await context.route(`${FORM}**`, r => r.fulfill({contentType: 'text/html', body: page}));
  const form = await context.newPage(); await form.goto(FORM);
  const panel = await context.newPage(), stops: any[] = [];
  await panel.route('http://panel.test/**', r => r.fulfill({contentType: r.request().url().endsWith('.js') ? 'text/javascript' : 'text/html', body: readFileSync(`extension/${r.request().url().split('/').pop()}`, 'utf8')}));
  await panel.route('http://127.0.0.1:4328/api/v1/**', async r => {
    const path = new URL(r.request().url()).pathname.replace('/api/v1', ''), body = r.request().postDataJSON?.() ?? null, json = (d: any) => r.fulfill({status: 200, contentType: 'application/json', body: JSON.stringify(d)});
    if (path === '/extension/match') return json({match: {id: 'job1', company: 'Acme', title: 'Engineer', matchedBy: 'test', artifactSha: null}, ready: []});
    if (path === '/extension/resolve') return json({fields: body.fields.map((f: any) => known[f.label] ? {id: f.id, label: f.label, type: f.type, value: known[f.label], source: 'kb', status: 'fill'} : {id: f.id, label: f.label, type: f.type, value: null, source: null, status: 'ask'})});
    if (path === '/extension/fill-log') return json({attempt: 'a1'});
    if (path === '/extension/fill-stop') { stops.push(body); return json({ok: true}); }
    if (path === '/extension/answers') return json({ok: true});
    if (path.startsWith('/documents')) return json({documents: []});
    return r.fulfill({status: 404, contentType: 'application/json', body: '{"error":"not here"}'});
  });
  await panel.exposeFunction('__load', async () => { await form.addScriptTag({content: readFileSync('extension/filler.js', 'utf8')}); });
  await panel.exposeFunction('__run', (src: string, args: any[]) => form.evaluate(([src, args]) => (0, eval)(`(${src})`)(...args), [src, args] as const));
  // window.__active: the tab in front (1 is the form); window.__updated: tabs Studio brought to the front.
  await panel.addInitScript(`(() => {
    const url = ${JSON.stringify(FORM)}, store = {token: 't'}, session = {}, none = {addListener() {}, removeListener() {}};
    window.__active = 1; window.__updated = [];
    window.chrome = {
      storage: {local: {get: async () => store, set: async o => Object.assign(store, o)}, session: {get: async k => ({[k]: session[k]}), set: async o => Object.assign(session, o)}},
      tabs: {query: async () => [{id: window.__active, url: window.__active === 1 ? url : 'https://mail.example.com/inbox', title: 'x'}], onActivated: none, onUpdated: none,
        update: async (id, p) => { window.__updated.push(id); if (p.active) window.__active = id; return {id, windowId: 1}; }, get: async id => ({id, url})},
      windows: {update: async () => ({})},
      permissions: {contains: async () => true, request: async () => true},
      scripting: {executeScript: async ({files, func, args = []}) => { if (files) { await window.__load(); return [{frameId: 0, documentId: 'd1'}]; } return [{result: await window.__run(func.toString(), args), frameId: 0, documentId: 'd1'}]; }},
      runtime: {sendMessage: async () => null, onMessage: none, getURL: p => p}, sidePanel: {}
    };
  })();`);
  await panel.goto('http://panel.test/sidepanel.html');
  await panel.waitForFunction(() => !(document.getElementById('fill') as HTMLButtonElement).disabled);
  return {browser, form, panel, stops};
}

test('Fill these after switching tabs goes back to the form', async () => {
  const {browser, form, panel} = await panelFor(formHtml);
  try {
    await panel.click('#fill');
    await panel.waitForSelector('#review [data-id]', {timeout: 20000});
    await panel.fill('#review [data-id]', 'Blue');
    await panel.evaluate(() => { (window as any).__active = 2; }); // you went to your inbox
    await panel.click('#fillmore');
    await form.waitForFunction(() => (document.getElementById('color') as HTMLInputElement).value === 'Blue', null, {timeout: 20000})
      .catch(async e => { console.log('MSG:', await panel.locator('#msg').innerText()); throw e; });
    assert.deepEqual(await panel.evaluate(() => (window as any).__updated), [1], 'the form tab was brought back');
  } finally { await browser.close(); }
});

test('a Fill that stops with a message is reported with the job', async () => {
  const {browser, panel, stops} = await panelFor('<!doctype html><h1>Thank you for applying!</h1><p>Your application has been received.</p>');
  try {
    await panel.click('#fill');
    await panel.waitForFunction(() => /confirmation/.test(document.getElementById('msg')!.textContent || ''), null, {timeout: 20000});
    await panel.waitForTimeout(200);
    assert.deepEqual(stops.map(s => [s.jobId, s.reason]), [['job1', 'the page is a confirmation']]);
  } finally { await browser.close(); }
});

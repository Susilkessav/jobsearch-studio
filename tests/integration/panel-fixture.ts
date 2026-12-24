// The real server, background.js, side panel and filler.js together, for a run from start to finish. Only Chrome itself,
// the employer's pages, Keychain and Gmail are made up. Nothing leaves this process: DNS fails, the one `fetch` the server
// makes (Gmail) is replaced, `security` is a stand-in, and every page is served here (any other address is refused).
import '../fixtures/answers/use-profile.ts';
import dns from 'node:dns';
import {syncBuiltinESMExports} from 'node:module';
import {createHash} from 'node:crypto';
import {chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {Browser, Frame, Page} from 'playwright';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {createApp} from '../../apps/server/src/api.ts';
import {extensionToken} from '../../apps/server/src/extension.ts';

const bin = mkdtempSync(join(tmpdir(), 'studio-fake-bin-'));
process.on('exit', () => rmSync(bin, {recursive: true, force: true}));
// Only Gmail has a (made-up) item, so emailed codes can be read; anything else isn't in this Keychain (status 44).
writeFileSync(join(bin, 'security'), `#!/bin/sh
case "$*" in
  *"-s jobsearch-studio-app.gmail -w"*) echo '{"clientId":"made-up","clientSecret":"made-up","refreshToken":"made-up"}';;
  *"-s jobsearch-studio-app.gmail") echo '    "acct"<blob>="alex@example.com"';;
  *) exit 44;;
esac
`); chmodSync(join(bin, 'security'), 0o755);
process.env.PATH = `${bin}:${process.env.PATH}`;
export const PAGES_DIR = process.env.RUN_PAGES = join(bin, 'pages'); // where a stopped run's page structure goes
process.env.FORM_SAMPLES = join(bin, 'samples'); // a test's made-up form never joins the real saved ones (five did)
const refuse = (...a: any[]) => { a.at(-1)(new Error('no network in tests')); };
(dns as any).lookup = refuse; syncBuiltinESMExports();
// The employer's emailed code, when a test sends one.
export const mailbox: {from: string; subject: string; text: string}[] = [];
globalThis.fetch = (async (url: any) => {
  const u = String(url), json = (d: any) => new Response(JSON.stringify(d), {headers: {'content-type': 'application/json'}});
  if (u.startsWith('https://oauth2.googleapis.com/token')) return json({access_token: 'made-up'});
  if (u.includes('/messages?')) return json({messages: mailbox.map((_, i) => ({id: `mail-${i}`}))});
  const i = /\/messages\/mail-(\d+)/.exec(u)?.[1], m = i && mailbox[Number(i)];
  if (m) return json({internalDate: String(Date.now()), payload: {mimeType: 'text/plain', body: {data: Buffer.from(m.text).toString('base64url')},
    headers: [{name: 'From', value: m.from}, {name: 'Subject', value: m.subject}]}});
  throw new Error('no network in tests');
}) as any;

export const VERSION = JSON.parse(readFileSync('extension/manifest.json', 'utf8')).version as string;
export const PDF = Buffer.from('%PDF-1.4\nmade up'), SHA = createHash('sha256').update(PDF).digest('hex');
export const gh = (board: string, n = 1) => `https://job-boards.greenhouse.io/${board}/jobs/${n}`;
export const THANKS = '<h1>Thank you for applying!</h1><p>Your application has been submitted.</p>';
// A form whose Submit only counts itself and then shows `after`.
export const form = (o: {extra?: string; after?: string; more?: string} = {}) => `<form id="application-form"><label for="first_name">First Name</label><input id="first_name">
  <label for="last_name">Last Name</label><input id="last_name"><label for="email">Email</label><input id="email">
  <fieldset><label for="resume">Resume</label><input id="resume" type="file" required><span id="uploaded"></span></fieldset>${o.extra || ''}<button type="submit">Submit application</button></form>
  <script>document.getElementById('resume').addEventListener('change', e => document.getElementById('uploaded').textContent = e.target.files[0].name);
  document.querySelector('form').addEventListener('submit', e => { e.preventDefault(); pressedSubmit(); ${o.after ?? `document.body.innerHTML = ${JSON.stringify(THANKS)};`} });</script>${o.more || ''}`;

export type Call = {path: string; body: any; reply?: any; status?: number};
type Hook = (c: {body: any; reply: () => Promise<{status: number; body: any}>}) => Promise<{status: number; body: any} | 'drop' | 'hang' | void>;
export async function world(browser: Browser, o: {pages: Record<string, string | ((url: URL) => string)>; trusted?: string[]; settings?: object; recipes?: boolean}) {
  const db = database(':memory:'), store = new Store(db);
  if (o.trusted) db.prepare("INSERT INTO app_settings (key,value_json) VALUES ('trusted_sites',?)").run(JSON.stringify(Object.fromEntries(o.trusted.map(h => [h, {at: 1, clean: 3}]))));
  const app = await createApp(store), calls: Call[] = [], hooks: Record<string, Hook> = {}, log: string[] = [];
  const ext = {host: '127.0.0.1:4328', origin: 'chrome-extension://abc', 'x-studio-token': extensionToken(), 'content-type': 'application/json'};
  const ask = async (method: string, url: string, payload?: any, headers: any = {host: '127.0.0.1:4328', 'content-type': 'application/json'}) => {
    const r = await app.inject({method: method as any, url: `/api/v1${url}`, headers: payload === undefined ? {...headers, 'content-type': undefined} : headers, ...(payload === undefined ? {} : {payload})});
    let body: any = {}; try { body = r.json(); } catch {} return {status: r.statusCode, body};
  };
  await ask('PUT', '/auto/settings', {mode: 'on', standing: true, ...o.settings});
  if (o.recipes) await ask('PUT', '/recipes/enabled', {enabled: true});

  const context = await browser.newContext();
  let submits = 0; await context.exposeFunction('pressedSubmit', () => { submits++; log.push('SUBMIT'); });
  await context.exposeFunction('did', (what: string) => { log.push(what); });
  await context.route('**/*', r => {
    const u = new URL(r.request().url());
    if (u.hostname === 'localhost') { const f = u.pathname.slice(1);
      return r.fulfill({contentType: f.endsWith('.js') ? 'text/javascript' : 'text/html', body: f === 'background.html' ? '<script src="background.js"></script>' : readFileSync(`extension/${f}`, 'utf8')}); }
    const page = o.pages[u.href.split('#')[0]] ?? o.pages[u.origin + u.pathname];
    return page === undefined ? r.abort() : r.fulfill({contentType: 'text/html', body: `<!doctype html><body>${typeof page === 'string' ? page : page(u)}</body>`});
  });
  // Left to the test: the resume's bytes (a file on the owner's disk), and what would read the owner's files or the web.
  const skip = [/\/cover\/bank$/, /^\/jobs\/[^/]+\/(application|profile)$/, /^\/documents/, /^\/outreach/, /^\/events$/];
  await context.route('http://127.0.0.1:4328/**', async r => {
    const req = r.request(), u = new URL(req.url()), path = u.pathname.replace('/api/v1', ''), json = (status: number, d: any) => r.fulfill({status, contentType: 'application/json', body: JSON.stringify(d)});
    if (/\/resume\.pdf$/.test(path)) return r.fulfill({contentType: 'application/pdf', body: PDF});
    if (path === '/recipes' && !o.recipes) return json(200, {enabled: false, recipes: []});
    if (skip.some(x => x.test(path))) return json(404, {error: 'not in this test'});
    const body = req.postDataJSON?.() ?? null, call: Call = {path, body: body ?? Object.fromEntries(u.searchParams)}; calls.push(call); log.push(path.replace(/\/auto\/[0-9a-f-]{20,}\//, '/auto/'));
    const real = async () => ask(req.method(), req.url().split('/api/v1')[1], body ?? undefined, ext);
    const hook = Object.entries(hooks).find(([k]) => new RegExp(k).test(path))?.[1];
    let out = hook ? await hook({body: call.body, reply: real}) : undefined;
    if (out === 'hang') return; if (out === 'drop') return r.abort().catch(() => {});
    out ||= await real(); call.reply = out.body; call.status = out.status;
    return json(out.status, out.body).catch(() => {});
  });

  // ---- Chrome: tabs are Playwright pages; each document has its own id, and a script sent to one that's gone fails.
  const tabs = new Map<number, Page>(), frameIds = new WeakMap<Frame, number>(); let nextTab = 1, nextFrame = 1, active = 0;
  const addTab = (p: Page) => { const id = nextTab++; tabs.set(id, p); p.on('close', () => tabs.delete(id)); p.on('popup', c => { addTab(c); }); return id; };
  const idOf = (p: Page | null) => [...tabs].find(([, x]) => x === p)?.[0];
  const frameId = (f: Frame) => { if (!f.parentFrame()) return 0; if (!frameIds.has(f)) frameIds.set(f, nextFrame++); return frameIds.get(f)!; };
  const docOf = (f: Frame) => f.evaluate(() => (window as any).__doc ||= `doc-${Math.random()}`);
  const info = async (id: number) => { const p = tabs.get(id); if (!p) return null; const from = idOf(await p.opener());
    return {id, url: p.url(), title: await p.title().catch(() => ''), status: 'complete', active: id === active, ...(from ? {openerTabId: from} : {})}; };
  // A test can change what happens around one script ("before" it runs, or lose its answer).
  const scripts: {on?: RegExp; before?: () => Promise<any>; lose?: boolean} = {};
  const exec = async (target: any, files: string[] | null, src: string, args: any[]) => {
    const page = tabs.get(target.tabId); if (!page) throw new Error('No tab with that id');
    const special = !files && scripts.on?.test(src) ? {...scripts} : null; if (special) { scripts.on = undefined; await special.before?.(); }
    let frames = target.allFrames ? page.frames() : [page.mainFrame()];
    if (target.frameIds) frames = page.frames().filter(f => target.frameIds.includes(frameId(f)));
    if (target.documentIds) { frames = []; for (const f of page.frames()) if (target.documentIds.includes(await docOf(f).catch(() => ''))) frames.push(f);
      if (!frames.length) throw new Error('No document with that id'); }
    const out = [];
    for (const f of frames) {
      try {
        const documentId = await docOf(f);
        if (files) { for (const file of files) await f.evaluate(s => { (0, eval)(s); }, readFileSync(`extension/${file}`, 'utf8')); out.push({frameId: frameId(f), documentId}); }
        else out.push({frameId: frameId(f), documentId, result: await f.evaluate(([s, a]) => (0, eval)(`(${s})`)(...a), [src, args] as const)});
      } catch (e) { if (!target.allFrames) throw e; }
    }
    if (special?.lose) throw new Error('the answer was lost');
    return out;
  };
  await context.exposeFunction('__exec', exec); await context.exposeFunction('__tab', info);
  await context.exposeFunction('__tabs', async (q: any) => (await Promise.all([...tabs.keys()].map(info))).filter((t: any) => t && !q.url && (!q.active || t.id === active))); // q.url: background.js asks which run pages are open; each test opens its own
  await context.exposeFunction('__reload', async (id: number) => { if (!w.noReload) await tabs.get(id)!.reload().catch(() => {}); });
  const opened: string[] = [];
  await context.exposeFunction('__open', async (url: string) => { if (url.startsWith('http://localhost')) { opened.push(url); return {id: 0}; }
    const p = await context.newPage(), id = addTab(p); await p.goto(url).catch(() => {}); return info(id); });
  const store1 = {token: extensionToken()};
  const chromeInit = (runner = false) => `(() => {
    const local = ${JSON.stringify(store1)}, session = {}, none = {addListener() {}, removeListener() {}}, pick = (o, k) => k === null ? {...o} : Object.fromEntries([].concat(k).filter(x => x in o).map(x => [x, o[x]]));
    window.close = () => { window.__closed = true; }; window.confirm = () => true;
    window.chrome = {
      storage: {local: {get: async k => pick(local, k), set: async o => { Object.assign(local, o); }, remove: async () => {}}, session: {get: async k => pick(session, k), set: async o => { Object.assign(session, o); }}},
      tabs: {query: q => window.__tabs(q), get: async id => { const t = await window.__tab(id); if (!t) throw new Error('No tab with that id'); return t; }, create: o => window.__open(o.url), update: id => window.__tab(id), remove: async () => {}, reload: id => window.__reload(id),
        onActivated: none, onUpdated: none, onRemoved: none},
      windows: {update: async () => ({})}, sidePanel: {setPanelBehavior() {}}, commands: {onCommand: none},
      alarms: {create() {}, onAlarm: {addListener(f) { window.__alarm = f; }}},
      permissions: {contains: async () => !window.__noPermission, request: async () => true},
      runtime: {getManifest: () => ({version: '${VERSION}', ${runner ? "version_name: 'runner'" : ''}}), onMessage: none, getURL: f => 'http://localhost:4319/' + f, sendMessage: async () => ({})},
      scripting: {executeScript: ({target, files, func, args = []}) => window.__exec(target, files || null, func ? func.toString() : '', args)},
    };
  })();`;
  // Tests only: the panel's own waits of a second or more (confirmation polls, settling after a page change)
  // run 5 times faster, so the 32 run tests take about a minute, not five, and a loaded machine trips fewer of them.
  // The extension's code is unchanged; STUDIO_REAL_TIMERS=1 runs them at real speed.
  const FAST = process.env.STUDIO_REAL_TIMERS ? '' : '(() => { const t = window.setTimeout; window.setTimeout = ((f, ms, ...a) => t(f, typeof ms === "number" && ms >= 1000 ? ms / 5 : ms, ...a)); })();';
  const extPage = async (runner = false) => { const p = await context.newPage(); if (FAST) await p.addInitScript(FAST); await p.addInitScript(chromeInit(runner)); return p; };

  const w = {
    noReload: false, // Chrome's reload does nothing
    db, store, app, ask, calls, hooks, log, tabs, scripts, opened, context, ext,
    get submits() { return submits; },
    of: (path: string) => calls.filter(c => new RegExp(path).test(c.path)),
    add: async (company: string, url: string, title = 'Data Engineer') => {
      store.enqueue('import', 'manual', `${company} ${url}`, {title, company, location: 'US', text: 'Python', url});
      await new Worker(store).run(store.claim('t')!);
      const id = store.jobs().find(j => j.url === url)!.id;
      db.prepare("INSERT INTO artifacts (id,job_id,pdf_sha256,tex_sha256,facts_sha256,author,gates_json,path,created_at,approved_at) VALUES (?,?,?,'t','f','manual','{}','x',1,1)").run(`r-${id}`, id, SHA);
      return id;
    },
    schedule: (id: string) => ask('POST', `/jobs/${id}/auto`, {action: 'schedule'}),
    // background.js looks for work once, as its alarm does; it opens the posting and gives the run page's address.
    look: async (before?: (p: Page) => Promise<any>, runner = false) => {
      const p = await extPage(runner), n = opened.length; await p.goto('http://localhost:4319/background.html'); await before?.(p);
      await p.evaluate(() => (window as any).__alarm({name: 'auto'})); await p.close();
      return opened.length > n ? opened.at(-1)! : null;
    },
    tab: async (url: string) => { const p = await context.newPage(), id = addTab(p); active = id; await p.goto(url); return {id, page: p}; },
    panel: async (address = 'http://localhost:4319/sidepanel.html') => { const p = await extPage(); await p.goto(address); return p; },
    // A run page, until it has reported (and asked to close).
    finish: async (address: string, wait = 60000) => {
      const p = await extPage(); await p.goto(address);
      await p.waitForFunction(() => (window as any).__closed, null, {timeout: wait}).catch(async e => { throw new Error(`${e.message}\nMSG ${await p.locator('#msg').textContent()}\nLOG ${log.join(' | ')}`); });
      return p;
    },
    run: (jobId: string) => db.prepare('SELECT * FROM auto_runs WHERE job_id=? ORDER BY rowid DESC LIMIT 1').get(jobId) as any,
    dispatches: () => db.prepare('SELECT * FROM auto_dispatches').all() as any[],
    claims: () => db.prepare('SELECT * FROM posting_claims').all() as any[],
    close: async () => { await context.close(); await app.close(); db.close(); },
  };
  return w;
}
export type World = Awaited<ReturnType<typeof world>>;

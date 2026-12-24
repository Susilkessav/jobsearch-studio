// Auto-apply in Studio's own browser instead of your Chrome. Studio starts a Chromium of its own (its own profile,
// no window unless you ask for one) with a copy of the same extension, so a form is filled by exactly the code that
// fills it in your Chrome: nothing about filling is written twice. The copy is marked "runner": it asks for work
// every 30 seconds and is allowed on every https site (there is nobody to click Chrome's permission prompt).
// The browser starts when a queued job is due and closes after a few idle minutes. When a run reports, the page it
// worked on is saved as a screenshot and closed. Rules are unchanged: the same readiness check, packet approval and
// Tested-site rule decide whether Submit may be pressed, and a CAPTCHA stops the run and leaves the job for you.
import {cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import type {FastifyInstance} from 'fastify';
import type {Store} from './store.ts';
import {autoMode, autoRunner, autoRunnerWindow, managedExtensionVersion, runKey, shotFile} from './auto.ts';
import {closeOpenRuns, latestRun} from './auto-dispatch.ts';
import {profile as answerProfile} from './answers.ts';
import {extensionToken} from './extension.ts';
import {autoTarget} from './target.ts';
import {live, type Change} from './live.ts';

declare const chrome: any; // inside the extension's service worker (Playwright runs that code there)
type Context = import('playwright').BrowserContext;
const IDLE = 5 * 60000;
const state = {up: false, since: 0, lastRun: 0, lastError: '', extensionVersion: null as string | null};
let ctx: Context | null = null, starting: Promise<void> | null = null, idleSince = 0;

// The runner's copy of the extension, rebuilt at every start so it is never older than the code on disk.
export function runnerExtension(dir: string, port: number, from = resolve('extension')) {
  rmSync(dir, {recursive: true, force: true}); cpSync(from, dir, {recursive: true});
  if (port !== 4328) for (const f of readdirSync(dir)) if (/\.(js|json|html)$/.test(f)) writeFileSync(join(dir, f), readFileSync(join(dir, f), 'utf8').replaceAll('127.0.0.1:4328', `127.0.0.1:${port}`));
  const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
  manifest.host_permissions = [...new Set([...manifest.host_permissions, 'https://*/*'])]; manifest.version_name = 'runner';
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest, null, 1));
  return dir;
}

async function start(port: number, base: string, window: boolean) {
  const {chromium} = await import('playwright'); // only loaded when the runner is used
  // Unpacked extensions get their identity from their path. A versioned path keeps the persistent profile's old worker
  // from serving a new release, while retaining the profile's employer sessions.
  const ext = runnerExtension(join(base, `extension-${managedExtensionVersion}`), port);
  // The full Chromium build: its headless mode runs extensions (the headless shell used by the tests does not).
  const c = await chromium.launchPersistentContext(join(base, 'profile'), {channel: 'chromium', headless: !window,
    // Its cache of web files stays near 100 MB (it had reached 870 MB). Sign-ins aren't in it.
    args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`, '--disk-cache-size=104857600']});
  c.on('close', () => { if (ctx === c) { ctx = null; state.up = false; state.extensionVersion = null; } });
  // A start that fails after the launch (the extension slow to come up) closes the browser it opened: before, it was left
  // running with nothing holding it, so nothing could close it (and it kept the test process alive).
  try {
    // The extension's own background script, not whichever worker comes up first: Chromium can start a built-in one
    // before it, which has no chrome.storage (the pairing then failed with "reading 'local'").
    const ours = (w: {url(): string}) => /^chrome-extension:\/\/[^/]+\/background\.js$/.test(w.url());
    const worker = c.serviceWorkers().find(ours) || await c.waitForEvent('serviceworker', {predicate: ours, timeout: 20000});
    // Under load the script runs before Chrome has attached its extension APIs ("reading 'local'" on chrome.storage):
    // wait up to 10 s for them before pairing.
    let version: string | null = null;
    for (let i = 0; i < 50 && !version; i++) {
      version = await worker.evaluate(() => chrome.storage?.local && chrome.runtime.getManifest().version_name === 'runner'
        ? chrome.runtime.getManifest().version : null).catch(() => null);
      if (!version) await new Promise(r => setTimeout(r, 200));
    }
    if (version !== managedExtensionVersion) throw new Error(`Studio’s browser loaded extension ${version || 'of unknown version'}, expected ${managedExtensionVersion}.`);
    // Paired like your Chrome's copy, and asked to look for work now instead of at its first 30-second mark.
    await worker.evaluate(async (token: string) => { await chrome.storage.local.set({token}); chrome.alarms.create('auto', {when: Date.now() + 500, periodInMinutes: 0.5}); }, extensionToken());
  } catch (e) { await closeWithin(c); throw e; }
  ctx = c; Object.assign(state, {up: true, since: Date.now(), lastError: '', extensionVersion: managedExtensionVersion});
}
// Closing waits at most 10 s: a browser that doesn't answer is not waited on forever.
const closeWithin = (c: Context) => Promise.race([c.close().catch(() => {}), new Promise(r => setTimeout(r, 10000).unref())]);
export async function stopRunner() { const c = ctx; ctx = null; state.up = false; state.extensionVersion = null; idleSince = 0; if (c) await closeWithin(c); }

// Called every 20 seconds: start the browser when a job is due, close it when the queue has been quiet.
export async function runnerTick(store: Store, port: number, base = resolve('data/runner'), now = Date.now()) {
  const on = autoRunner(store) === 'studio' && autoMode(store) !== 'off';
  const due = on && !!store.db.prepare("SELECT 1 FROM auto_apply WHERE (state='scheduled' AND due_at<=?) OR state='running'").get(now);
  if (due) {
    idleSince = 0;
    if (!ctx) await (starting ||= start(port, base, autoRunnerWindow(store)).catch(e => { state.lastError = String((e as Error).message).split('\n')[0]; }).finally(() => { starting = null; }));
  } else if (ctx) { idleSince ||= now; if (!on || now - idleSince > IDLE) await stopRunner(); }
}

// A run's own page among several (phase 8: up to 3 run at once, never two for one employer): the page on the job's
// site, else the only page open when nothing else runs here. Never for a run in your Chrome, and never a page another run
// is on (a run ending in your Chrome closed the one page open here, and four applications lost their tab).
const hostOf = (u: string) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; } };
export function ownPage(store: Store, jobId: string, open: string[]): string | null {
  if (latestRun(store, jobId)?.browser === 'chrome') return null;
  const others = store.db.prepare("SELECT job_id FROM auto_runs WHERE ended_at IS NULL AND browser='studio' AND job_id<>?").pluck().all(jobId) as string[];
  const keyOf = (id: string) => runKey(autoTarget(store, id).url || ''), theirs = new Set(others.map(keyOf)), pages = open.filter(u => !theirs.has(runKey(u)));
  if (!others.length && pages.length <= 1) return pages[0] ?? null;
  // The employer's own board first (two Greenhouse employers share one host), then its host, then its domain.
  const url = autoTarget(store, jobId).url || '', key = runKey(url), site = hostOf(url), base = site.split('.').slice(-2).join('.');
  return pages.find(u => runKey(u) === key) ?? pages.find(u => hostOf(u) === site) ?? pages.find(u => base && hostOf(u).endsWith(base)) ?? null;
}
const tabOfRun = new Map<string, import('playwright').Page>(); // by job, as last seen: the run page may close first
// Its exact tab first (7.7): the run page's own address names the tab it works in, and Chrome says where that tab is. Told
// apart by address only when no other open page has the same one; else, and once the run page is gone, as above.
export async function exactTab(c: Context, jobId: string) {
  const pages = c.pages().filter(p => /^https?:/.test(p.url()));
  const runPage = c.pages().map(p => p.url()).find(u => /^chrome-extension:.*\/sidepanel\.html\?/.test(u) && new URL(u).searchParams.get('auto') === jobId);
  const tab = Number(runPage && new URL(runPage).searchParams.get('tab')), worker = c.serviceWorkers().find(w => w.url().endsWith('/background.js'));
  const at = tab && worker ? await worker.evaluate((id: number) => chrome.tabs.get(id).then((t: any) => t.url, () => null), tab).catch(() => null) : null;
  const exact = at ? pages.filter(p => p.url() === at) : []; if (exact.length === 1) { tabOfRun.set(jobId, exact[0]); return exact[0]; }
  const seen = tabOfRun.get(jobId); return seen && pages.includes(seen) ? seen : null;
}
async function pageOf(jobId: string, store?: Store) {
  const exact = ctx && await exactTab(ctx, jobId); if (exact) return exact;
  const pages = ctx ? ctx.pages().filter(p => /^https?:/.test(p.url())) : [];
  if (!store) return pages.at(-1) || null;
  const url = ownPage(store, jobId, pages.map(p => p.url())); return url === null ? null : pages.find(p => p.url() === url) || null;
}
// A picture with the fields and your own details covered. If they can't be covered, there is no picture.
export async function coveredShot(p: import('playwright').Page, path: string, profile: any = answerProfile()) {
  const mine = [profile?.name?.full, profile?.name?.first, profile?.name?.last, profile?.name?.preferred, profile?.contact?.email, profile?.contact?.phone, profile?.location?.street].filter((v: unknown): v is string => typeof v === 'string' && v.trim().length > 1);
  const mask = p.frames().flatMap(f => [f.locator('input, textarea, select, [contenteditable="true"], [role="combobox"], [aria-haspopup="listbox"], [class*="singleValue" i], [class*="multiValue" i], [class*="single-value" i], [class*="multi-value" i]'), ...mine.map(v => f.getByText(v))]);
  mkdirSync(dirname(path), {recursive: true});
  await p.screenshot({path, fullPage: true, mask, maskColor: '#b9beb4', timeout: 10000});
}
// A run reported (filled and stopped, left for you, or submitted): keep what its page looked like, then close that page.
async function afterRun(c: Change, store?: Store) {
  // Each step of a run: the screenshot follows the page, so the job page shows where it is now.
  if (c.kind === 'auto_step' && c.jobId && ctx) { const p = await pageOf(c.jobId, store), file = shotFile(c.jobId);
    if (p) { mkdirSync(dirname(file), {recursive: true}); await p.screenshot({path: file}).catch(() => {}); } return; }
  // After Submit (2.4): what the page said, with every field and your own details covered. The page stays open: a code or
  // a check may still wait on it.
  if (c.kind === 'auto_sent' && c.jobId && ctx) { const p = await pageOf(c.jobId, store); if (p) await coveredShot(p, shotFile(c.jobId)).catch(() => {}); return; }
  if (c.kind !== 'auto_apply' || !c.jobId || !ctx) return;
  if (store) { const run = latestRun(store, c.jobId); if (run && (run.browser === 'chrome' || !run.ended_at)) return; } // scheduled, or started: nothing to close
  state.lastRun = Date.now();
  const p = await pageOf(c.jobId, store), file = shotFile(c.jobId);
  mkdirSync(dirname(file), {recursive: true});
  if (p) { await p.screenshot({path: file, fullPage: true}).catch(() => {}); await p.close().catch(() => {}); }
  tabOfRun.delete(c.jobId);
  // Nothing else running: close whatever is left (a sign-in tab, a page the run opened), as before.
  if (store && !store.db.prepare("SELECT 1 FROM auto_apply WHERE state='running'").get()) for (const q of ctx.pages().filter(x => /^https?:/.test(x.url()))) await q.close().catch(() => {});
}

export function startRunner(store: Store, port: number) {
  closeOpenRuns(store); // only the real server starts this (main.ts), so a script or a test can't end live runs
  const onChange = (c: Change) => void afterRun(c, store);
  live.on('change', onChange);
  const timer = setInterval(() => void runnerTick(store, port).catch(() => {}), 20000); timer.unref();
  return async () => { clearInterval(timer); live.off('change', onChange); await stopRunner(); };
}
// For a test: react to reports without the 20-second timer.
export function watchRuns(store?: Store) { const onChange = (c: Change) => void afterRun(c, store); live.on('change', onChange); return () => live.off('change', onChange); }

export function runnerRoutes(app: FastifyInstance, store: Store) {
  app.get('/api/v1/auto/runner', async () => ({where: autoRunner(store), window: autoRunnerWindow(store), ...state}));
  app.get('/api/v1/jobs/:id/auto/shot', async (req, reply) => {
    const file = shotFile((req.params as any).id);
    return existsSync(file) ? reply.type('image/png').send(readFileSync(file)) : reply.code(404).send({error: 'No screenshot yet.'});
  });
}

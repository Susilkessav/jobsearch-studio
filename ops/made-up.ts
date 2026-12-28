// A made-up Studio the size of a real one, for checks that look at the whole dashboard: tests/integration/
// whole-dashboard.test.ts and `npm run pages`. A real server and database, invented jobs and people, a fixed date, no
// Keychain, no internet and nothing of yours, so every run and every Mac gives the same pages.
import {mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {delimiter, join, resolve} from 'node:path';
import {mock} from 'node:test';
import {chromium, type Page} from 'playwright';
import {id} from '../apps/server/src/db.ts';

const DAY = 86400000;
export const NOW = Date.parse('2026-12-15T15:00:00-05:00'); // a Tuesday afternoon
const JD = 'We build data pipelines in Python and SQL. You will own ETL jobs and dashboards. New graduates welcome. We sponsor visas.';
const CITIES = ['Austin, TX', 'New York, NY', 'Seattle, WA', 'Boston, MA'];
// The smallest valid PDF: one blank page.
const PDF = '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj 3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF';
const NAMES = ['Ada', 'Ben', 'Cora', 'Dev', 'Eli', 'Fay', 'Gus', 'Hana'];
// How many jobs of each kind. The odd ones out (already sent, taken down) are what the screens disagreed on.
const MIX = {submitted: 420, interviewing: 8, closed: 90, resume: 70, needs: 80, ready: 60, readyGone: 25, preparing: 20, resumeTwin: 6, needsTwin: 7, readyTwin: 5, yourself: 4, decide: 420, skipped: 60};
export type Kind = keyof typeof MIX;

export async function openMadeUp(opts: {scale?: number} = {}) {
  // The pages come from the built dashboard: one older than its source would check yesterday's screens.
  const built = statSync('apps/web/dist/index.html', {throwIfNoEntry: false})?.mtimeMs || 0;
  if (readdirSync('apps/web/src').some(f => statSync(join('apps/web/src', f)).mtimeMs > built)) throw new Error('The dashboard was changed since it was built. Run: npm run build');
  // Same day, zone and settings everywhere; restored by close().
  const env = {...process.env}, realFetch = globalThis.fetch, bin = mkdtempSync(join(tmpdir(), 'made-up-bin-'));
  writeFileSync(join(bin, 'security'), '#!/bin/sh\nexit 44\n', {mode: 0o755}); // "no such item": Studio sees an empty Keychain
  Object.assign(process.env, {TZ: 'America/New_York', PATH: bin + delimiter + process.env.PATH, STUDIO_PROFILE: resolve('tests/fixtures/answers/profile.json'), OLLAMA_URL: 'http://127.0.0.1:9'});
  globalThis.fetch = async () => { throw new Error('The made-up Studio has no internet.'); };
  mock.timers.enable({apis: ['Date'], now: NOW});
  const {database} = await import('../apps/server/src/db.ts'), {Store} = await import('../apps/server/src/store.ts');
  const {Worker} = await import('../apps/server/src/worker.ts'), {createApp} = await import('../apps/server/src/api.ts');
  const db = database(':memory:'), store = new Store(db), worker = new Worker(store), dir = `data/made-up-${process.pid}`;
  mkdirSync(dir, {recursive: true}); writeFileSync(join(dir, 'main.tex'), '\\documentclass{article}\\begin{document}Made up\\end{document}'); writeFileSync(join(dir, 'main.pdf'), PDF);

  const event = (job: string, kind: string, ago: number, details: unknown = {}) =>
    db.prepare('INSERT INTO job_events VALUES (?,?,?,?,?,?)').run(id(), job, `${job}:${kind}:${id()}`, kind, JSON.stringify(details), NOW - ago);
  const queue = (job: string, state: string, reason: string | null, ago: number) =>
    db.prepare('INSERT INTO auto_apply (job_id,verdict,state,reason,created_at,updated_at) VALUES (?,?,?,?,?,?)').run(job, 'APPLY', state, reason, NOW - ago, NOW - ago);
  const approve = (job: string, ago: number) => {
    db.prepare(`INSERT INTO artifacts (id,job_id,pdf_sha256,tex_sha256,facts_sha256,author,gates_json,path,approved_at,created_at)
      VALUES (?,?,?,'t','f','manual','{}','artifacts/made-up/',?,?)`).run(id(), job, id(), NOW - ago, NOW - ago);
    event(job, 'resume_linked', ago);
  };
  const jobs: Record<string, string[]> = {};
  let n = 0;
  const add = async (company: string, city = CITIES[n % 4]) => {
    mock.timers.setTime(NOW - DAY - (2000 - n) * 60000); // each found a minute apart: ties would be listed in any order
    store.enqueue('import', 'simplify', `made-up-${n++}`, {title: 'Junior Data Engineer', company, location: city, text: JD});
    const t = store.claim('made-up')!; await worker.run(t);
    return (db.prepare('SELECT id FROM jobs ORDER BY rowid DESC LIMIT 1').get() as {id: string}).id;
  };
  const people = db.prepare(`INSERT INTO contacts (id,company_key,company_name,name,role,relationship,source,job_id,created_at) VALUES (?,?,?,?,'Recruiter','recruiter','user',?,?)`);
  const wrote = db.prepare("INSERT INTO messages (id,job_id,contact_id,channel,direction,state,body,created_at,sent_at) VALUES (?,?,?,'linkedin','out','sent','Hello',?,?)");
  const remind = db.prepare("INSERT INTO followups (id,job_id,contact_id,message_id,kind,note,due_at,state,closed_reason,created_at) VALUES (?,?,?,?,'message','Follow up',?,?,?,?)");
  // A person written to 12 days ago about a job. The reminder is due, or was closed because the posting went.
  const person = (job: string, company: string, k: number, reminder: 'pending' | 'cancelled') => {
    const c = id(), m = id(), at = NOW - 12 * DAY;
    people.run(c, company.toLowerCase().replace(/[^a-z0-9]/g, ''), company, `${NAMES[k % 8]} Sample${k}`, job, at); wrote.run(m, job, c, at, at);
    remind.run(id(), job, c, m, NOW - 5 * DAY, reminder, reminder === 'cancelled' ? 'posting_closed' : null, at);
  };
  for (const [kind, size] of Object.entries(MIX) as [Kind, number][]) {
    jobs[kind] = [];
    for (let k = 0, many = Math.max(4, Math.round(size * (opts.scale ?? 1))); k < many; k++) {
      // "Already sent": the same role at an employer you applied to, in another city.
      const twin = kind.endsWith('Twin'), offset = kind === 'needsTwin' ? 10 : kind === 'readyTwin' ? 20 : 0;
      const company = twin ? `Submitted Works ${offset + k}` : `${kind[0].toUpperCase()}${kind.slice(1)} Works ${k}`;
      const job = await add(company, twin ? 'Denver, CO' : undefined), ago = (1 + k % 40) * DAY;
      jobs[kind].push(job); if (kind !== 'decide') event(job, 'triage', ago + DAY, {verdict: kind === 'skipped' ? 'SKIP' : 'APPLY', fit: 70});
      const base = kind.replace(/Twin|Gone/, '');
      if (base === 'resume') event(job, 'resume_drafted', ago, {dir, ok: true, fails: [], warnings: [], lead: 'data', roleType: 'data', pages: 1, pageFill: 95, attempts: 1, polish: {tried: 0, accepted: 0, ms: 0, skipped: null}, mode: 'truthful', claimIds: []});
      if (base === 'needs') { approve(job, ago); queue(job, 'left_for_you', '2 required questions unanswered', ago); }
      if (['ready', 'submitted', 'interviewing', 'closed'].includes(base)) approve(job, ago);
      if (kind === 'readyGone') { db.prepare("UPDATE assessments SET details_json=json_set(details_json,'$.availability','not_listed') WHERE job_id=?").run(job); event(job, 'not_listed', DAY); }
      if (kind === 'preparing') event(job, 'prepare_queued', ago);
      if (kind === 'yourself') { approve(job, ago); queue(job, 'left_for_you', 'Apply yourself: only a LinkedIn link', ago); }
      if (['submitted', 'interviewing', 'closed'].includes(kind)) event(job, 'submitted', ago);
      if (kind === 'interviewing') event(job, 'status', ago - 1, {status: 'interviewing'});
      if (kind === 'closed') event(job, 'status', ago - 1, {status: 'rejected'});
      if (kind === 'submitted' && k < 400 * (opts.scale ?? 1)) person(job, company, k, k % 4 ? 'cancelled' : 'pending');
    }
  }
  mock.timers.setTime(NOW);
  const app = await createApp(store, undefined), base = await app.listen({host: '127.0.0.1', port: 0}), 
    // Full Chromium, as Studio's own browser: the headless shell crashes on the interview step's date field.
    browser = await chromium.launch({channel: 'chromium'});
  const context = await browser.newContext({timezoneId: 'America/New_York', locale: 'en-US', viewport: {width: 1280, height: 900}, reducedMotion: 'reduce'});
  const errors: string[] = [];
  return {db, store, app, base, jobs, errors,
    async page() {
      const page = await context.newPage(); await page.clock.setFixedTime(NOW);
      page.on('pageerror', e => errors.push(`${new URL(page.url()).hash}: ${e.message}`)); return page;
    },
    async close() {
      await browser.close(); await app.close(); db.close(); mock.timers.reset(); globalThis.fetch = realFetch;
      for (const k of Object.keys(process.env)) if (!(k in env)) delete process.env[k]; Object.assign(process.env, env);
      for (const d of [dir, bin]) rmSync(d, {recursive: true, force: true});
    }};
}
export type MadeUp = Awaited<ReturnType<typeof openMadeUp>>;

// Every address the dashboard answers to, old ones included, and the words that show it opened. A job's sections too.
export const PAGES: [address: string, shows: string][] = [
  ['today', 'Today'], ...['previous', 'check', 'replies', 'emails', 'submit', 'questions', 'resumes', 'finish', 'followups', 'quiet'].map((s): [string, string] => [`today/${s}`, 'Today']), ['inbox', 'To decide'], ['deck', 'To decide'], ['all', 'All jobs'], ['targets', 'Companies to follow'], ['posts', 'Hiring posts'],
  ...['needs', 'questions', 'resume', 'ready', 'preparing', 'yourself', 'submitted', 'interviewing', 'closed', 'twin'].map((t): [string, string] => [`applications/${t}`, 'Pipeline']),
  ['people', 'People'], ...['resume', 'facts', 'stronger', 'profile', 'sensitive', 'jobs', 'look'].map((t): [string, string] => [`setup/${t}`, 'Setup']), ['startups', 'Startups'], ['startups/outbox', 'Startups'], ['startups/yc-roles', 'Startups'], ['answers', ''], ['rules', ''], ['outreach', ''], ['sources', ''], ['settings', ''], ['insights', ''], ['activity', 'Activity'],
  ['saved', 'To decide'], ['tasks', 'Activity'], ['auto', 'Pipeline'], ['resumes', 'Pipeline']];
export const JOB_SECTIONS = ['fit', 'resume', 'cover', 'answers', 'packet', 'people', 'tracking', 'interview'];

// Ready when nothing says it is still loading, in any screen's words, and the page has stopped changing (Studio's live
// connection never goes quiet). Read too early on a busy Mac, the Deck ("Dealing five jobs…") had no cards.
const settled = (page: Page) => page.waitForFunction(() => { const w = window as any, t = document.body?.innerText || 'Loading', /* no page yet */ s = `${t.length}:${document.querySelectorAll('*').length}`;
  w.__same = s === w.__last && !/\bLoading\b|Working out|Dealing five|Opening the|Reading (?:the posting|what it)|Checking (?:where|this resume)|Finding records|Building the packet/.test(t) ? (w.__same || 0) + 1 : 0; w.__last = s; return w.__same >= 3; }, null, {polling: 100, timeout: 20000});
export async function goTo(page: Page, base: string, address: string) {
  await page.goto('about:blank'); await page.goto(`${base}/#${address}`);
  await page.locator('.page-title').waitFor({state: 'attached'});
  await settled(page);
}

// The name of every control on the page, folds opened, with the made-up jobs, people, numbers and dates left out: what
// you can press, type in or open. A control that disappears from a page shows up as a missing line.
export async function controls(page: Page, scope = 'body'): Promise<string[]> {
  for (let i = 0; i < 4; i++) { // a fold can hold another
    const opened = await page.evaluate(s => { const d = [...document.querySelectorAll<HTMLDetailsElement>(`${s} details:not([open])`)]; d.forEach(x => { x.open = true; }); return d.length; }, scope);
    if (!opened) break;
    await settled(page);
  }
  const raw = await page.evaluate(s => [...document.querySelectorAll<HTMLElement>(`${s} :is(button,a[href],input,select,textarea,summary,[role=tab],[contenteditable=true])`)]
    .filter(e => e.getClientRects().length).map(e => {
      const f = e as HTMLInputElement, by = e.getAttribute('aria-labelledby');
      // LinkedIn searches are named after the employers and schools in your facts: none of those is kept.
      if (/linkedin\.com\//.test((e as HTMLAnchorElement).href || '')) return 'a | <LinkedIn search>';
      const name = e.getAttribute('aria-label') || (by && document.getElementById(by)?.innerText) || (['INPUT', 'SELECT', 'TEXTAREA'].includes(e.tagName)
        ? [...(f.labels?.[0]?.childNodes || [])].filter(n => n.nodeType === 3).map(n => n.textContent).join(' ').trim() || f.labels?.[0]?.innerText.split('\n')[0] || f.placeholder || f.name : e.innerText) || e.title || '';
      return `${e.tagName === 'INPUT' ? f.type : e.getAttribute('role') === 'tab' ? 'tab' : e.tagName.toLowerCase()} | ${name}`; }), scope);
  const plain = (t: string) => t.replace(/\s+/g, ' ').replace(/\b\w+ Works \d+\b/g, '<company>').replace(/\b\w+ Sample\d+\b/g, '<person>')
    .replace(/Junior Data Engineer/g, '<job>').replace(/(<company>|<job>|<person>).*$/, '$1').replace(/\d[\d,.:/]*/g, '#').trim().slice(0, 90);
  return [...new Set(raw.map(plain))].sort();
}

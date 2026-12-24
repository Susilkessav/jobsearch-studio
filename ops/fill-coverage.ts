// How far Fill gets on your real open jobs, live ("autofill working on all the job posting pages").
// Each job's posting is opened headless, its form reached the way Fill would (Ashby's Application tab, Lever's /apply,
// an "Apply" on a posting page, Fill's own step), every frame scanned by the extension's own filler.js, and the fields answered
// by today's rules on a copy of the database. Nothing is typed, clicked to submit or sent: pages are only opened.
//
//   npm run fill-coverage                 APPLY jobs
//   npm run fill-coverage -- --all        every open triaged job
//   npm run fill-coverage -- --json out   also write each job's result as JSON
//   npm run fill-coverage -- --urls file  any application pages, one link per line (other sites than your jobs')
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import Database from 'better-sqlite3';
import {chromium, type Frame, type Page} from 'playwright';
import {database} from '../apps/server/src/db.ts';
import {Store} from '../apps/server/src/store.ts';
import {resolve as answer} from '../apps/server/src/answers.ts';
import {platformOf} from '../apps/server/src/form-samples.ts';

export type Coverage = {job: string; url: string; platform: string; outcome: string; formUrl?: string; fields: number; fill: number; requiredOpen: string[]; labels?: string[]; unread?: number};

// Where the form is, from the posting's link, as Fill's own steps reach it.
export function formUrl(url: string) {
  const u = new URL(url);
  if (u.hostname === 'jobs.ashbyhq.com' && u.pathname.split('/').filter(Boolean).length === 2) u.pathname += '/application';
  if (u.hostname === 'jobs.lever.co' && u.pathname.split('/').filter(Boolean).length === 2) u.pathname += '/apply';
  return u.href;
}

async function scanFrames(page: Page, filler: string) {
  const out: {frame: Frame; scan: any; state: any}[] = [];
  for (const frame of page.frames()) {
    try {
      await frame.evaluate(filler);
      out.push({frame, scan: await frame.evaluate('studioScan()'), state: await frame.evaluate('globalThis.studioState?.()')});
    } catch { /* a frame that went away or refuses scripts */ }
  }
  return out;
}

export async function coverage(store: Store, jobs: {id: string; url: string}[], log = (_: string) => {}) {
  const filler = readFileSync('extension/filler.js', 'utf8'), out: Coverage[] = [];
  const browser = await chromium.launch();
  try {
    for (const j of jobs) {
      const r: Coverage = {job: j.id, url: j.url, platform: 'none', outcome: '', fields: 0, fill: 0, requiredOpen: []};
      out.push(r);
      let host = ''; try { host = new URL(j.url).hostname; } catch { r.outcome = 'no link'; continue; }
      r.platform = platformOf(host);
      if (/(^|\.)linkedin\.com$/.test(host)) { r.outcome = 'job-board ad: employer form unknown'; continue; }
      const context = await browser.newContext({bypassCSP: true}), page = await context.newPage();
      try {
        await page.goto(formUrl(j.url), {waitUntil: 'domcontentloaded', timeout: 30000}); await page.waitForTimeout(5000);
        let frames = await scanFrames(page, filler);
        let best = frames.filter(f => f.scan?.ok && f.scan.fields.length).sort((a, b) => b.scan.score - a.scan.score)[0];
        // A posting page whose form is one Apply away: Fill's own step (studioOpenApplication), as the side panel does.
        if (!best && frames.some(f => f.state?.state === 'job_page')) {
          await page.evaluate('studioOpenApplication()').catch(() => null); // a link that opens the form's page ends the script
          await page.waitForLoadState('domcontentloaded').catch(() => null); await page.waitForTimeout(5000);
          frames = await scanFrames(page, filler);
          best = frames.filter(f => f.scan?.ok && f.scan.fields.length).sort((a, b) => b.scan.score - a.scan.score)[0];
          r.outcome = best ? 'form after Apply' : 'Apply pressed, no form';
        }
        if (!best) {
          const state = frames.map(f => f.state?.state).find(s => s && s !== 'unknown');
          r.outcome ||= state === 'closed' ? 'closed' : state === 'captcha' ? 'captcha' : /sign.?in|log.?in|create.{0,10}account/i.test(await page.title() + await page.evaluate(() => document.body.innerText.slice(0, 3000))) ? 'sign-in wall' : 'no form found';
          r.formUrl = page.url(); continue;
        }
        r.outcome ||= 'form found'; r.formUrl = best.frame.url();
        const fields = best.scan.fields.filter((f: any) => f.type !== 'file' && !f.pageOnly);
        const rows = answer(store, fields.map((f: any) => ({id: f.id, label: f.label, type: f.type, required: f.required, options: f.options})), {company: (store.job(j.id) as any)?.company});
        r.labels = fields.map((f: any) => `${f.label}${f.required ? ' *' : ''} [${f.type}]`);
        // Boxes on the form Fill read no question for (skipped), or named only by an id-like string.
        r.unread = await best.frame.evaluate(`(() => { const s = studioFields(); return s.form ? [...s.form.querySelectorAll('input:not([type=hidden]):not([type=file]):not([type=submit]):not([type=button]):not([type=checkbox]):not([type=radio]), textarea')].filter(e => studioVisible(e)).length : 0 })()`).catch(() => 0) as number;
        r.unread = Math.max(0, r.unread - fields.filter((f: any) => f.type !== 'checkbox' && f.type !== 'radio' && f.type !== 'select' && f.type !== 'multiselect').length) + fields.filter((f: any) => !/\s/.test(f.label) && /[\d_]|^[a-z]+[A-Z]/.test(f.label)).length;
        r.fields = fields.length; r.fill = rows.filter(x => x.status === 'fill').length;
        r.requiredOpen = rows.filter(x => x.required && x.status !== 'fill').map(x => `${x.label.slice(0, 80)} [${x.status}${x.sensitive ? ', sensitive' : ''}]`);
      } catch (e) { r.outcome = `error: ${String((e as Error).message).split('\n')[0].slice(0, 80)}`; }
      finally { await context.close(); log(`${r.outcome.padEnd(36)} ${r.fill}/${r.fields}${r.unread ? ` unread ${r.unread}` : ''}  ${j.url.slice(0, 90)}`); }
    }
  } finally { await browser.close(); }
  return out;
}

async function main() {
  const tmp = mkdtempSync(join(tmpdir(), 'fill-coverage-')), copy = join(tmp, 'copy.sqlite');
  const live = new Database(resolve(process.env.DISCOVERY_DB || 'data/discovery.sqlite'), {readonly: true, fileMustExist: true});
  await live.backup(copy); live.close();
  const db = database(copy), store = new Store(db), all = process.argv.includes('--all');
  try {
    const verdict = (id: string) => (db.prepare("SELECT json_extract(details_json,'$.verdict') v FROM job_events WHERE job_id=? AND kind='triage' ORDER BY created_at DESC LIMIT 1").get(id) as any)?.v || '';
    const u = process.argv.indexOf('--urls');
    const jobs = u > 0 ? readFileSync(process.argv[u + 1], 'utf8').split('\n').map(x => x.trim()).filter(Boolean).map(url => ({id: url, url})) : (store.jobs() as any[]).filter(j => j.userState !== 'dismissed' && !db.prepare("SELECT 1 FROM job_events WHERE job_id=? AND kind='submitted'").get(j.id))
      .filter(j => all ? verdict(j.id) : /^APPLY/.test(verdict(j.id))).map(j => ({id: j.id, url: j.url || ''}));
    if (u > 0) console.log(`${jobs.length} pages`);
    const res = await coverage(store, jobs, console.log);
    if (u > 0) for (const x of res) if (x.labels) console.log(`\n${x.url}\n  ${x.labels.join('\n  ')}${x.unread ? `\n  UNREAD: ${x.unread}` : ''}`);
    const by = new Map<string, Coverage[]>(); for (const x of res) by.set(x.outcome.replace(/^error.*/, 'error'), [...(by.get(x.outcome.replace(/^error.*/, 'error')) || []), x]);
    console.log(`\n${res.length} jobs`); for (const [o, xs] of [...by].sort((a, b) => b[1].length - a[1].length)) console.log(`${String(xs.length).padStart(4)}  ${o}`);
    const found = res.filter(x => x.fields), q = found.reduce((n, x) => n + x.fields, 0), f = found.reduce((n, x) => n + x.fill, 0);
    console.log(`\nForms found: ${found.length}; questions answered now: ${f} of ${q} (${Math.round(100 * f / Math.max(1, q))}%)`);
    const i = process.argv.indexOf('--json'); if (i > 0 && process.argv[i + 1]) writeFileSync(process.argv[i + 1], JSON.stringify(res, null, 1));
  } finally { db.close(); rmSync(tmp, {recursive: true, force: true}); }
}
if (import.meta.url === pathToFileURL(process.argv[1] || '').href) void main();

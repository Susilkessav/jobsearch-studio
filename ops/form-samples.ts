// Score every saved form (data/form-samples/, from "Save this form for testing") by site: does the filler find the
// form, how many questions it reads, and how many today's rules answer without asking you. Runs on a copy of the
// database; nothing is filled, nothing leaves the machine (every request other than the saved page is aborted).
//
//   npm run form-samples            the table by platform
//   npm run form-samples -- --list  also each form's open required questions
import {mkdtempSync, readdirSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import Database from 'better-sqlite3';
import {chromium} from 'playwright';
import {database} from '../apps/server/src/db.ts';
import {Store} from '../apps/server/src/store.ts';
import {resolve as answer} from '../apps/server/src/answers.ts';
import {SAMPLES, platformOf} from '../apps/server/src/form-samples.ts';

export type Score = {file: string; platform: string; host: string; found: boolean; fields: number; required: number; fill: number; requiredOpen: string[]};

// What the filler reads on each saved page: studioScan's result, with nothing else on the page loading. Shared with the
// page snapshots (ops/golden.ts), so the score and the regression test read pages the same way.
export async function scanSamples(dir = SAMPLES(), only?: Set<string>): Promise<{file: string; url: string; scan: any}[]> {
  const files = (() => { try { return readdirSync(dir).filter(f => f.endsWith('.html') && (!only || only.has(f))).sort(); } catch { return []; } })();
  const filler = readFileSync('extension/filler.js', 'utf8'), out: {file: string; url: string; scan: any}[] = [];
  if (!files.length) return out;
  const browser = await chromium.launch();
  try {
    for (const file of files) {
      const html = readFileSync(join(dir, file), 'utf8'), url = /<!-- studio-sample (\S+) -->/.exec(html)?.[1];
      if (!url) continue;
      const context = await browser.newContext({bypassCSP: true}), page = await context.newPage();
      await context.route('**/*', r => r.request().url().split('#')[0] === url ? r.fulfill({contentType: 'text/html; charset=utf-8', body: html}) : r.abort());
      try { await page.goto(url); await page.addScriptTag({content: filler}); out.push({file, url, scan: await page.evaluate(() => (window as any).studioScan())}); }
      finally { await context.close(); }
    }
  } finally { await browser.close(); }
  return out;
}

export async function scoreSamples(store: Store, dir = SAMPLES()): Promise<Score[]> {
  return (await scanSamples(dir)).map(({file, url, scan}) => {
    const host = new URL(url).hostname, fields = (scan?.fields || []).filter((f: any) => f.type !== 'file' && !f.pageOnly);
    const rows = fields.length ? answer(store, fields.map((f: any) => ({id: f.id, label: f.label, type: f.type, required: f.required, options: f.options}))) : [];
    return {file, platform: platformOf(host), host, found: !!scan?.fields?.length, fields: fields.length, required: fields.filter((f: any) => f.required).length,
      fill: rows.filter(r => r.status === 'fill').length, requiredOpen: rows.filter(r => r.required && r.status !== 'fill').map(r => r.label)};
  });
}

async function main() {
  const tmp = mkdtempSync(join(tmpdir(), 'form-samples-')), copy = join(tmp, 'copy.sqlite');
  const live = new Database(resolve(process.env.DISCOVERY_DB || 'data/discovery.sqlite'), {readonly: true, fileMustExist: true});
  await live.backup(copy); live.close();
  const db = database(copy), store = new Store(db);
  try {
    const s = await scoreSamples(store);
    if (!s.length) { console.log(`No saved forms in ${SAMPLES()}. Press "Save this form for testing" in the side panel on an application form.`); return; }
    const by = new Map<string, Score[]>(); for (const x of s) by.set(x.platform, [...(by.get(x.platform) || []), x]);
    const pct = (n: number, of: number) => `${Math.round(100 * n / Math.max(1, of))}%`.padStart(4);
    console.log('platform          forms  form found  questions  answered now  required still open');
    for (const [p, xs] of [...by].sort((a, b) => b[1].length - a[1].length)) {
      const q = xs.reduce((n, x) => n + x.fields, 0), f = xs.reduce((n, x) => n + x.fill, 0), open = xs.reduce((n, x) => n + x.requiredOpen.length, 0);
      console.log(`${p.padEnd(18)}${String(xs.length).padStart(5)}  ${pct(xs.filter(x => x.found).length, xs.length).padStart(10)}  ${String(q).padStart(9)}  ${pct(f, q).padStart(12)}  ${String(open).padStart(19)}`);
    }
    for (const x of s.filter(x => !x.found)) console.log(`\nNo form found: ${x.file} (the filler can't see this site's fields yet)`);
    if (process.argv.includes('--list')) for (const x of s.filter(x => x.requiredOpen.length)) console.log(`\n${x.file}:\n  ${x.requiredOpen.map(l => l.slice(0, 90)).join('\n  ')}`);
  } finally { db.close(); rmSync(tmp, {recursive: true, force: true}); }
}
if (import.meta.url === pathToFileURL(process.argv[1] || '').href) void main();

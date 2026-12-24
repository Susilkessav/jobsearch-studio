// Sponsorship history per employer (backlog item 7): the Labor Department's LCA disclosure file (H-1B, H-1B1, E-3),
// downloaded by you from dol.gov (it refuses scripted downloads), read here once into sponsor_history. An .xlsx is a zip
// of XML; macOS's unzip streams it, so no spreadsheet library and no memory for the whole sheet.
import {spawn, execFileSync} from 'node:child_process';
import type {Store} from './store.ts';
import {companyKey} from './briefs.ts';
import {kbJson} from './studio.ts';

const decode = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, d) => String.fromCharCode(+d)).replace(/&amp;/g, '&');

// Each <si> (shared string) or <row> in turn, read from the zip entry as it streams.
async function each(file: string, entry: string, tag: string, fn: (xml: string) => void) {
  const p = spawn('unzip', ['-p', file, entry]), close = `</${tag}>`; let buf = '';
  p.stdout.setEncoding('utf8');
  for await (const chunk of p.stdout) {
    buf += chunk; let end;
    while ((end = buf.indexOf(close)) >= 0) { const start = buf.lastIndexOf(`<${tag}`, end); fn(buf.slice(start, end + close.length)); buf = buf.slice(end + close.length); }
  }
  await new Promise(r => p.on('close', r));
}

// The columns used; the file has about 100 more.
const USED = new Set(['EMPLOYER_NAME', 'CASE_STATUS', 'DECISION_DATE', 'RECEIVED_DATE', 'JOB_TITLE', 'SOC_TITLE', 'WAGE_RATE_OF_PAY_FROM', 'WAGE_UNIT_OF_PAY', 'WORKSITE_STATE', 'VISA_CLASS']);
export type RowReader = (file: string, fn: (row: Record<string, string>) => void) => Promise<void>;
// Each row of the first sheet, as {HEADER: value} for the used columns, handed over as it streams (row 1 is the header).
export const readLca: RowReader = async (file, fn) => {
  const entries = execFileSync('unzip', ['-Z1', file], {encoding: 'utf8', maxBuffer: 1 << 20}).split('\n');
  const sheet = entries.filter(e => /^xl\/worksheets\/sheet\d+\.xml$/.test(e)).sort()[0];
  if (!sheet) throw new Error('No worksheet in this file. Is it the LCA disclosure .xlsx?');
  const shared: string[] = [];
  if (entries.includes('xl/sharedStrings.xml')) await each(file, 'xl/sharedStrings.xml', 'si', si => shared.push(decode([...si.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map(m => m[1]).join(''))));
  let header: Record<string, string> | null = null;
  const cell = /<c r="([A-Z]+)\d+"([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
  await each(file, sheet, 'row', xml => {
    const row: Record<string, string> = {};
    for (const m of xml.matchAll(cell)) {
      const t = /t="(\w+)"/.exec(m[2])?.[1], inner = m[3] || '';
      row[m[1]] = t === 's' ? shared[+(/<v>([^<]*)<\/v>/.exec(inner)?.[1] ?? -1)] ?? '' : t === 'inlineStr' ? decode([...inner.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map(x => x[1]).join('')) : decode(/<v>([^<]*)<\/v>/.exec(inner)?.[1] || '');
    }
    if (!header) { header = Object.fromEntries(Object.entries(row).map(([c, v]) => [c, v.trim().toUpperCase()]).filter(([, h]) => USED.has(h))); return; }
    fn(Object.fromEntries(Object.entries(row).filter(([c]) => header![c]).map(([c, v]) => [header![c], v])));
  });
};

// A wage as a yearly amount ("$58.50" an hour is 121,680 a year).
const PER_YEAR: Record<string, number> = {year: 1, month: 12, 'bi-weekly': 26, week: 52, hour: 2080};
export const yearly = (rate: string, unit: string) => { const n = Number(String(rate).replace(/[$,\s]/g, '')); const k = PER_YEAR[String(unit).trim().toLowerCase()]; return n > 0 && k ? Math.round(n * k) : null; };
const median = (xs: number[]) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; };

// The fiscal year a decision falls in (starts the next one). The real file stores dates as Excel day numbers
// (46204 is 2026-07-01), which new Date() would read as the year 46204: numbers are converted first.
export const fiscal = (d: string): number | null => {
  const s = String(d).trim(), n = Number(s);
  const t = /^\d+(\.\d+)?$/.test(s) ? (n > 20000 && n < 80000 ? new Date(Date.UTC(1899, 11, 30) + Math.floor(n) * 86400000) : null) : new Date(s);
  if (!t || isNaN(+t)) return null;
  const y = t.getUTCMonth() >= 9 ? t.getUTCFullYear() + 1 : t.getUTCFullYear();
  return y > 2000 && y < 2100 ? y : null;
};

export async function importLca(store: Store, file: string, read: RowReader = readLca) {
  type Agg = {name: string; filings: number; certified: number; titles: Map<string, number[]>; states: Map<string, number>};
  const by = new Map<string, Agg>(); let seen = 0, years = new Map<number, number>();
  await read(file, r => {
    const name = (r.EMPLOYER_NAME || '').trim(), fy = fiscal(r.DECISION_DATE || r.RECEIVED_DATE || ''); if (!name || !fy) return;
    seen++; years.set(fy, (years.get(fy) || 0) + 1);
    const key = `${companyKey(name)}|${fy}`; let a = by.get(key);
    if (!a) by.set(key, a = {name, filings: 0, certified: 0, titles: new Map(), states: new Map()});
    a.filings++; if (/^certified/i.test(r.CASE_STATUS || '') && !/withdrawn/i.test(r.CASE_STATUS || '')) a.certified++;
    const title = (r.JOB_TITLE || r.SOC_TITLE || '').trim().replace(/\s+/g, ' ').slice(0, 120), w = yearly(r.WAGE_RATE_OF_PAY_FROM, r.WAGE_UNIT_OF_PAY);
    if (title) { const list = a.titles.get(title) || []; if (w) list.push(w); else list.push(0); a.titles.set(title, list); }
    const st = (r.WORKSITE_STATE || '').trim().toUpperCase(); if (st) a.states.set(st, (a.states.get(st) || 0) + 1);
  });
  // One file is one quarter: its rows are kept apart from other files' and replaced when the same file is loaded again.
  const put = store.db.prepare(`INSERT INTO sponsor_history (employer_key,fiscal_year,employer_name,filings,certified,titles_json,states_json,source,imported_at) VALUES (?,?,?,?,?,?,?,?,?)`);
  const now = Date.now(), source = file.split('/').pop()!;
  store.db.transaction(() => { store.db.prepare('DELETE FROM sponsor_history WHERE source=?').run(source); for (const [k, a] of by) {
    const [key, fy] = k.split('|');
    const titles = [...a.titles].map(([t, ws]) => ({title: t, filings: ws.length, medianWage: median(ws.filter(Boolean))})).sort((x, y) => y.filings - x.filings).slice(0, 40);
    put.run(key, Number(fy), a.name, a.filings, a.certified, JSON.stringify(titles), JSON.stringify(Object.fromEntries([...a.states].sort((x, y) => y[1] - x[1]).slice(0, 10))), source, now);
  } })();
  return {rows: seen, employers: by.size, years: Object.fromEntries(years)};
}

// What the data says about one employer: its own name's key, plus names that start with it ("amazon" also counts
// "amazon com services" and "amazon web services"), latest fiscal year first, and the filings for titles like this job's.
// exact: only the employer's own name (ranking uses it: "Engine" also starts "Engine Room Consulting", and "AI Fund" is
// keyed "fund", which starts five other employers' names).
export function sponsorFor(store: Store, company: string, title = '', exact = false) {
  const key = companyKey(company || ''); if (!key || key.length < 3) return null;
  const rows = (exact ? store.db.prepare('SELECT * FROM sponsor_history WHERE employer_key=? ORDER BY fiscal_year DESC, filings DESC').all(key)
    : store.db.prepare(`SELECT * FROM sponsor_history WHERE employer_key=? OR employer_key LIKE ? ORDER BY fiscal_year DESC, filings DESC`).all(key, `${key} %`)) as any[];
  if (!rows.length) return {found: false as const, company};
  const fy = rows[0].fiscal_year, now = rows.filter(r => r.fiscal_year === fy);
  // The same title in several quarters' files: filings added, the wage of the quarter with the most filings kept.
  const merged = new Map<string, {title: string; filings: number; medianWage: number | null; most: number}>();
  for (const t of now.flatMap(r => JSON.parse(r.titles_json)) as {title: string; filings: number; medianWage: number | null}[]) {
    const m = merged.get(t.title);
    if (!m) merged.set(t.title, {...t, most: t.filings});
    else { m.filings += t.filings; if (t.filings > m.most && t.medianWage) Object.assign(m, {medianWage: t.medianWage, most: t.filings}); }
  }
  const titles = [...merged.values()].map(({most, ...t}) => t);
  const words = new Set((title.toLowerCase().match(/[a-z]{3,}/g) || []).filter(w => !['senior', 'junior', 'lead', 'staff', 'the', 'and', 'for', 'new', 'grad'].includes(w)));
  // "Like this one": at least two of the job title's words in common (one when the title has only one), so "Software
  // Engineer - Backend" doesn't count every engineer.
  const need = Math.min(2, words.size), like = need ? titles.filter(t => [...words].filter(w => t.title.toLowerCase().includes(w)).length >= need) : [];
  return {found: true as const, company, fiscalYear: fy, filings: now.reduce((n, r) => n + r.filings, 0), certified: now.reduce((n, r) => n + r.certified, 0),
    names: [...new Set(now.map(r => r.employer_name))].slice(0, 6), topTitles: titles.sort((a, b) => b.filings - a.filings).slice(0, 5),
    similar: like.length ? {filings: like.reduce((n, t) => n + t.filings, 0), titles: like.slice(0, 5)} : null,
    earlier: rows.filter(r => r.fiscal_year !== fy).reduce((m: Record<number, number>, r) => ({...m, [r.fiscal_year]: (m[r.fiscal_year] || 0) + r.filings}), {})};
}

// Triage's priority: when your profile says you need sponsorship, an employer that files H-1B petitions
// moves up the queue: +10 when it filed for titles like this job's in the latest year, +5 when it filed only for others.
// No filings takes nothing away: startups and small teams often have none yet, and the posting's own words are already
// scored by jd_fit (+8 for "we sponsor"). ponytail: flat points, a ranking input if replies ever say how much it matters.
export function sponsorPoints(store: Store, company: string, title: string) {
  if (!/^yes/i.test(String(kbJson('profile.json').workAuthorization?.sponsorshipNowOrFuture || ''))) return null;
  const s = sponsorFor(store, company, title, true); if (!s?.found) return null;
  return {points: s.similar ? 10 : 5, fiscalYear: s.fiscalYear, filings: s.filings, similar: s.similar?.filings || 0};
}
// "MEDIUM (58/100)" plus points, in jd_fit's bands (70 HIGH, 45 MEDIUM).
export function addPoints(priority: string, points: number) {
  const n = Number(/\((\d+)\/100\)/.exec(priority || '')?.[1]); if (!Number.isFinite(n) || n === 0) return priority;
  const v = Math.min(100, n + points); return `${v >= 70 ? 'HIGH' : v >= 45 ? 'MEDIUM' : 'LOW'} (${v}/100)`;
}

export function sponsorRoutes(app: import('fastify').FastifyInstance, store: Store) {
  app.get('/api/v1/jobs/:id/sponsorship', async req => {
    const j: any = store.job((req.params as any).id); if (!j) throw Object.assign(new Error('Job not found.'), {statusCode: 404});
    // Which quarters are loaded ("FY2026 Q4"), so "no filings" is read as "none in those months", not "never".
    const fy = (store.db.prepare('SELECT max(fiscal_year) fy FROM sponsor_history').get() as any)?.fy;
    const files = (store.db.prepare('SELECT DISTINCT source FROM sponsor_history ORDER BY source').all() as {source: string}[]).map(r => r.source);
    const quarters = files.map(f => /FY(\d{4})_Q(\d)/i.exec(f)).map((m, i) => m ? `FY${m[1]} Q${m[2]}` : files[i]);
    return {loaded: fy ? {fiscalYear: fy, quarters} : null, sponsor: fy ? sponsorFor(store, j.company, j.title) : null, points: fy ? sponsorPoints(store, j.company, j.title)?.points || 0 : 0};
  });
}

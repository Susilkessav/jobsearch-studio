// Recently raised startups from SEC Form D filings (docs/STARTUPS.md phase 7, decision 2). A company that just
// raised is about to hire. EDGAR's free daily index lists each day's filings; each new Form D (not an amendment) is
// read from its own small XML document, and a young US technology company that sold $500k or more becomes a startup
// lead (or an existing lead gains "raised"). Off until you enter a contact address: SEC asks every automated client
// to name one in its User-Agent, and it is sent only to sec.gov. At most 5 requests a second (SEC allows 10); a
// refusal (403, 429, 503) stops the run and pauses the source for a day.
import type {Store} from './store.ts';
import {companyKey} from './briefs.ts';
import {safeFetch} from './fetch.ts';
import {retryAfterMs} from './poll.ts';

const H = 3_600_000, DAY = 24 * H;
export const FORMD = 'formd';
type Get = (url: string, headers: Record<string, string>) => Promise<{body: string}>;
export type FormdSetting = {email?: string; read?: string[]; pausedUntil?: number; progress?: Record<string, string[]>; last?: {at: number; days: string[]; filings: number; leads: number; added: number; missed?: number; error?: string}};

export const formdSetting = (store: Store): FormdSetting => { const r = store.db.prepare('SELECT value_json v FROM app_settings WHERE key=?').get(FORMD) as {v: string} | undefined; return r ? JSON.parse(r.v) : {}; };
export const saveFormd = (store: Store, s: FormdSetting) => store.db.prepare('INSERT INTO app_settings (key,value_json) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json').run(FORMD, JSON.stringify(s));

const ymd = (t: number) => { const d = new Date(t); return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`; };
export const indexUrl = (day: string) => `https://www.sec.gov/Archives/edgar/daily-index/${day.slice(0, 4)}/QTR${Math.ceil(Number(day.slice(4, 6)) / 3)}/form.${day}.idx`;

// form.YYYYMMDD.idx: a header, a dashed line, then fixed columns "Form Type  Company Name  CIK  Date Filed  File Name".
export function formdRows(idx: string) {
  return idx.split('\n').map(l => /^D\s{2,}(.+?)\s{2,}(\d+)\s{2,}(\d{8}|\d{4}-\d{2}-\d{2})\s{2,}(edgar\/data\/\S+\.txt)\s*$/.exec(l)).filter(Boolean)
    .map(m => { const acc = m![4].split('/').pop()!.replace(/\.txt$/, ''); const cik = m![2].replace(/^0+/, '');
      return {company: m![1].trim(), cik, filed: m![3].replace(/-/g, ''), accession: acc,
        xml: `https://www.sec.gov/Archives/edgar/data/${cik}/${acc.replace(/-/g, '')}/primary_doc.xml`,
        page: `https://www.sec.gov/Archives/edgar/data/${cik}/${acc.replace(/-/g, '')}/${acc}-index.htm`}; });
}

const tag = (xml: string, name: string) => new RegExp(`<${name}>([^<]*)</${name}>`).exec(xml)?.[1]?.trim() ?? null;
const unxml = (s: string) => s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'");
const STATES = new Set('AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY'.split(' '));
// Form D's industry groups that are software and data work; funds, real estate, banking and health care are not.
const TECH = new Set(['Computers', 'Other Technology', 'Telecommunications']);

// One Form D: a young US technology company's first filing of a raise of $500k or more, else null with why.
export function readFormd(xml: string, now: number) {
  const name = tag(xml, 'entityName'), state = tag(xml, 'stateOrCountry'), industry = tag(xml, 'industryGroupType');
  const year = Number(/<yearOfInc>[\s\S]*?<value>(\d{4})<\/value>/.exec(xml)?.[1]) || null, recent = /<withinFiveYears>true<\/withinFiveYears>/.test(xml);
  const amount = (name: string) => {
    const value = tag(xml, name);
    return value && /^\d+$/.test(value) && Number.isSafeInteger(Number(value)) ? Number(value) : null;
  };
  const sold = amount('totalAmountSold'), offered = amount('totalOfferingAmount');
  if (!name) return {skip: 'no issuer name'};
  if (tag(xml, 'isAmendment') === 'true') return {skip: 'an amendment'};
  if (!industry || !TECH.has(industry)) return {skip: `industry: ${industry || 'none'}`};
  if (!state || !STATES.has(state)) return {skip: `not in the US (${state || 'no state'})`};
  if (!recent && !(year && new Date(now).getFullYear() - year <= 10)) return {skip: 'incorporated over 10 years ago'};
  if (Math.max(sold ?? 0, offered ?? 0) < 500_000) return {skip: 'under $500k'};
  const people = [...xml.matchAll(/<relatedPersonInfo>([\s\S]*?)<\/relatedPersonInfo>/g)].map(m => ({
    name: [tag(m[1], 'firstName'), tag(m[1], 'lastName')].filter(Boolean).map(x => unxml(x!)).join(' '),
    roles: [...m[1].matchAll(/<relationship>([^<]+)<\/relationship>/g)].map(r => r[1])})).filter(p => p.name);
  return {company: unxml(name).replace(/,?\s+(inc|llc|corp|corporation|co|ltd)\.?$/i, '').trim(), state, city: tag(xml, 'city'), industry,
    year, sold, offered, firstSale: /<dateOfFirstSale>[\s\S]*?<value>([\d-]+)<\/value>/.exec(xml)?.[1] || null,
    officers: people.filter(p => p.roles.some(r => /executive officer/i.test(r))).map(p => p.name).slice(0, 4)};
}
export const money = (n: number) => n >= 1e6 ? `$${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1).replace(/\.0$/, '')}M` : `$${Math.round(n / 1e3)}k`;

export function formdAmounts(amounts: {sold: number | null; offered: number | null}) {
  const format = (n: number | null) => n === null ? 'not stated' : new Intl.NumberFormat('en-US', {
    style: 'currency', currency: 'USD', maximumFractionDigits: 0,
  }).format(n);
  return `amount sold: ${format(amounts.sold)} · amount offered: ${format(amounts.offered)}`;
}

// Reads the last few days' indexes not yet read (an index appears the evening of its day; weekends have none).
export async function importFormd(store: Store, deps: {get?: Get; now?: number; days?: number; max?: number; gapMs?: number} = {}) {
  const s = formdSetting(store), now = deps.now ?? Date.now();
  if (!s.email) return {off: true as const};
  if ((s.pausedUntil || 0) > now) return {paused: true as const};
  // The fetcher's own names, so these replace its defaults (a lowercase 'user-agent' was sent beside its 'User-Agent', merged into one value SEC refused).
  const ua = {'User-Agent': `JobSearchStudio personal job search ${s.email}`, Accept: 'text/plain, application/xml'};
  const get: Get = deps.get ?? ((u, h) => safeFetch(u, undefined, 8 * 1048576, h));
  // 2 a second (at 5 a second SEC slowed down and refused once); SEC allows 10.
  const gap = deps.gapMs ?? 500, wait = () => gap ? new Promise(r => setTimeout(r, gap)) : Promise.resolve();
  const read = new Set(s.read || []);
  // Filings already read on a day not finished yet: a run that stops partway continues there next time (each
  // retry started the day over and hit the same slow filing).
  const progress: Record<string, string[]> = {...(s.progress || {})};
  const days = Array.from({length: deps.days ?? 4}, (_, i) => new Date(now - (i + 1) * DAY))
    .filter(day => day.getDay() !== 0 && day.getDay() !== 6)
    .map(day => ymd(day.getTime())).filter(day => !read.has(day)).reverse();
  const put = store.db.prepare(`INSERT INTO targets (company_key,company,status,note,created_at,updated_at,signal_kind,signal_url,signal_text,signal_at,details_json)
    VALUES (?,?,'researching','',?,?,'launch',?,?,?,?) ON CONFLICT(company_key) DO UPDATE SET details_json=json_patch(coalesce(details_json,'{}'), excluded.details_json)`);
  let filings = 0, leads = 0, added = 0, missed = 0, error: string | undefined;
  // Which daily indexes exist, from SEC's own listing of the quarter: SEC answers a missing file (a weekend, a
  // holiday) with 403 AccessDenied, which read as a refusal and paused Form D, so only listed days are asked for.
  const listings = new Map<string, Set<string>>();
  const listed = async (day: string) => { const dir = indexUrl(day).replace(/[^/]+$/, '');
    if (!listings.has(dir)) { await wait(); const j = JSON.parse((await get(`${dir}index.json`, {...ua, Accept: 'application/json'})).body);
      listings.set(dir, new Set((j?.directory?.item || []).map((x: any) => String(x.name)))); }
    return listings.get(dir)!.has(`form.${day}.idx`); };
  try {
    for (const day of days) {
      if (!await listed(day)) { if (now - Date.parse(`${day.slice(0, 4)}-${day.slice(4, 6)}-${day.slice(6)}T12:00:00`) > 3 * DAY) read.add(day); continue; } // never coming: a holiday
      await wait();
      const idx = await get(indexUrl(day), ua).catch((e: Error) => { if (/404/.test(e.message)) return null; throw e; });
      const done = new Set(progress[day] || []), rows = (idx ? formdRows(idx.body) : []).slice(0, deps.max ?? 300);
      let skipped = 0;
      for (const row of rows) {
        if (done.has(row.accession)) continue;
        filings++; await wait();
        // A slow or broken filing is passed over (one timeout lost the day); a refusal still stops the run.
        const xml = await get(row.xml, ua).catch((e: Error) => { if (/\b(403|429|503)\b/.test(e.message)) throw e; missed++; skipped++; return null; });
        if (!xml) continue;
        done.add(row.accession); progress[day] = [...done];
        const f = readFormd(xml.body, now); if ('skip' in f) continue;
        const key = companyKey(f.company); if (!key) continue; leads++;
        const had = store.db.prepare('SELECT 1 FROM targets WHERE company_key=?').get(key);
        const at = f.firstSale && Date.parse(f.firstSale) <= now ? Date.parse(f.firstSale) : Date.parse(`${row.filed.slice(0, 4)}-${row.filed.slice(4, 6)}-${row.filed.slice(6)}`);
        const text = `${f.company} reported ${formdAmounts(f)} (SEC Form D, filed ${row.filed.slice(0, 4)}-${row.filed.slice(4, 6)}-${row.filed.slice(6)}). ${f.industry}. ${[f.city, f.state].filter(Boolean).join(', ')}.`
          + `${f.year ? ` Incorporated ${f.year}.` : ''}${f.officers.length ? ` Executive officers: ${f.officers.join(', ')}.` : ''}`;
        put.run(key, f.company, now, now, row.page, text, at, JSON.stringify({raised: {amount: f.sold, sold: f.sold, offered: f.offered, at, filing: row.page}, ...(had ? {} : {source: 'formd'})}));
        if (!had) added++;
      }
      // A day is read when at most 1 in 20 of its filings was passed over; the rest are tried again next run.
      if (skipped <= Math.max(1, Math.floor(rows.length / 20))) { read.add(day); delete progress[day]; }
    }
  } catch (e) {
    error = (e as Error).message;
    // A refusal is respected: no more requests today (AGENTS.md: never get around a site's refusal).
    if (/\b(403|429|503)\b/.test(error)) s.pausedUntil = now + Math.max(DAY, retryAfterMs(error, now) ?? 0);
    // A timeout or a dropped connection on a day's index isn't a refusal: what was read is kept, and the next run goes on.
    else if (/timeout|aborted|fetch failed|ECONNRESET|ETIMEDOUT/i.test(error)) error = `stopped early (${error}); continues next run`;
  }
  for (const d of Object.keys(progress)) if (read.has(d)) delete progress[d];
  saveFormd(store, {...s, read: [...read].sort().slice(-30), progress, last: {at: now, days, filings, leads, added, ...(missed ? {missed} : {}), ...(error ? {error} : {})}});
  return {filings, leads, added, error};
}

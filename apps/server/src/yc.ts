// YC's hiring startups (docs/STARTUPS.md phase 6): the public yc-oss list of YC companies YC marks as hiring
// (one static file, about 2.5 MB, refreshed daily by yc-oss; no login, no key), read once a day. Each active one in the
// US or India with 500 people or fewer becomes a startup lead with its YC page as the signal. YC's flag says the
// company intends to hire, not that a role is posted, so its own job board is looked for from its website (30 sites a
// run, newest batches first) and followed when found: its fitting roles then arrive like any board's.
import type {Store} from './store.ts';
import {inYourPlaces} from './store.ts';
import {companyKey} from './briefs.ts';
import {findBoard, followBoard} from './boards.ts';

export const YC_HIRING = 'https://yc-oss.github.io/api/companies/hiring.json';
type Fetch = (url: string) => Promise<{body: string; url: string}>;
type Yc = {name?: string; slug?: string; website?: string; all_locations?: string; regions?: string[]; one_liner?: string; long_description?: string;
  team_size?: number | null; industry?: string; batch?: string; status?: string; isHiring?: boolean; nonprofit?: boolean; url?: string};

// "Winter 2026" → the batch's first month, as a date for the lead's signal (when it became a YC company); a batch
// that hasn't started yet counts from the day Studio first saw it.
const SEASON: Record<string, number> = {winter: 0, spring: 3, summer: 5, fall: 8};
export const batchAt = (batch = '') => { const m = /^(winter|spring|summer|fall)\s+(\d{4})$/i.exec(batch.trim());
  return m ? new Date(Number(m[2]), SEASON[m[1].toLowerCase()], 1).getTime() : null; };

export function ycLeads(list: Yc[]) {
  return list.filter(c => c.isHiring && c.status === 'Active' && !c.nonprofit && c.name && /^https:\/\/www\.ycombinator\.com\/companies\//.test(c.url || '')
    && (c.team_size ?? 0) <= 500 && inYourPlaces({location: [c.all_locations, ...(c.regions || []).filter(r => /united states|india/i.test(r))].filter(Boolean).join('; ')}));
}

export async function importYc(store: Store, fetcher: Fetch, sites = 30, now = Date.now()) {
  const list = JSON.parse((await fetcher(YC_HIRING)).body) as Yc[];
  if (!Array.isArray(list)) throw new Error("YC's hiring list wasn't a list.");
  const leads = ycLeads(list), db = store.db;
  // A lead that already exists (from HN, a post) keeps its signal; it gains YC's details, merged with what's there.
  const put = db.prepare(`INSERT INTO targets (company_key,company,status,note,created_at,updated_at,signal_kind,signal_url,signal_text,signal_at,details_json)
    VALUES (?,?,'researching','',?,?,'hiring',?,?,?,?) ON CONFLICT(company_key) DO UPDATE SET details_json=json_patch(coalesce(details_json,'{}'), excluded.details_json)`);
  let added = 0;
  db.transaction(() => { for (const c of leads) {
    const key = companyKey(c.name!); if (!key) continue;
    const had = db.prepare('SELECT 1 FROM targets WHERE company_key=?').get(key);
    put.run(key, c.name, now, now, c.url, [c.one_liner, c.long_description].filter(Boolean).join('. ').slice(0, 1000) || `${c.name} is hiring.`, Math.min(batchAt(c.batch) ?? now, now),
      JSON.stringify({source: 'yc', batch: c.batch || null, industry: c.industry || null, teamSize: c.team_size ?? null, website: c.website || null, locations: c.all_locations || null}));
    if (!had) added++;
  } })();
  // Boards: newest batches first, each site looked at once (3 pages), the rest on later days.
  const todo = leads.filter(c => /^https?:\/\//.test(c.website || '') && !(db.prepare("SELECT json_extract(details_json,'$.boardCheckedAt') t FROM targets WHERE company_key=?").get(companyKey(c.name!)) as any)?.t)
    .sort((a, b) => (batchAt(b.batch) || 0) - (batchAt(a.batch) || 0)).slice(0, sites);
  let followed = 0;
  for (const c of todo) {
    const f = await findBoard(fetcher, c.website!).catch(() => null);
    if (f && f.ats !== 'workday') try { if (followBoard(store, c.name!, f).added) followed++; } catch {}
    db.prepare("UPDATE targets SET details_json=json_set(coalesce(details_json,'{}'),'$.boardCheckedAt',?) WHERE company_key=?").run(now, companyKey(c.name!));
  }
  return {companies: list.length, leads: leads.length, added, checked: todo.length, followed};
}

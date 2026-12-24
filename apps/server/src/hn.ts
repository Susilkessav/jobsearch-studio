// HN "Who is hiring" (BACKLOG): the monthly thread through HN's free search API. Each comment that hires in the US (or
// remote US) for a role family you target, not only senior, becomes a startup lead (a hiring signal with the comment's
// link), and the company's Greenhouse, Ashby or Lever board is followed when the comment or its site links to one.
import type {Store} from './store.ts';
import {family, plain} from './classify.ts';
import {companyKey} from './briefs.ts';
import {boardOf, findBoard, followBoard} from './boards.ts';

export const HN_SEARCH = 'https://hn.algolia.com/api/v1/search_by_date?tags=story,author_whoishiring&hitsPerPage=10';
export const hnItem = (id: string) => `https://hn.algolia.com/api/v1/items/${id}`;
type Fetch = (url: string) => Promise<{body: string; url: string}>;

export function latestThread(search: any): {id: string; title: string} | null {
  const h = (search?.hits || []).find((x: any) => /^Ask HN: Who is hiring\?/i.test(x.title || ''));
  return h ? {id: String(h.objectID), title: h.title} : null;
}

const US = /\b(US|USA|U\.S\.|United States|remote \(us|us[- ]remote|remote[- ]us|North America|NYC|New York|SF|San Francisco|Bay Area|Boston|Seattle|Austin|Chicago|Los Angeles|Denver|Atlanta|Miami|[A-Z][a-z]+,? (?:CA|NY|MA|WA|TX|IL|CO|GA|FL|NC|VA|PA|OR|UT|AZ|MN|MI|NJ|DC))\b/;
const NOT_FOR_YOU = /\b(citizens? only|citizenship required|(?:no|not|cannot|can't|unable to) (?:offer )?(?:visa )?sponsor|security clearance|clearance required|(?:EU|UK|Europe|Canada)[- ]only)\b/i;
const SENIOR = /\b(senior|sr\.?|staff|principal|lead|manager|director|head of|vp|founding engineer)\b/i;

// One lead per fitting comment: the company, its first line, its text, the role lines that fit, and its links.
export function hnLeads(item: any) {
  const out: {company: string; head: string; text: string; roles: string[]; links: string[]; url: string; at: number}[] = [];
  for (const c of item?.children || []) {
    if (!c?.text || c.parent_id !== item.id && c.parent_id !== Number(item.id)) continue;
    const links = [...String(c.text).matchAll(/href="([^"]+)"/g)].map(m => plain(m[1]));
    const text = plain(String(c.text).replace(/<p>/g, '\n')), head = text.split('\n')[0].slice(0, 400);
    if (!US.test(head) || NOT_FOR_YOU.test(text)) continue;
    // Roles: the first line's segments, and short lines below it (comments often list roles one per line).
    const roles = [...head.split('|'), ...text.split('\n').slice(1).filter(l => l.length < 90)].map(s => s.replace(/^[-*•\s]+/, '').trim())
      .filter(r => r && family(r) !== 'other' && !SENIOR.test(r) && !/\byears?\b/i.test(r));
    const company = head.split('|')[0].replace(/\(.*?\)/g, '').trim().slice(0, 120);
    // A first line that starts with the role ("*Software Engineer — Remote*") names no company.
    if (!roles.length || company.length < 2 || /^[*_]/.test(company) || family(company) !== 'other') continue;
    out.push({company, head, text: text.slice(0, 1000), roles: [...new Set(roles)].slice(0, 6), links, url: `https://news.ycombinator.com/item?id=${c.id}`, at: (c.created_at_i || 0) * 1000});
  }
  return out;
}

// ponytail: at most `sites` company sites are opened per run to look for a board (3 pages each); the rest stay leads.
export async function importHn(store: Store, fetcher: Fetch, sites = 30) {
  const thread = latestThread(JSON.parse((await fetcher(HN_SEARCH)).body));
  if (!thread) throw new Error('No HN "Who is hiring" thread found.');
  const leads = hnLeads(JSON.parse((await fetcher(hnItem(thread.id))).body)), now = Date.now();
  let followed = 0, added = 0, opened = 0;
  for (const l of leads) {
    const key = companyKey(l.company); if (!key) continue;
    const r = store.db.prepare(`INSERT INTO targets (company_key,company,status,note,created_at,updated_at,signal_kind,signal_url,signal_text,signal_at)
      VALUES (?,?,'researching',?,?,?,'hiring',?,?,?) ON CONFLICT(company_key) DO NOTHING`).run(key, l.company, `${thread.title}: ${l.roles.join('; ')}`.slice(0, 4000), now, now, l.url, l.text, l.at || now);
    added += r.changes;
    // The signal was only the first line (Pond's said "Pond AI | San Francisco | Onsite", so no draft could
    // find the technical work in it): the same comment's full text replaces that first line, never a signal you edited.
    if (!r.changes) store.db.prepare('UPDATE targets SET signal_text=? WHERE company_key=? AND signal_url=? AND signal_text=?').run(l.text, key, l.url, l.head.slice(0, 1000));
    let board = l.links.map(boardOf).find(Boolean) || null, careersUrl = l.links.find(u => boardOf(u)) || '';
    const site = l.links.find(u => !/news\.ycombinator\.com|arxiv\.org|github\.com|linkedin\.com|twitter\.com|x\.com|mailto:/i.test(u));
    if (!board && site && opened < sites) { opened++; const f = await findBoard(fetcher, site).catch(() => null); if (f) { board = f; careersUrl = f.careersUrl; } }
    if (board && board.ats !== 'workday' && followBoard(store, l.company, {...board, careersUrl: careersUrl || site || l.url}).added) followed++;
  }
  return {thread: thread.title, leads: leads.length, added, followed};
}

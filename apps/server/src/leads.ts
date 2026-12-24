// Companies to follow (docs/JOB-COLLECTION.md phase 5): employers that filed visa applications (the Labor
// Department's LCA data in sponsor_history) for entry-level roles in your families, ranked by how many, that Studio
// doesn't follow yet. You choose (owner's call: list them, don't follow automatically). Following uses the board
// Studio already knows from a job of theirs, else their Greenhouse board if its name matches, else a link you paste.
import type {FastifyInstance} from 'fastify';
import type {Store} from './store.ts';
import {family} from './classify.ts';
import {companyKey} from './briefs.ts';
import {NOT_NEW_GRAD} from './lists.ts';
import {boardOf, followBoard, followedBoard, type Found} from './boards.ts';
import {safeFetch} from './fetch.ts';

type Title = {title: string; filings: number; medianWage: number | null};
export type Lead = {key: string; name: string; fitting: number; filings: number; certified: number; titles: string[]; states: string[]; medianWage: number | null; board: Found | null; consulting: boolean; ownSite: boolean};
// Consulting and staffing firms file the most visas for "Software Developer" roles but place people at clients; they
// are hidden unless you ask (a name test, so it misses some and the list says so).
export const CONSULTING = /\b(consult\w*|staffing|infotech|outsourc\w*|it services|technology solutions|software group|tata|infosys|wipro|cognizant|accenture|capgemini|hcl|tech mahindra|mphasis|ltimindtree|compunnel|deloitte|ernst|kpmg|pwc|pricewaterhouse|ibm|randstad|cgi|people tech|insight global|teksystems|kforce|apex systems|robert half|hexaware|virtusa|ust global|zensar|birlasoft|persistent systems|syntel|ntt data|dxc|epam|globant|ltts|l&t)\b/i;
// Employers whose careers sites Studio can't follow (their own systems); their jobs come through the new-grad lists.
const OWN_SITE = /^(amazon|google|microsoft|meta platforms|apple|oracle|tesla|ibm|jpmorgan|goldman sachs|bloomberg|uber|walmart)\b/i;
const DISMISSED = 'sponsor-leads-dismissed';
const median = (xs: number[]) => { const s = xs.filter(Boolean).sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : null; };

function dismissed(store: Store) { const r = store.db.prepare('SELECT value_json v FROM app_settings WHERE key=?').get(DISMISSED) as {v: string} | undefined; return new Set<string>(r ? JSON.parse(r.v) : []); }

// A board Studio has seen for an employer: from a job of theirs with a board link (a pasted job, a list, an ad).
function knownBoards(store: Store) {
  const m = new Map<string, Found>();
  for (const j of store.db.prepare(`SELECT json_extract(v.normalized_json,'$.company') company, json_extract(v.normalized_json,'$.url') url FROM job_versions v
      WHERE v.created_at=(SELECT max(created_at) FROM job_versions WHERE job_id=v.job_id)`).all() as {company: string; url: string}[]) {
    const b = j.url && boardOf(j.url); if (b && b.ats !== 'workday' && j.company) m.set(companyKey(j.company), {...b, careersUrl: j.url}); // Workday: boards.ts WORKDAY_OFF
  }
  return m;
}

function followed(store: Store) {
  return new Map((store.db.prepare(`SELECT s.id,s.connector,c.display_name name FROM sources s JOIN companies c ON c.id=s.company_id
    WHERE s.connector!='manual' ORDER BY s.created_at`).all() as {id: string; connector: string; name: string}[])
    .map(r => [companyKey(r.name), r]));
}

export function sponsorLeads(store: Store, opts: {limit?: number; q?: string; consulting?: boolean} = {}) {
  const limit = opts.limit ?? 50, q = (opts.q || '').trim().toLowerCase();
  const fy = (store.db.prepare('SELECT max(fiscal_year) y FROM sponsor_history').get() as {y: number | null}).y;
  if (!fy) return {fiscalYear: null, total: 0, leads: [] as Lead[]};
  const sources = followed(store);
  const skip = dismissed(store), boards = knownBoards(store), leads: Lead[] = [];
  for (const r of store.db.prepare(`SELECT employer_key k, max(employer_name) name, sum(filings) filings, sum(certified) certified, json_group_array(json(titles_json)) titles,
      json_group_array(json(states_json)) states FROM sponsor_history WHERE fiscal_year=? GROUP BY employer_key`).all(fy) as any[]) {
    if (sources.has(r.k) || skip.has(r.k) || (q && !r.k.includes(q) && !String(r.name).toLowerCase().includes(q))) continue;
    const consulting = CONSULTING.test(r.name); if (consulting && !opts.consulting && !q) continue;
    const fit = (JSON.parse(r.titles) as Title[][]).flat().filter(t => family(t.title) !== 'other' && !NOT_NEW_GRAD.test(t.title));
    const fitting = fit.reduce((n, t) => n + t.filings, 0); if (fitting < 2) continue;
    const states = new Map<string, number>(); for (const s of JSON.parse(r.states) as Record<string, number>[]) for (const [k, n] of Object.entries(s)) states.set(k, (states.get(k) || 0) + n);
    leads.push({key: r.k, name: r.name, fitting, filings: r.filings, certified: r.certified, titles: [...new Set(fit.sort((a, b) => b.filings - a.filings).map(t => t.title))].slice(0, 3),
      states: [...states].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k]) => k), medianWage: median(fit.map(t => t.medianWage || 0)), board: boards.get(r.k) || null, consulting, ownSite: OWN_SITE.test(r.name) && !boards.get(r.k)});
  }
  // Employers Studio can follow first: a big company on its own careers site can't be followed (its roles come through
  // the new-grad lists), so it goes after the rest.
  leads.sort((a, b) => Number(a.ownSite) - Number(b.ownSite) || b.fitting - a.fitting || b.certified / b.filings - a.certified / a.filings);
  return {fiscalYear: fy, total: leads.length, leads: leads.slice(0, limit)};
}

// Their Greenhouse board, if one of the obvious names for it exists and is theirs (Greenhouse says whose a board is).
export async function guessGreenhouse(get: (url: string) => Promise<{body: string}>, name: string): Promise<Found | null> {
  const key = companyKey(name), w = key.split(' ').filter(Boolean);
  for (const slug of [...new Set([w.join(''), w[0], w.slice(0, 2).join(''), w.join('-')])].filter(s => s && /^[a-z0-9-]{2,60}$/.test(s))) {
    const r = await get(`https://boards-api.greenhouse.io/v1/boards/${slug}`).catch(() => null); if (!r) continue;
    let board: string | undefined; try { board = JSON.parse(r.body).name; } catch { continue; }
    const bk = companyKey(board || '');
    // The legal name may be longer than the board's ("Stripe, Inc." → "Stripe"), never shorter: "Gamma" isn't "Gamma Rays".
    if (bk && (key === bk || key.startsWith(bk + ' '))) return {ats: 'greenhouse', board: slug, careersUrl: `https://job-boards.greenhouse.io/${slug}`};
  }
  return null;
}

export function leadRoutes(app: FastifyInstance, store: Store, get: (url: string) => Promise<{body: string}> = u => safeFetch(u)) {
  app.get('/api/v1/sponsors/leads', async req => { const x = req.query as any; return sponsorLeads(store, {q: x.q, consulting: x.consulting === '1'}); });
  app.post('/api/v1/sponsors/leads/:key/follow', async (req, reply) => {
    const key = (req.params as {key: string}).key, known = followed(store).get(key);
    if (known) return {...followedBoard(store, known.id), ats: known.connector, added: false};
    const lead = sponsorLeads(store, {limit: 100000, consulting: true}).leads.find(l => l.key === key);
    if (!lead) return reply.code(404).send({error: 'Not in the list (already followed or set aside).'});
    const board = lead.board || (lead.ownSite ? null : await guessGreenhouse(get, lead.name));
    if (!board) return reply.code(404).send({error: lead.ownSite ? `${lead.name} uses its own careers site, which Studio can't follow; its roles reach you through the new-grad lists.`
      : `No board found for ${lead.name}. Paste their careers page or one of their job links.`, needLink: !lead.ownSite});
    return {...board, ...followBoard(store, lead.name, board)};
  });
  app.post('/api/v1/sponsors/leads/:key/dismiss', async req => {
    const set = dismissed(store); set.add(decodeURIComponent((req.params as any).key));
    store.db.prepare('INSERT INTO app_settings (key,value_json) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json').run(DISMISSED, JSON.stringify([...set]));
    return {ok: true};
  });
}

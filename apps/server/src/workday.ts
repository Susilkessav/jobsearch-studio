// Workday boards (docs/JOB-COLLECTION.md phase 4). A Workday career site has no full list to read: it answers
// a search (POST /wday/cxs/<tenant>/<site>/jobs, at most 20 a page, about 2,000 per search). So a followed Workday
// board is searched by your role terms, newest-looking first, and only postings Studio hasn't seen are opened. It is a
// "window" source: a posting missing from a search is never taken as closed. Workday limits hard, so requests are
// paced 3 s apart per site (poll.ts) and a board is checked at most every 2 hours.
// Off (owner's decision, boards.ts WORKDAY_OFF): every Workday board is paused and cannot be resumed.
import type {Role} from '../../../packages/contracts/src/index.ts';
import {makeRole} from './store.ts';
import {family} from './classify.ts';
import {workdayCompany} from './importers.ts';

// What a search for your role families types into the career site's search box.
export const WORKDAY_TERMS = ['software engineer', 'data engineer', 'machine learning', 'data scientist', 'new grad'];
const PAGE = 20, PAGES = 3;

type Post = (url: string, body: string) => Promise<{body: string}>;
type Get = (url: string) => Promise<{body: string}>;
export type WorkdayBoard = {host: string; tenant: string; site: string};
export type Listed = {title: string; externalPath: string; postedOn?: string; locationsText?: string; bulletFields?: string[]};

// "cadence.wd1.myworkdayjobs.com" + "University_Talent_NCG" from any link on the site.
export function workdayBoardOf(link: string): WorkdayBoard | null {
  let u: URL; try { u = new URL(link); } catch { return null; }
  const h = /^([\w-]+)\.wd\d+\.myworkdayjobs\.com$/.exec(u.hostname), parts = u.pathname.split('/').filter(Boolean);
  const site = /^[a-z]{2}-[A-Z]{2}$/.test(parts[0] || '') ? parts[1] : parts[0];
  return h && site && site !== 'wday' && /^[\w.-]{1,100}$/.test(site) ? {host: u.hostname, tenant: h[1], site} : null;
}

// Every posting the searches return whose title fits your role families, once each (by its path).
export async function workdaySearch(post: Post, b: WorkdayBoard, terms = WORKDAY_TERMS) {
  const found = new Map<string, Listed>(), url = `https://${b.host}/wday/cxs/${b.tenant}/${b.site}/jobs`;
  for (const searchText of terms) {
    for (let page = 0; page < PAGES; page++) {
      const d = JSON.parse((await post(url, JSON.stringify({appliedFacets: {}, limit: PAGE, offset: page * PAGE, searchText}))).body);
      if (!Array.isArray(d.jobPostings)) throw new Error('Workday search answered without a job list; the site may have changed.');
      for (const p of d.jobPostings as Listed[]) if (p?.externalPath && p.title && family(p.title) !== 'other') found.set(p.externalPath.toLowerCase(), p);
      // Past the first page Workday sometimes answers empty though it reports thousands; a short page is the end too.
      if (d.jobPostings.length < PAGE || (page + 1) * PAGE >= (d.total || 0)) break;
    }
  }
  return [...found.values()];
}

// One posting, opened: its description, place, start date and canonical link.
export async function workdayRole(get: Get, b: WorkdayBoard, p: Listed): Promise<Role> {
  const d = JSON.parse((await get(`https://${b.host}/wday/cxs/${b.tenant}/${b.site}${p.externalPath}`)).body), i = d.jobPostingInfo || {};
  if (!i.title) throw new Error('Workday returned no posting; it may be closed.');
  const role = makeRole({title: i.title, company: workdayCompany(d.hiringOrganization?.name, b.tenant), location: [i.location, ...(i.additionalLocations || [])].filter(Boolean).join(' / '),
    text: i.jobDescription || '', url: i.externalUrl || `https://${b.host}/${b.site}${p.externalPath}`});
  const start = i.startDate ? Date.parse(i.startDate) : NaN;
  return {...role, publishedAt: Number.isFinite(start) ? start : null};
}

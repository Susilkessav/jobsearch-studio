// Hiring posts from Bluesky: its own public search (api.bsky.app, app.bsky.feed.searchPosts), logged out,
// no account and no key, free. Once a day, each of your role searches, the posts since the last run. Posts go through
// the same savePosts and sorting as the LinkedIn and X ones and keep only what Hiring posts keeps (deleted after 30
// days unless you applied or reached out). Bluesky has few posts a day per role, so the query is "hiring" and the role
// only; the sorting sets aside senior-only posts, as for the others.
import type {FastifyInstance} from 'fastify';
import type {Store} from './store.ts';
import {savePosts, searchesOf, sortPosts, type Post} from './posts.ts';
import {background} from './model-queue.ts';

export const BLUESKY_SEARCH = 'https://api.bsky.app/xrpc/app.bsky.feed.searchPosts';
export const blueskyQuery = (role: string) => `hiring "${role}"`;

const get = (store: Store, key: string) => { const r = store.db.prepare('SELECT value_json FROM app_settings WHERE key=?').get(key) as {value_json: string} | undefined; return r ? JSON.parse(r.value_json) : null; };
const put = (store: Store, key: string, v: unknown) => store.db.prepare('INSERT INTO app_settings (key,value_json) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json').run(key, JSON.stringify(v));
// On by default: it costs nothing and reads only public posts.
export const blueskySettings = (store: Store) => ({on: true, ...(get(store, 'bluesky') || {})}) as {on: boolean};

// One search result as Hiring posts keeps it. The post's text shortens long links ("Apply now: http…"), so links come
// from its link facets and link card, which hold the full address.
export function toBlueskyPost(p: any): Post | null {
  const rkey = String(p?.uri || '').split('/').pop(), handle = p?.author?.handle, text = p?.record?.text;
  if (!p?.uri || !rkey || !handle || typeof text !== 'string' || !text.trim()) return null;
  const links = [...(p.record.facets || []).flatMap((f: any) => (f.features || []).map((x: any) => x?.uri)), p.embed?.external?.uri, p.record.embed?.external?.uri]
    .filter((u: unknown): u is string => typeof u === 'string' && /^https?:\/\//.test(u));
  return {postId: p.uri, url: `https://bsky.app/profile/${handle}/post/${rkey}`, text: text.slice(0, 8000), author: p.author.displayName?.trim() || handle,
    profileUrl: `https://bsky.app/profile/${handle}`, posted: p.record.createdAt, links: [...new Set(links)].slice(0, 20)};
}

export type BlueskyFetch = (url: string) => Promise<{ok: boolean; status: number; json(): Promise<any>}>;
const realFetch: BlueskyFetch = url => fetch(url, {headers: {accept: 'application/json'}, signal: AbortSignal.timeout(30000)}) as any;

export async function collectBluesky(store: Store, opts: {fetch?: BlueskyFetch; now?: number} = {}) {
  const now = opts.now ?? Date.now(), go = opts.fetch || realFetch, last = get(store, 'bluesky_last')?.at || 0;
  // Since the last run, at most two days back (a first run, or after Studio was off).
  const since = new Date(Math.max(last, now - 2 * 86400000)).toISOString(), out: {role: string; posts?: number; error?: string}[] = [];
  for (const role of searchesOf(store).slice(0, 15)) {
    const q = new URLSearchParams({q: blueskyQuery(role), sort: 'latest', lang: 'en', limit: '50', since});
    try {
      const r = await go(`${BLUESKY_SEARCH}?${q}`);
      if (!r.ok) { out.push({role, error: `Bluesky said ${r.status}`}); continue; }
      const posts = ((await r.json())?.posts || []).map(toBlueskyPost).filter(Boolean) as Post[];
      savePosts(store, 'bluesky', posts, now); out.push({role, posts: posts.length});
    } catch (e) { out.push({role, error: String((e as Error).message).slice(0, 200)}); }
  }
  put(store, 'bluesky_last', {at: now, runs: out});
  if (out.some(o => o.posts)) void background('Sorting hiring posts', () => sortPosts(store, undefined, now)).catch(() => null);
  return {runs: out};
}

// Once a day, after 7am, when on (from the worker, beside the Apify runs).
export async function blueskyTick(store: Store, now = Date.now()) {
  const last = get(store, 'bluesky_last')?.at || 0, d = new Date(now);
  if (!blueskySettings(store).on || d.getHours() < 7 || new Date(last).toDateString() === d.toDateString()) return null;
  return collectBluesky(store, {now});
}

export function blueskyRoutes(app: FastifyInstance, store: Store) {
  app.get('/api/v1/bluesky', async () => ({...blueskySettings(store), last: get(store, 'bluesky_last')}));
  app.put('/api/v1/bluesky', {schema: {body: {type: 'object', additionalProperties: false, properties: {on: {type: 'boolean'}}}}},
    async req => { put(store, 'bluesky', {...blueskySettings(store), ...(req.body as any)}); return blueskySettings(store); });
  app.post('/api/v1/bluesky/run', async () => collectBluesky(store));
}

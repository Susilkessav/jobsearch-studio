import {keychainItem} from './accounts.ts';
import {httpUrl} from './fetch.ts';
import {postingKey} from './importers.ts';
import {checkSite, deferSite} from './poll.ts';
import {classify, family} from './classify.ts';

const API = 'https://api.autojobs.me';
const PAGE_SIZE = 50;
export const TSENTA_SERVICE = 'jobsearch-studio-app.tsenta';

export function tsentaListings(deps = {
  credential: () => keychainItem(TSENTA_SERVICE),
  fetch: globalThis.fetch,
}) {
  async function post(path: string, body: URLSearchParams | string, token?: string) {
    const host = new URL(API).hostname;
    checkSite(host);
    const response = await deps.fetch(API + path, {
      method: 'POST', body, redirect: 'error', signal: AbortSignal.timeout(15_000),
      headers: token ? {Authorization: `Bearer ${token}`, 'Content-Type': 'application/json'} : undefined,
    }).catch(() => { throw new Error('Could not reach Tsenta. Try again in a moment.'); });
    if (!response.ok) {
      await response.body?.cancel();
      const retry = response.headers.get('retry-after');
      const message = `Tsenta returned HTTP ${response.status}${retry ? `; retry after ${retry}` : ''}.`;
      deferSite(host, message);
      if (path === '/oauth/token' && [400, 401].includes(response.status)) {
        throw new Error('Tsenta sign-in expired or was rejected. Reconnect using the Tsenta setup guide.');
      }
      throw new Error(message);
    }
    return response.json().catch(() => { throw new Error('Tsenta returned an unreadable response.'); });
  }

  async function read(page: number) {
    const credential = deps.credential();
    if (!credential) throw new Error('Connect your existing Tsenta account using the Tsenta setup guide first.');
    const auth = await post('/oauth/token', new URLSearchParams({
      grant_type: 'refresh_token', client_id: credential.account, refresh_token: credential.secret,
    }));
    if (typeof auth?.access_token !== 'string' || !auth.access_token) {
      throw new Error('Tsenta did not return an access token. Reconnect using the Tsenta setup guide.');
    }
    const response = await post('/api/v1/agent/tools/get-job-recommendations', JSON.stringify({
      locations: ['country:US', 'country:IN'], datePosted: '24h', limit: PAGE_SIZE, page,
    }), auth.access_token);
    const result = response?.result;
    if (result?.zeroResultReason === 'NO_PROFILE') throw new Error('Complete your profile on Tsenta first.');
    if (response?.ok === false || !Array.isArray(result?.jobs)) throw new Error('Tsenta did not return a listings page.');

    const postings = new Map<string, string>(); let skipped = 0;
    for (const job of result.jobs.slice(0, PAGE_SIZE)) {
      if (typeof job?.url !== 'string' || job.url.length > 2000) continue;
      let url: URL;
      try { url = httpUrl(job.url); } catch { continue; }
      if (url.protocol !== 'https:') continue;
      // Only roles you'd apply to: your role families and early career, judged on the title as the
      // followed boards are; the full posting is checked again by triage after import.
      const title = typeof job.title === 'string' ? job.title : '';
      if (title && (family(title) === 'other' || classify({title, description: ''} as any).seniority === 'out_of_scope')) { skipped++; continue; }
      const key = postingKey(url.href);
      if (!key || postings.has(key)) continue;
      postings.set(key, url.href);
    }
    return {postings, skipped, matches: Math.min(result.jobs.length, PAGE_SIZE), hasMore: result.hasMore === true};
  }

  const pending = new Map<number, ReturnType<typeof read>>();
  return (page: number) => {
    const existing = pending.get(page);
    if (existing) return existing;
    const request = read(page).finally(() => pending.delete(page));
    pending.set(page, request);
    return request;
  };
}

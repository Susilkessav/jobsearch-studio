// Careers pages drawn by scripts (P5), opened in a headless browser: one page at a time, 3 s apart per site,
// nothing filled or clicked, and a site that refuses is left alone. The browser closes after 5 idle minutes.
// Never Workday. From to 30 Workday's searches and postings also ran here, after Workday
// had refused Studio's plain requests: that went around its refusal. A refusal is respected, not worked around.
import {checkSite, deferSite} from './poll.ts';

type Browser = import('playwright').Browser;
type Page = import('playwright').Page;
export const WORKDAY_HOST = /(^|\.)myworkday(jobs|site)?\.com$/i;
// No hidden browser can reach Workday. Set as address rules, so a careers page that redirects there is stopped too (a
// request filter doesn't see redirects). Auto-apply's own browser (runner.ts) is separate: it fills your applications.
export const NO_WORKDAY = ['--host-resolver-rules=' + ['myworkdayjobs.com', 'myworkdaysite.com', 'myworkday.com']
  .flatMap(h => [`MAP ${h} ~NOTFOUND`, `MAP *.${h} ~NOTFOUND`]).join(' , ')];
const GAP_MS = 3000, IDLE_MS = 5 * 60000, LIMIT_MS = 90000;
let browser: Promise<Browser> | null = null, idle: ReturnType<typeof setTimeout> | null = null, queue: Promise<unknown> = Promise.resolve();
const last = new Map<string, number>();
export type Opener = () => Promise<Browser>;
const defaultOpen: Opener = async () => (await import('playwright')).chromium.launch({headless: true, args: NO_WORKDAY});

export async function closeCareersBrowser() {
  if (idle) clearTimeout(idle); idle = null;
  const b = browser; browser = null;
  if (b) await b.then(x => x.close()).catch(() => {});
}
// The browser, opened again when it failed to start or died (after the Mac sleeps, say).
async function live(open: Opener) {
  const b = browser && await browser.catch(() => null);
  if (!b || (b as Partial<Browser>).isConnected?.() === false) browser = open();
  return browser!;
}
// Both background readers use this navigation gate before reading or following another page.
export async function openCareerPage(page: Page, url: string, waitUntil: 'load' | 'domcontentloaded') {
  checkSite(new URL(url).hostname);
  const r = await page.goto(url, {waitUntil, timeout: 30000});
  if (!r) throw new Error('The career site did not answer.');
  if (r.status() >= 400) {
    const message = `Source returned HTTP ${r.status()}${r.headers()['retry-after'] ? `; retry after ${r.headers()['retry-after']}` : ''}.`;
    deferSite(new URL(r.url()).hostname, message);
    throw new Error(message);
  }
}
// One request at a time, each with a limit: a request that never answered held the queue, and the worker, for good.
function turn<T>(run: () => Promise<T>, limitMs: number): Promise<T> {
  const limited = async () => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, no) => { timer = setTimeout(() => {
      void closeCareersBrowser(); no(new Error(`The career site did not answer within ${Math.round(limitMs / 1000)} seconds.`));
    }, limitMs); });
    try { return await Promise.race([run(), late]); } finally { clearTimeout(timer); }
  };
  const p = queue.then(limited, limited); queue = p.catch(() => {}); return p;
}
// Any careers page, rendered (P5): many large employers' careers pages (Phenom, SuccessFactors) draw their
// jobs and board links with scripts, so a plain fetch sees none. The page opens in the same headless browser, waits for
// its scripts (settleMs), and fn reads it; then it closes. Same rules: one at a time, 3 s apart per site, nothing
// filled or clicked.
export function inPage<T>(url: string, fn: (page: Page) => Promise<T>, open: Opener = defaultOpen, gapMs = GAP_MS, settleMs = 3500, limitMs = LIMIT_MS): Promise<T> {
  const host = new URL(url).hostname;
  if (WORKDAY_HOST.test(new URL(url).hostname)) return Promise.reject(new Error('Workday pages are never opened in a hidden browser.'));
  const run = async () => {
    checkSite(host);
    if (idle) clearTimeout(idle);
    let page: Page | null = null;
    try {
      const b = await live(open);
      const wait = (last.get(host) || 0) + gapMs - Date.now(); if (wait > 0) await new Promise(r => setTimeout(r, wait));
      page = await (await b.newContext()).newPage();
      await openCareerPage(page, url, 'domcontentloaded');
      last.set(host, Date.now());
      if (settleMs) await page.waitForTimeout(settleMs);
      return await fn(page);
    } finally {
      await page?.context().close().catch(() => {});
      idle = setTimeout(() => void closeCareersBrowser(), IDLE_MS); idle.unref?.();
    }
  };
  return turn(run, limitMs);
}

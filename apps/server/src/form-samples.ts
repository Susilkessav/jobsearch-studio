// Saved application forms (step 1 of reports/Universal form filling.md): "Save this form for testing" in the side panel
// sends the form's page as Chrome shows it; it is kept in data/form-samples/ (not in git) with everything personal
// removed, so ops/form-samples.ts can score every saved form by site and a new site's gaps show before you meet them
// live. A sample becomes a test fixture only when you copy it into tests/fixtures/ yourself.
import {existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {createHash} from 'node:crypto';

export const SAMPLES = () => resolve(process.env.FORM_SAMPLES || 'data/form-samples');

// The platform a host belongs to, from extension/support.json (the one list of sites Studio knows).
export function platformOf(host: string) {
  try {
    const t = JSON.parse(readFileSync(resolve('extension/support.json'), 'utf8'));
    return (t.platforms as any[]).find(p => new RegExp(p.host).test(host))?.platform || 'company site';
  } catch { return 'company site'; }
}

// What is removed: scripts and frames (the sample is a static page), hidden inputs and CSRF/session meta tags (tokens),
// every typed value, ticked box and chosen option (your answers, or the site's prefill from your account), and any of
// your own details anywhere in the text (name, email, phone, address, links) — replaced by placeholders.
export function scrubSample(html: string, profile: any) {
  let out = html
    .replace(/<script\b[\s\S]*?<\/script>/gi, '').replace(/<noscript\b[\s\S]*?<\/noscript>/gi, '').replace(/<iframe\b[\s\S]*?(<\/iframe>|\/>)/gi, '')
    .replace(/<meta\b[^>]*(csrf|token|session|nonce)[^>]*>/gi, '')
    .replace(/<input\b[^>]*type=["']?hidden["']?[^>]*>/gi, '')
    .replace(/<textarea\b([^>]*)>[\s\S]*?<\/textarea>/gi, '<textarea$1></textarea>')
    .replace(/\s(checked|selected)(=["'][^"']*["'])?(?=[\s>/])/gi, '')
    .replace(/\s(nonce|data-csrf[\w-]*|integrity)=["'][^"']*["']/gi, '')
    // A typed value; a choice's value (radio, checkbox, option) is the option itself, so it stays.
    .replace(/<input\b[^>]*>/gi, tag => /type=["']?(radio|checkbox|submit|button)\b/i.test(tag) ? tag : tag.replace(/\svalue=("[^"]*"|'[^']*'|[^\s>]*)/gi, ''));
  const p = profile || {}, phone = String(p.contact?.phone || '').replace(/\D/g, '');
  const mine: [string, string][] = [
    [p.contact?.email, 'test.person@example.com'], [p.name?.full, 'Test Person'], [p.name?.last, 'Person'], [p.name?.first, 'Test'], [p.name?.preferred, 'Test'],
    [p.location?.street, '1 Example St'], [p.location?.postalCode, '00000'], [p.links?.linkedin?.replace(/^https?:\/\//, ''), 'linkedin.com/in/test-person'],
    [p.links?.github?.replace(/^https?:\/\//, ''), 'github.com/test-person'], [p.links?.website?.replace(/^https?:\/\//, ''), 'example.com'],
  ].filter(([v]) => typeof v === 'string' && v.trim().length >= 3) as [string, string][];
  for (const [v, to] of mine.sort((a, b) => b[0].length - a[0].length)) out = out.replace(new RegExp(v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), to);
  // A phone number however it's written (5550100100, (555) 010 0100, +15550100100).
  if (phone.length >= 10) { const d = phone.slice(-10).split(''); out = out.replace(new RegExp(`(\\+?1[\\s.-]*)?\\(?${d.slice(0, 3).join('')}\\)?[\\s.-]*${d.slice(3, 6).join('')}[\\s.-]*${d.slice(6).join('')}`, 'g'), '(555) 555-0100'); }
  return out;
}

// The structure of a page an automatic run stopped on unexpectedly (2.4). The page's script already left out everything a
// field holds (filler.js studioStructure); your own details are removed again here. One file per layout, 10 per site,
// deleted after 30 days with the run screenshots (retention.ts).
export const PAGES = () => resolve(process.env.RUN_PAGES || 'data/runner/pages');
export function saveStructure(pages: {host: string; lines: string[]}[], profile: any, dir = PAGES()) {
  const host = pages[0].host.replace(/[^a-z0-9.-]/gi, '') || 'page';
  const text = pages.map(p => `== ${p.host}\n${p.lines.join('\n')}`).join('\n');
  const clean = scrubSample(text, profile).replace(/[^\s@"']+@[^\s@"']+/g, '(email)').replace(/\d{4,}/g, '#');
  // The layout is its controls, not its words: the same form for another job is the same layout.
  const key = createHash('sha256').update(clean.replace(/ \| .*$/gm, '')).digest('hex').slice(0, 12), file = `${host}-${key}.txt`;
  mkdirSync(dir, {recursive: true});
  if (existsSync(join(dir, file)) || readdirSync(dir).filter(f => f.startsWith(`${host}-`)).length >= SITE_CAP) return {file: '', skipped: true};
  writeFileSync(join(dir, file), clean, {mode: 0o600});
  return {file};
}

// One file per form and day: <platform>-<host>-<date>-<hash>.html, with the page's address in its first line.
// Saved by Fill itself (`layout`): named by the layout's hash, and skipped when that layout is already kept or
// the site has 10 saved pages (ponytail: 10 per host, oldest never replaced; raise it if a site keeps changing).
export const SITE_CAP = 10;
export function saveSample(url: string, html: string, profile: any, dir = SAMPLES(), layout?: string) {
  const u = new URL(url), day = new Date().toISOString().slice(0, 10), host = u.hostname.replace(/[^a-z0-9.-]/gi, '');
  const platform = platformOf(u.hostname), key = createHash('sha256').update(layout ?? u.pathname).digest('hex').slice(0, 8);
  const name = `${platform.toLowerCase().replace(/\W+/g, '-')}-${host}-${day}-${key}.html`;
  mkdirSync(dir, {recursive: true});
  if (layout !== undefined) { const kept = readdirSync(dir).filter(f => f.includes(`-${host}-`));
    if (kept.some(f => f.endsWith(`-${key}.html`)) || kept.length >= SITE_CAP) return {file: '', platform, bytes: 0, skipped: true}; }
  const clean = scrubSample(html, profile);
  writeFileSync(join(dir, name), `<!-- studio-sample ${u.origin}${u.pathname} -->\n${clean}`);
  return {file: name, platform, bytes: clean.length};
}

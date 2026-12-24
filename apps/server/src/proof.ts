// Proof of work for startup outreach (idea from worklist.in): a quick look at the company's own homepage, so a
// note can say something specific you noticed instead of "I'd love to help". Only what any visitor sees: the page and
// up to 10 of its own links, fetched once each. Never security scans, logins or forms. Every finding is a plain check of
// the page, so the note never claims what the page doesn't show; you read the draft before anything is sent.
import {safeFetch} from './fetch.ts';
import {pageText} from './briefs.ts';
import {factBacked, factOwners, norm, ollamaJson, quoted, reviewDraft, skillsIn} from './answers.ts';
import {kbText} from './studio.ts';

export type Get = (url: string) => Promise<{body: string; url: string; status?: number}>;
export type Proof = {url: string; checkedAt: number; findings: string[]};

const attr = (tag: string, name: string) => new RegExp(`\\b${name}\\s*=\\s*["']([^"']*)["']`, 'i').exec(tag)?.[1];
const metas = (html: string) => html.match(/<meta\b[^>]*>/gi) || [];
const meta = (html: string, key: string) => metas(html).find(m => (attr(m, 'name') || attr(m, 'property') || '').toLowerCase() === key);

export async function siteCheck(input: string, get: Get = u => safeFetch(u, undefined, 3 * 1024 * 1024), now = Date.now()): Promise<Proof> {
  const page = await get(input), html = page.body, base = new URL(page.url), findings: string[] = [];
  if (base.protocol === 'http:') findings.push(`${base.host} loads over plain HTTP, so browsers mark it “Not secure”`);
  const title = /<title[^>]*>([^<]*)<\/title>/i.exec(html)?.[1].trim();
  if (!title) findings.push('the homepage has no page title, so search results and browser tabs show the bare address');
  if (!attr(meta(html, 'description') || '', 'content')?.trim()) findings.push('the homepage has no meta description, so search engines pick their own snippet');
  if (!meta(html, 'viewport')) findings.push('the homepage has no mobile viewport tag, so phones show it zoomed out');
  const imgs = html.match(/<img\b[^>]*>/gi) || [], bare = imgs.filter(i => !/\balt\s*=/i.test(i)).length;
  if (bare) findings.push(`${bare} of ${imgs.length} images on the homepage have no alt text, which screen readers need`);
  if (!meta(html, 'og:image') && !meta(html, 'og:title')) findings.push('there are no link-preview tags, so a shared link shows no title or image');
  // Their own pages only, first 10, one request each: a dead link is something a visitor would hit.
  const links = [...new Set((html.match(/<a\b[^>]*>/gi) || []).map(a => attr(a, 'href')).filter(Boolean).map(h => { try { return new URL(h!, base); } catch { return null; } })
    .filter((u): u is URL => !!u && u.host === base.host && /^https?:$/.test(u.protocol) && u.pathname !== base.pathname).map(u => (u.hash = '', u.href)))].slice(0, 10);
  const dead: string[] = [];
  for (const l of links) await get(l).catch((e: Error) => { if (/HTTP (404|410|5\d\d)/.test(e.message)) dead.push(new URL(l).pathname); });
  if (dead.length) findings.push(`${dead.length === 1 ? 'a link' : `${dead.length} links`} on the homepage ${dead.length === 1 ? 'leads' : 'lead'} to a page that doesn't load (${dead.slice(0, 3).join(', ')})`);
  return {url: page.url, checkedAt: now, findings};
}

// Product proof of work: for a startup whose site is already polished, one small idea from their own product or
// docs page: what you could build or improve for them. The model sees only their public page (task "idea", which may run
// on a hosted model: the local one rebuilt what Helmsted already does, three times out of three). Your facts stay here:
// the idea must quote a sentence from that page and pass the same fact checks as every draft (no numbers, skills, tools
// or employers your facts don't show). One retry, told only generic fixes (never which skills you lack); an idea that
// still fails is not kept.
type Ask = (prompt: string) => Promise<any>;
export type Idea = {url: string; quote: string; text: string; at: number};
const askIdea: Ask = p => ollamaJson(process.env.OLLAMA_URL || 'http://127.0.0.1:11434', process.env.RESUME_MODEL || 'qwen3:14b', p, 'idea');

export async function productIdea(company: string, input: string, ask: Ask = askIdea, get: Get = u => safeFetch(u, undefined, 3 * 1024 * 1024), now = Date.now()): Promise<Idea> {
  const page = await get(input), text = pageText(page.body).slice(0, 6000), flat = norm(text);
  if (text.split(/\s+/).length < 40) throw Object.assign(new Error('That page has almost no text Studio can read (it may draw everything with scripts). Try their docs or a product page.'), {statusCode: 422});
  const kb = norm([kbText('profile.json'), kbText('facts.json')].join(' '));
  const ctx = {known: new Set(flat.match(/\d+/g) || []), backed: factBacked(), jdSkills: skillsIn(text) as Set<string>, company, owners: factOwners(), kb};
  // What's wrong, in words safe to send back: "a skill" rather than which one your facts lack.
  const problems = (d: any) => {
    if (!d?.quote || !d?.idea) return ['return both "quote" and "idea"'];
    const r = reviewDraft(String(d.idea), ctx).facts, out: string[] = [];
    if (r.some(x => /numbers/.test(x))) out.push('use no numbers');
    if (r.some(x => !/numbers/.test(x))) out.push('name no specific tools, languages, skills or employers; describe the work in plain words');
    if (!quoted(String(d.quote), flat)) out.push('"quote" must be copied exactly from PAGE TEXT');
    if (String(d.idea).split(/\s+/).length > 60) out.push('the idea is over 60 words');
    if (/\b(the candidate|you should|your team should)\b/i.test(d.idea)) out.push('write it as "I could …", first person, offering, never telling them what to do');
    return out;
  };
  const prompt = [
    `I am a software engineer and want to reach out to ${company} offering one small, concrete piece of work that shows I understand their product. Read PAGE TEXT, their own page.`,
    'Pick one sentence from PAGE TEXT about their product, docs or users, and suggest one small thing I could build for them because of it: a demo, an integration, an example app, a tool for their users or developers, a fix to something unclear in the docs. Small enough to do in a weekend.',
    // first real try (Helmsted): it offered to build document upload, which their quote said they already do.
    'Never offer to build what the page says the product already does. Build around it: something that uses the product, or that the page does not mention yet.',
    'Write the idea in first person, one or two sentences, starting "I could". Plain words, no flattery, no buzzwords, no em dashes, no numbers. Name no specific programming languages or tools. The quote is one sentence.',
    'Never claim they have a problem the page does not show.',
    'Return JSON {"quote": "the exact sentence from PAGE TEXT", "idea": "I could ..."}.',
    `PAGE TEXT (${page.url}):\n${text}`].join('\n\n');
  let d: any = await ask(prompt).catch(() => null), bad = problems(d);
  if (bad.length && d) { const again = await ask(`${prompt}\n\nYour last answer was ${JSON.stringify(d)}. Fix every point: ${bad.join('; ')}.`).catch(() => null); if (again) { d = again; bad = problems(d); } }
  if (bad.length) throw Object.assign(new Error(`No idea passed the checks (${bad.join('; ')}). Try another page, such as their docs.`), {statusCode: 422});
  return {url: page.url, quote: String(d.quote).trim().replace(/[.!?]+$/, ''), text: String(d.idea).trim(), at: now};
}

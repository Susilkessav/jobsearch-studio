// A short list of people already in Studio or on captured hiring posts. This never looks up people or sends text.
import type {Store} from './store.ts';
import {inYourPlaces} from './store.ts';
import {companyKey} from './briefs.ts';

export function sourcedOutreach(store: Store, limit = 3) {
  const db = store.db, used = new Set<string>();
  const contacted = db.prepare(`SELECT profile_url,email FROM contacts WHERE do_not_contact=1 OR email_status='bounced'
    OR EXISTS(SELECT 1 FROM messages m WHERE m.contact_id=contacts.id AND m.direction='out')`).all() as any[];
  const candidates: {name: string; company: string; reason: string; href: string; sourceUrl?: string}[] = [];
  for (const c of db.prepare(`SELECT c.id,c.name,c.company_key,c.email,c.profile_url,t.company FROM contacts c JOIN targets t ON t.company_key=c.company_key
    WHERE t.status IN ('researching','reach_out') AND c.do_not_contact=0 AND c.email_status<>'bounced'
    AND (c.email IS NOT NULL OR c.profile_url IS NOT NULL)
    AND NOT EXISTS(SELECT 1 FROM messages m WHERE m.contact_id=c.id AND m.direction='out') ORDER BY t.updated_at DESC,c.created_at DESC`).all() as any[]) {
    if (!c.email && !/^https:\/\/(www\.)?linkedin\.com\/in\//i.test(c.profile_url || '')) continue;
    candidates.push({name: c.name, company: c.company, reason: c.email ? 'A saved contact at a startup you are targeting. Review an individual email draft in People.' : 'A saved LinkedIn profile at a startup you are targeting. Open the profile and use ✦ Studio draft.',
      href: c.email ? `#people/${encodeURIComponent(c.company)}/${encodeURIComponent(c.id)}` : c.profile_url});
  }
  for (const p of db.prepare("SELECT id,author,profile_url,url,text,details_json FROM hiring_posts WHERE status='hiring' ORDER BY captured_at DESC").all() as any[]) {
    const d = JSON.parse(p.details_json || '{}');
    if (!d.company || d.noSponsorship || !inYourPlaces({location: d.location, description: p.text})) continue;
    const email = typeof d.email === 'string' && p.text.includes(d.email) ? d.email : null;
    const profile = /^https:\/\/(www\.)?linkedin\.com\/in\//i.test(p.profile_url || '') ? p.profile_url : null;
    if ((!email && !profile) || contacted.some(c => (email && c.email?.toLowerCase() === email.toLowerCase()) || (profile && c.profile_url === profile))) continue;
    const j = d.jobId ? store.job(d.jobId) : null;
    if (j && (j.userState === 'dismissed' || ['closed_confirmed', 'not_listed'].includes(j.availability))) continue;
    candidates.push({name: p.author || 'Hiring poster', company: d.company,
      reason: email ? 'This hiring post includes an email address. Open Hiring posts to draft and approve one email.' : 'This captured hiring post includes a LinkedIn profile. Open it and use ✦ Studio draft; send it yourself.',
      href: email ? `#posts/${encodeURIComponent(p.id)}` : profile!, sourceUrl: /^https?:\/\//i.test(p.url) ? p.url : undefined});
  }
  return candidates.filter(c => { const k = companyKey(c.company); if (used.has(k)) return false; used.add(k); return true; }).slice(0, limit);
}

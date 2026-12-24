// A startup's next step (its row) and everything else about it (the card at the side). A draft opens in the guided queue.
import React, {useEffect, useState} from 'react';
import {SideCard} from './pieces.tsx';
import {startupApplicationHref} from './startup-links.ts';
import {call} from './call.ts';
import {personHref} from '../../../packages/contracts/src/studio-links.ts';

type Act = (name: string, fn?: () => Promise<any>, done?: (d: any) => string) => () => Promise<void>;
const date = (t: number | null | undefined) => t ? new Date(t).toLocaleDateString(undefined, {month: 'short', day: 'numeric'}) : '—';
const when = (t: number) => new Date(t).toLocaleString(undefined, {weekday: 'short', hour: 'numeric', minute: '2-digit'});
const record = (key: string) => `#startups/${encodeURIComponent(key)}`;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// The role a note is about: the one you applied to, else the first open one; none for a startup with no role.
const roleFor = (r: any) => r.roles.find((x: any) => x.submitted) || r.roles.find((x: any) => !x.submitted) || null;
export const draftAsk = (r: any, channel: 'email' | 'linkedin') => { const role = r.path === 'A' ? roleFor(r) : null;
  return role ? {intent: 'posted_role', channel, jobId: role.id} : {intent: 'hiring_inquiry', channel}; };

// The one thing to do next on this startup, in a sentence.
export function nextStep(r: any): string {
  const apply = r.steps.find((s: any) => s.key === 'apply'), reach = r.steps.find((s: any) => s.key === 'reach');
  if (apply && !apply.done) return `Apply to ${roleFor(r)?.title || 'the role'}, then tell one person there.`;
  if (r.followLimit) return 'Two emails sent. Check the conversation in People.';
  if (reach?.done) return r.nextDue ? `${r.nextDue.label} due ${date(r.nextDue.at)}.` : 'Done: waiting for their reply.';
  const p = r.people[0];
  if (!p) return 'Find one person to write to: a founder or engineer. Start with a LinkedIn search below.';
  if (p.draft?.send) return `Email to ${p.name} · ${p.draft.send.state} · ${p.draft.send.reason || when(p.draft.send.dueAt)}`;
  if (p.draft) return `Read Studio's draft to ${p.name} and ${p.draft.channel === 'email' ? 'approve it to send' : 'send it on LinkedIn'}.`;
  if (p.email) return `Write to ${p.name}${p.role ? ` (${p.role})` : ''}: Studio drafts the email for you.`;
  if (p.profileUrl) return `Message ${p.name} on LinkedIn${p.role ? ` (${p.role})` : ''}.`;
  return `Find a way to reach ${p.name}: their email or LinkedIn.`;
}

function AddPerson({r, act, busy}: {r: any; act: Act; busy: boolean}) {
  const [f, setF] = useState({name: '', role: '', email: '', profileUrl: ''}), set = (k: string) => (e: React.ChangeEvent<HTMLInputElement>) => setF({...f, [k]: e.target.value});
  return <form className="su-add" onSubmit={e => { e.preventDefault(); void act('add' + r.key, () => call('/people', 'POST', {company: r.company, name: f.name.trim(), relationship: 'public',
      ...(f.role.trim() ? {role: f.role.trim()} : {}), ...(f.email.trim() ? {email: f.email.trim()} : {}), ...(f.profileUrl.trim() ? {profileUrl: f.profileUrl.trim()} : {})}).then(x => { setF({name: '', role: '', email: '', profileUrl: ''}); return x; }),
      () => `${f.name.trim()} added: write to them above.`)(); }}>
    <strong>Add someone you found</strong>
    <input aria-label="Name" placeholder="Name (first and last)" value={f.name} onChange={set('name')} required/>
    <input aria-label="Role" placeholder="Role, e.g. CTO" value={f.role} onChange={set('role')}/>
    <input aria-label="Email" type="email" placeholder="Their email, if they shared it" value={f.email} onChange={set('email')}/>
    <input aria-label="LinkedIn profile" type="url" placeholder="LinkedIn profile link" value={f.profileUrl} onChange={set('profileUrl')}/>
    <button type="submit" className="secondary" disabled={busy || !f.name.trim()}>Add person</button>
  </form>;
}

// Warm paths first (STARTUP-FLOW phase 3): people at the company from your school, or who worked where you did, as
// LinkedIn searches that open in your own browser (/people/links). Studio reads nothing from LinkedIn but the profile
// you open; a note you send there through ✦ Studio draft saves the person, with the school or employer you share.
export function WarmLinks({company, compact}: {company: string; compact?: boolean}) {
  const [links, setLinks] = useState<any[] | null>(null);
  useEffect(() => { void call(`/people/links?company=${encodeURIComponent(company)}`).then(x => setLinks(x.links)).catch(() => setLinks([])); }, [company]);
  const warm = (links || []).filter(l => !/by title/.test(l.group));
  if (!warm.length) return null;
  return <div className={`su-warm${compact ? ' compact' : ''}`}><strong>Warm paths first</strong>
    <div className="su-actions">{warm.slice(0, compact ? 3 : 6).map(l => <a key={l.url} className="secondary" href={l.url} target="_blank" rel="noreferrer">
      {/school/.test(l.group) ? `${l.label} alumni at ${company}` : `Ex-${l.label} at ${company}`} ↗</a>)}</div>
    <span className="su-hint">Someone you share a school or employer with answers far more often. Open one, press ✦ Studio draft (it picks the alum or colleague note), and send.</span></div>;
}
// Where to look for someone: a founder search on LinkedIn (in your own browser), their site, the post itself.
function FindSomeone({r, act, busy, open}: {r: any; act: Act; busy: boolean; open: boolean}) {
  const search = `https://www.linkedin.com/search/results/people/?keywords=${encodeURIComponent(`${r.company} founder`)}`;
  const team = r.website && new URL('/about', r.website).href;
  return <details className="su-find" open={open}><summary>{open ? 'Find someone to write to' : 'Find someone else'}</summary>
    <WarmLinks company={r.company}/>
    <ol className="su-ways">
      <li><a className="secondary" href={search} target="_blank" rel="noreferrer">Search LinkedIn for {r.company}'s founders ↗</a><span>Open a founder or engineer's profile and press ✦ Studio draft: the note is written there, and sending it saves them here.</span></li>
      {r.website && <li><a className="secondary" href={team} target="_blank" rel="noreferrer">Open their website's team page ↗</a><span>Founders often list their email or LinkedIn. Studio also reads it overnight.</span></li>}
      {r.signal?.url && <li><a className="secondary" href={r.signal.url} target="_blank" rel="noreferrer">Open the hiring post ↗</a><span>Whoever posted it is usually the person hiring: reply there or add them below.</span></li>}
    </ol>
    <AddPerson r={r} act={act} busy={busy}/>
  </details>;
}

// The one button on its row.
export function nextAction(r: any, review: () => void, show: () => void) {
  const role = r.roles.find((x:any)=>!x.submitted), p = r.people[0], due = r.nextDue?.at <= Date.now();
  return role && !due ? <a className="secondary" href={startupApplicationHref(role.id,r.key)}>Open application</a>
    : r.hold && !due ? <span className="pill neutral" title={r.hold.why}>Held until {when(r.hold.until)}</span>
    : r.followLimit && p ? <a className="secondary" href={personHref(p.id)}>View conversation</a>
    : !p ? <button className="secondary" onClick={show}>Find someone to write to</button>
    : <button className="secondary" onClick={review}>{p.draft ? 'Review draft' : due ? 'Draft follow-up' : 'Prepare note'}</button>;
}

export function StartupFacts({r, act, busy, skipMenu}: {r: any; act: Act; busy: boolean; skipMenu: React.ReactNode}) {
  const people = r.people || [], roles = (r.roles || []).filter((x: any) => !x.submitted);
  return <SideCard title={r.company}>
    {r.signal?.text && <p>{r.signal.text.slice(0, 280)}</p>}
    {r.reasons?.length > 0 && <p><strong>Why it ranks:</strong> {r.reasons.join(' · ')}</p>}
    <div className="detail-actions">{skipMenu}<a href={record(r.key)}>Company research and notes</a></div>
    {roles.length > 0 && <p><strong>Open roles:</strong> {roles.slice(0, 3).map((x: any, i: number) => <React.Fragment key={x.id}>{i ? ' · ' : ''}<a href={startupApplicationHref(x.id, r.key)}>{x.title}</a></React.Fragment>)}
      {roles.length > 3 && <> · <a href={record(r.key)}>View all roles</a></>}</p>}
    {people.map((person:any)=><div key={person.id} className="detail-actions">
      <a href={personHref(person.id)}>{person.name} · conversation</a>
      {!person.email && <button className="text-button" disabled={busy} onClick={act('hunt'+person.id,
        ()=>call(`/contacts/${person.id}/find-email`,'POST',{}), x=>x.email || x.note)}>Find email with Hunter</button>}
    </div>)}
    <FindSomeone r={r} act={act} busy={busy} open={!people.length}/>
    {r.prep && <div className="su-prep" aria-label="Prepared by Studio"><span className="su-prep-title">Prepared by Studio, {date(r.prep.at)}</span>
      {r.prep.brief && <span className={/^not/.test(r.prep.brief) ? 'off' : ''}>{/^not/.test(r.prep.brief) ? '✗' : '✓'} Company brief {r.prep.brief === 'kept' ? 'up to date' : r.prep.brief === 'built' ? 'written' : 'not written'}</span>}
      {r.prep.founders ? <span>✓ {plural(r.prep.founders, 'founder')} from their YC page</span> : null}
      {r.prep.siteFound ? <span>✓ {plural(r.prep.siteFound, 'person', 'people')} found on their site</span> : null}
      {r.prep.hunter ? <span className={/^found/.test(r.prep.hunter) ? '' : 'off'}>{/^found/.test(r.prep.hunter) ? '✓' : '•'} Hunter: {r.prep.hunter}</span> : null}
      {r.prep.draft ? <span>✓ Draft written</span> : r.prep.note ? <span className="off">• {r.prep.note}</span> : null}</div>}
  </SideCard>;
}

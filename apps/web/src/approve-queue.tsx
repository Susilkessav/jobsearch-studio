// The Approve queue (docs/archive/STARTUP-FLOW.md phase 1): everything waiting on you in one list, one item at a time,
// cleared with a few keys. Follow-ups due first, then today's notes grouped by channel (LinkedIn, then email), then
// applications and startups that still need a person. A missing draft is written on arrival by the same rule-written
// draft as everywhere (POST /contacts/:id/draft); A approves (an email goes in the next sending window: still your
// one-by-one approval), E edits in place, S skips, → and ← move. Nothing is sent by opening the queue.
import React, {useEffect, useMemo, useRef, useState} from 'react';
import {startupApplicationHref} from './startup-links.ts';
import {OneAtATime} from './pieces.tsx';
import {call} from './call.ts';
import {copyMessage, recordMessage} from './outreach-actions.tsx';
import {EmailSchedule} from './email-schedule.tsx';
import {personHref} from '../../../packages/contracts/src/studio-links.ts';
import {draftAsk} from './startup-card.tsx';
import {Stronger} from './draft-stronger.tsx';

const SKIP: [string, string][] = [['not_fit', 'Not a fit for me'], ['not_startup', 'Not a startup'], ['no_us_role', 'No US role'], ['not_hiring', 'Not hiring'], ['know_them', 'I already know them'], ['other', 'Another reason']];
// Later is kept for the rest of the day in this browser (it came back on every reload), so the queue moves on.
const laterKey = () => `aq-later-${new Date(Date.now() - 6 * 3_600_000).toDateString()}`;
export const laterToday = (): string[] => { try { return JSON.parse(localStorage.getItem(laterKey()) || '[]'); } catch { return []; } };
const putLater = (id: string) => { try { localStorage.setItem(laterKey(), JSON.stringify([...new Set([...laterToday(), id])])); } catch { /* kept for this visit only */ } };
// Items that only wait (a follow-up, news, a referral, their reply): S leaves them for later and never closes the startup.
const waits = (kind?: string) => kind === 'follow' || kind === 'news' || kind === 'referral' || kind === 'reply';
export const MIN: Record<string, number> = {referral: 2, news: 6, reply: 3, follow: 2, reach: 2, apply: 6, find: 4};
const when = (t: number) => new Date(t).toLocaleString(undefined, {weekday: 'short', hour: 'numeric', minute: '2-digit'});
type Item = {id: string; kind: 'reply' | 'referral' | 'news' | 'follow' | 'reach' | 'apply' | 'find'; r: any; p?: any; ask?: any; channel?: 'email' | 'linkedin'};

// What needs you, in the order you'd do it.
// Notes held by the spacing rule, to say so rather than hide them.
export const heldItems = (d: any) => d.today.filter((r: any) => r.stage === 'today' && r.hold && !r.steps.find((s: any) => s.key === 'reach')?.done);
export function queueItems(d: any): Item[] {
  // Replies first (phase 5): their message is the last word, so your answer is what's waiting.
  const seen = new Set<string>(), reply: Item[] = [];
  for (const r of [...d.followups, ...d.today, ...(d.inMotion || [])]) if (r.awaiting && !seen.has(r.key)) { seen.add(r.key);
    const p = r.people.find((x: any) => x.id === r.awaiting.contactId) || {id: r.awaiting.contactId, name: r.awaiting.name, role: r.awaiting.role, email: r.awaiting.channel === 'email', profileUrl: null, draft: null};
    reply.push({id: `y:${r.key}`, kind: 'reply', r, p, channel: r.awaiting.channel === 'email' ? 'email' : 'linkedin'}); }
  // A referral to check on, or to thank for (phase 10).
  const refs: Item[] = [];
  for (const r of [...d.followups, ...d.today, ...(d.inMotion || [])]) if (r.referral?.due && !seen.has(r.key) && !refs.some(x => x.r.key === r.key))
    refs.push({id: `f2:${r.key}:${r.referral.due.kind}`, kind: 'referral', r, p: r.people.find((x: any) => x.id === r.referral.contactId) || null});
  // A new fitting role at a startup you're already working (phase 6): apply, then let your contact know.
  const news: Item[] = (d.inMotion || []).filter((r: any) => r.roleNews && !seen.has(r.key)).map((r: any) => ({id: `n:${r.key}`, kind: 'news', r, p: r.people.find((x: any) => x.written) || null}));
  const follow: Item[] = d.followups.filter((r: any) => !seen.has(r.key)).map((r: any) => {
    const p = r.people.find((x: any) => x.id === r.person?.id && x.written);
    // A removed or bounced contact must never redirect the follow-up to someone else.
    if (!p) return {id:`f:${r.key}`,kind:'find',r};
    const channel = r.followChannel || (p?.email ? 'email' : 'linkedin'); return {id: `f:${r.key}`, kind: 'follow', r, p, channel, ask: p && !r.followLimit && {intent: 'follow_up', channel}}; });
  const open = d.today.filter((r: any) => r.stage === 'today'), reach: Item[] = [], apply: Item[] = [], find: Item[] = [];
  for (const r of open) {
    const a = r.steps.find((s: any) => s.key === 'apply'), w = r.steps.find((s: any) => s.key === 'reach'), p = r.people.find((x: any) => !x.written);
    if (a && !a.done) apply.push({id: `a:${r.key}`, kind: 'apply', r});
    if (w && !w.done) {
      if (r.hold) continue; // a second note to the same company waits (phase 7): listed as held
      if (!p) find.push({id: `x:${r.key}`, kind: 'find', r});
      else { const channel = p.email ? 'email' : 'linkedin';
        reach.push({id: `r:${r.key}`, kind: 'reach', r, p, channel, ask: channel === 'email' ? draftAsk(r, 'email') : r.path === 'B' ? draftAsk(r, 'linkedin') : null}); }
    }
  }
  const byChannel = (x: Item) => x.channel === 'linkedin' ? 0 : 1;
  return [...reply, ...refs, ...news, ...follow, ...reach.sort((a, b) => byChannel(a) - byChannel(b)), ...apply, ...find];
}

export function ApproveQueue({d, reload, close, target}: {target?:{key:string}; d: any; reload: () => Promise<void>; close: () => void}) {
  const items = useMemo(() => queueItems(d), [d]), held = heldItems(d);
  const [done, setDone] = useState<Record<string, string>>(() => Object.fromEntries(laterToday().map(id => [id, 'later'])));
  const [at, setAt] = useState(() => Math.max(0,items.findIndex(x=>x.r.key===target?.key))), [edit, setEdit] = useState<{body: string; subject: string} | null>(null);
  const [busy, setBusy] = useState(''), [note, setNote] = useState(''), [skipping, setSkipping] = useState(false), drafting = useRef<Set<string>>(new Set());
  const left = items.filter(x => !done[x.id]), cur = left[Math.min(at, left.length - 1)];
  useEffect(() => {
    if (!target) return;
    const chosen = items.find(x=>x.r.key===target.key);
    if (!chosen) return;
    setDone(previous => { const next={...previous}; delete next[chosen.id]; return next; });
    setAt(items.filter(x=>!done[x.id] || x===chosen).indexOf(chosen));
  },[target]);
  const message = cur && ['follow','reach','reply'].includes(cur.kind);
  const draft = message ? cur.p?.draft : null;
  useEffect(()=>{ setEdit(null); setSkipping(false); },[cur?.id,draft?.id]);
  const run = async (name: string, fn: () => Promise<any>, after?: (x: any) => string, finish = true) => {
    setBusy(name); setNote('');
    try { const x = await fn(); if (after) setNote(after(x)); if (finish && cur && name!=='sent' && name!=='applied') setDone(m => ({...m, [cur.id]: name})); setEdit(null); setSkipping(false); await reload(); }
    catch (e) { setNote((e as Error).message); } finally { setBusy(''); }
  };
  // A missing draft is written when its item comes up (once).
  useEffect(() => { if (!message || !cur?.p || draft || drafting.current.has(cur.id)) return;
    if (cur.kind === 'reply') { drafting.current.add(cur.id); void run('draft', () => call(`/contacts/${cur.p.id}/reply-draft`, 'POST', {}), undefined, false); return; }
    if (cur.ask && (cur.kind === 'follow' ? cur.p.written : !cur.p.written)) {
    drafting.current.add(cur.id); void run('draft', () => call(`/contacts/${cur.p.id}/draft`, 'POST', cur.ask), undefined, false); } }, [cur?.id, !!draft]);
  // The reply kit (phase 5): saved replies, your scheduling link and links, put into the draft in one click; a reply
  // with [brackets] left can't be approved, so a placeholder never goes out.
  const [kit, setKit] = useState<any>(null), [prep, setPrep] = useState<any>(null), [showPrep, setShowPrep] = useState(false);
  useEffect(() => { void call('/startups/reply-kit').then(setKit).catch(() => {}); }, []);
  useEffect(() => { setPrep(null); setShowPrep(false); }, [cur?.id]);
  const text = edit?.body ?? draft?.body ?? '', brackets = (text.match(/\[[^\]]+\]/g) || []);
  const insert = (snippet: string) => { if (!draft) return; const body = edit?.body ?? draft.body, at = body.search(/\[[^\]]+\]/);
    const next = at >= 0 ? body.replace(/\[[^\]]+\]/, snippet) : body.replace(/(\n\n(Thanks|Best|Cheers)[^\n]*\n[^\n]*\s*)?$/, (m: string) => `\n\n${snippet}${m}`);
    setEdit({body: next, subject: edit?.subject ?? draft.subject ?? ''}); };
  const togglePrep = () => { if (!cur) return; setShowPrep(x => !x); if (!prep) void call(`/startups/${encodeURIComponent(cur.r.key)}/prep`).then(x => setPrep(x.prep)).catch(() => {}); };

  const approve = () => { if (!cur || busy) return;
    if (draft && brackets.length) { setNote(`Fill ${brackets.length === 1 ? 'the [bracket]' : `the ${brackets.length} [brackets]`} first: ${brackets.join(', ')}. Use a saved reply below, or press E and type it.`); return; }
    if (cur.kind === 'referral') { location.hash = cur.p ? personHref(cur.p.id) : `#startups/${encodeURIComponent(cur.r.key)}`; return; }
    if (cur.kind === 'news') { location.hash = startupApplicationHref(cur.r.roleNews.id,cur.r.key); return; }
    if (cur.kind === 'apply') { location.hash = startupApplicationHref(cur.r.roles.find((x: any) => !x.submitted)?.id || '',cur.r.key); return; }
    if (cur.kind === 'find') { location.hash = `#startups/${encodeURIComponent(cur.r.key)}`; return; }
    if (!draft) { if (cur.p?.profileUrl) window.open(cur.p.profileUrl, '_blank', 'noreferrer'); else if (cur.p) location.hash = personHref(cur.p.id); return; }
    // A draft (A did nothing here). LinkedIn: copy it and open their profile; you send it there, then press Y.
    // Email: approving is the schedule's own button, so A points at it rather than sending anything itself.
    if (draft.send) { setNote(`Already approved: ${draft.send.state}. See the Outbox.`); return; }
    if (draft.channel === 'linkedin') { copyDraft(); if (cur.p?.profileUrl) window.open(cur.p.profileUrl, '_blank', 'noreferrer'); return; }
    setNote('Read the email, then press Review email schedule below and Approve & schedule. Nothing goes before that.');
  };
  const confirmSent = () => {
    if (draft && confirm(`Record that you already sent this message to ${cur.p.name}?`))
      void run('sent',()=>recordMessage(draft.id,'sent'),()=> 'Recorded as sent.');
  };
  const sent = confirmSent;
  const copyDraft = () => draft && void run('copy',()=>copyMessage(draft),()=> 'Copied. Send it yourself, then mark it sent.',false);
  const skip = (reason: string) => cur && void run('skip', async () => { if (waits(cur.kind)) putLater(cur.id); else await call(`/startups/${encodeURIComponent(cur.r.key)}/skip`, 'POST', {reason}); },
    () => waits(cur.kind) ? `${cur.r.company}: left for later today.` : `${cur.r.company} skipped; the next startup takes its place.`);
  const referral = (step: string, contactId?: string) => cur && void run('ref' + step, () => call(`/startups/${encodeURIComponent(cur.r.key)}/referral`, 'POST', {step, ...(contactId ? {contactId} : {})}),
    () => step === 'promised' ? `Noted: ${cur.p?.name || 'they'} will refer you. Studio checks in 3 days.` : step === 'confirmed' ? 'Great: now thank them.' : 'Thanked. Referral done.', step !== 'promised');
  const applied = () => { const role = cur?.kind === 'news' ? cur.r.roleNews : cur?.r.roles.find((x: any) => !x.submitted); if (role) void run('applied', () => call(`/jobs/${encodeURIComponent(role.id)}/submitted`, 'POST', {evidence: 'user_report'}), () => `Recorded: applied to ${role.title}.`); };

  useEffect(() => { const key = (e: KeyboardEvent) => {
    if (!location.hash.startsWith('#startups') || !(e.target instanceof HTMLElement) || !e.target.closest('.aq')) return;
    if (e.repeat || (e.key==='Enter' && e.target.closest('button,a,summary'))) return;
    if (e.target instanceof HTMLElement && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) { if (e.key === 'Escape') setEdit(null); return; }
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (skipping && /^[1-6]$/.test(e.key)) { e.preventDefault(); skip(SKIP[Number(e.key) - 1][0]); return; }
    const k = e.key.toLowerCase();
    if (k === 'a' || k === 'enter') { e.preventDefault(); approve(); }
    else if (k === 'e' && draft) { e.preventDefault(); setEdit({body: draft.body, subject: draft.subject || ''}); }
    else if (k === 's') { e.preventDefault(); if (waits(cur?.kind)) skip('later'); else setSkipping(!skipping); }
    else if (k === 'y') { e.preventDefault(); if (cur?.kind === 'referral') referral(cur.r.referral.due.kind === 'check' ? 'confirmed' : 'thanked'); else if (cur?.kind === 'apply' || cur?.kind === 'news') applied(); else if (draft?.channel === 'linkedin') sent(); }
    else if (k === 'r' && cur?.kind === 'reply') { e.preventDefault(); referral('promised', cur.p?.id); }
    else if (k === 'arrowright' || k === 'n') { e.preventDefault(); setAt(i => Math.min(i + 1, left.length - 1)); setEdit(null); setSkipping(false); setNote(''); }
    else if (k === 'arrowleft') { e.preventDefault(); setAt(i => Math.max(i - 1, 0)); setEdit(null); setSkipping(false); setNote(''); }
    else if (k === 'p' && cur?.kind === 'reply') { e.preventDefault(); togglePrep(); }
    else if (k === 'o' && cur) { location.hash = `#startups/${encodeURIComponent(cur.r.key)}`; }
    else if (k === 'escape') close();
  }; window.addEventListener('keydown', key); return () => window.removeEventListener('keydown', key); });

  const minutes = left.reduce((n, x) => n + MIN[x.kind], 0), total = items.length, cleared = total - left.length;
  if (!cur) return <section className="one aq-done" aria-label="Approve queue"><h2>All clear</h2>
    <p>{total ? `You cleared ${total} ${total === 1 ? 'item' : 'items'}. Replies and follow-ups will show up here when they're due.` : 'Nothing is waiting on you right now.'}{held.length ? ` ${held.length} held for now (spacing between notes to the same company).` : ''}</p>
    <button type="button" className="secondary" onClick={close}>Back to Startups</button></section>;
  const title = cur.kind === 'referral' ? (cur.r.referral.due.kind === 'check' ? `Check ${cur.r.referral.name}'s referral went in` : `Thank ${cur.r.referral.name}`) : cur.kind === 'news' ? `New role at ${cur.r.company}: ${cur.r.roleNews.title}` : cur.kind === 'reply' ? `Answer ${cur.p?.name || cur.r.company}` : cur.kind === 'follow' ? `Follow up with ${cur.p?.name || cur.r.company}` : cur.kind === 'reach' ? `Write to ${cur.p.name}` : cur.kind === 'apply' ? 'Apply to the role' : 'Find someone to write to';
  const primary = cur.kind === 'referral' ? (cur.p ? `Open the conversation with ${cur.p.name}` : 'Open the startup') : cur.kind === 'apply' || cur.kind === 'news' ? 'Open the job' : cur.kind === 'find' ? 'Open the startup' : busy === 'draft' ? 'Writing the draft…'
    : cur.p?.profileUrl ? 'Open LinkedIn and use ✦ Studio draft' : `Open ${cur.p?.name || 'the person'}`;
  return <div className="aq" tabIndex={0}><OneAtATime label="Approve queue" page={String(cleared + at)} at={cleared + Math.min(at, left.length - 1) + 1} total={total} keys={`the letter on each button, ← and →, Esc closes · about ${minutes} min left`} message={note || undefined} about={<>
      <p className="aq-kind">{cur.kind === 'referral' ? `Referral · ${cur.r.company}` : cur.kind === 'news' ? `News · ${cur.r.company}` : cur.kind === 'reply' ? `They replied · ${cur.r.company}` : cur.kind === 'follow' ? `${cur.r.nextDue?.label || 'Follow-up'} · ${cur.r.company}` : cur.kind === 'reach' ? `${cur.channel === 'email' ? 'Email' : 'LinkedIn'} · ${cur.r.company}` : cur.r.company} · about {MIN[cur.kind]} min</p>
      <h2>{title}</h2>
      {cur.p && <p className="aq-who">{cur.p.name}{cur.p.role ? `, ${cur.p.role}` : ''}{cur.p.mutual ? ` · ${cur.p.mutual.startsWith('school:') ? `same school: ${cur.p.mutual.slice(7)}` : `also worked at ${cur.p.mutual.split(':')[1]}`}` : ''}{cur.p.email ? ' · email' : ''}{cur.p.profileUrl ? ' · LinkedIn' : ''}</p>}
      {cur.r.reasons?.length > 0 && <p className="aq-why">{cur.r.reasons.slice(0, 3).join(' · ')}</p>}
    </>} actions={<>
      {(!draft || (!draft.send && draft.channel === 'linkedin')) && <button type="button" className="primary" data-do="go" disabled={!!busy} onClick={approve}><kbd>A</kbd> {draft ? 'Copy and open LinkedIn' : primary}</button>}
      {draft && !draft.send && <>
        {edit && <button disabled={!!busy} onClick={()=>void run('save',()=>call(`/messages/${draft.id}`,'PUT',edit),()=> 'Draft saved.',false)}>Save edit</button>}
        <button disabled={!!busy || !!edit} onClick={copyDraft}>Copy draft</button>
        {draft.channel==='email' && <EmailSchedule key={draft.id} id={draft.id} disabled={!!busy || !!edit || !!brackets.length} saved={reload}/>}
        {draft.channel==='linkedin' && cur.p.profileUrl && <a href={cur.p.profileUrl} target="_blank" rel="noreferrer">Open LinkedIn ↗</a>}
      </>}
      {draft && !draft.send && <button type="button" className="secondary" disabled={!!busy} onClick={() => setEdit(edit ? null : {body: draft.body, subject: draft.subject || ''})}><kbd>E</kbd> {edit ? 'Stop editing' : 'Edit'}</button>}
      {draft?.channel === 'linkedin' && <button type="button" className="secondary" disabled={!!busy || !!edit} onClick={sent}><kbd>Y</kbd> I sent it</button>}
      {(cur.kind === 'apply' || cur.kind === 'news') && <button type="button" className="secondary" disabled={!!busy} onClick={applied}><kbd>Y</kbd> I already applied</button>}
      {cur.kind === 'reply' && <button type="button" className="secondary" aria-pressed={showPrep} onClick={togglePrep}><kbd>P</kbd> Prepare for the call</button>}
      {cur.kind === 'reply' && <button type="button" className="secondary" disabled={!!busy} onClick={() => referral('promised', cur.p?.id)}><kbd>R</kbd> They'll refer me</button>}
      {cur.kind === 'referral' && <button type="button" className="secondary" disabled={!!busy} onClick={() => referral(cur.r.referral.due.kind === 'check' ? 'confirmed' : 'thanked')}><kbd>Y</kbd> {cur.r.referral.due.kind === 'check' ? 'It went in' : 'Thanked'}</button>}
      <button type="button" className="secondary" data-do={waits(cur.kind) ? 'later' : 'skip'} disabled={!!busy} onClick={() => waits(cur.kind) ? skip('later') : setSkipping(!skipping)}><kbd>S</kbd> {waits(cur.kind) ? 'Later' : 'Skip startup'}</button>
      <button type="button" className="text-button" disabled={at === 0} onClick={() => { setAt(i => Math.max(i - 1, 0)); setEdit(null); }}><kbd>←</kbd> Back</button>
      <button type="button" className="secondary" data-do="later" disabled={at >= left.length - 1} onClick={() => { setAt(i => Math.min(i + 1, left.length - 1)); setEdit(null); }}>Next <kbd>→</kbd></button>
      <button type="button" className="text-button" onClick={close}>Close (Esc)</button>
    </>}>
    <div className="aq-body">
      {skipping && <div className="aq-skip" role="group" aria-label="Why skip"><span>Why skip {cur.r.company}?</span>{SKIP.map(([v, l], i) => <button key={v} type="button" className="secondary" disabled={!!busy} onClick={() => skip(v)}><kbd>{i + 1}</kbd> {l}</button>)}</div>}
      {cur.kind === 'reply' && <blockquote className="aq-theirs"><span>{cur.r.awaiting.name} wrote, {new Date(cur.r.awaiting.at).toLocaleDateString(undefined, {month: 'short', day: 'numeric'})}</span>
        {cur.r.awaiting.body || 'Studio has no text of their reply: open the conversation to read it.'}</blockquote>}
      {cur.kind === 'reply' && showPrep && <div className="aq-prep">{!prep ? 'Loading…' : <>
        <strong>For a call with {cur.p?.name} at {prep.company}</strong>
        {prep.facts.length > 0 && <ul>{prep.facts.map((f: any) => <li key={f.fact}><b>{f.fact}</b>: {f.value}</li>)}</ul>}
        {prep.post && <p><b>Their post:</b> {prep.post}</p>}
        {prep.askThem.length > 0 && <><b>Questions you could ask</b><ul>{prep.askThem.map((q: string) => <li key={q}>{q}</li>)}</ul></>}
        <a href={`#startups/${encodeURIComponent(cur.r.key)}`}>Full research and notes</a></>}</div>}
      {cur.kind === 'referral' && <p className="aq-hint">{cur.r.referral.due.kind === 'check' ? `${cur.r.referral.name} offered to refer you on ${new Date(cur.r.referral.at).toLocaleDateString(undefined, {month: 'short', day: 'numeric'})}. A short note asking if it went through, or an email from their hiring system, tells you.` : `${cur.r.referral.name}'s referral went in. A two-line thank-you keeps the door open, whatever happens.`}</p>}
      {(cur.kind === 'reach' || cur.kind === 'find') && cur.r.replyOnPost && <p className="aq-post">They asked for replies on their post: <a href={cur.r.signal?.url} target="_blank" rel="noreferrer">open it and reply there first ↗</a></p>}
      {cur.kind === 'news' && <p className="aq-hint">Posted {new Date(cur.r.roleNews.at).toLocaleDateString(undefined, {month: 'short', day: 'numeric'})}. {cur.p ? `You've already written to ${cur.p.name}: apply, then let them know there's a role you've applied to.` : 'Apply, then tell someone there.'}</p>}
      {cur.kind === 'apply' && <ul className="aq-roles">{cur.r.roles.filter((x: any) => !x.submitted).map((x: any) => <li key={x.id}>{x.title}</li>)}</ul>}

      {cur.kind === 'find' && <p className="aq-hint">No one there has an address or LinkedIn yet. Open the startup to search LinkedIn for its founders, its team page or the post, and add someone.</p>}
      {draft && (edit ? <div className="aq-edit">
          {draft.channel === 'email' && <input aria-label="Subject" value={edit.subject} onChange={e => setEdit({...edit, subject: e.target.value})}/>}
          <textarea aria-label="Draft" rows={10} value={edit.body} onChange={e => setEdit({...edit, body: e.target.value})} autoFocus/>
          <p className="aq-hint">Save the edit before copying or scheduling.</p></div>
        : <div className="aq-draft">{draft.subject && <strong>{draft.subject}</strong>}<pre>{draft.body}</pre>
          {draft.send && <p className="aq-hint">{draft.send.state} · {draft.send.reason || when(draft.send.dueAt)} · <a href="#startups/outbox">Outbox</a></p>}</div>)}
      {draft && !draft.send && <Stronger key={draft.id} messageId={draft.id} body={edit?.body ?? draft.body} use={text => setEdit({body: text, subject: edit?.subject ?? draft.subject ?? ''})}/>}
      {draft && kit && (cur.kind === 'reply' || brackets.length > 0) && <div className="aq-kit" role="group" aria-label="Put into the reply">
        <span>{brackets.length ? `Fill ${brackets.length === 1 ? 'the [bracket]' : `${brackets.length} [brackets]`} with:` : 'Add:'}</span>
        {kit.scheduling && <button type="button" className="secondary" onClick={() => insert(`Here's my calendar to pick a time that works for you: ${kit.scheduling}`)}>My scheduling link</button>}
        {kit.saved.map((x: any) => <button key={x.label} type="button" className="secondary" onClick={() => insert(x.text)}>{x.label}</button>)}
        {kit.links.map((x: any) => <button key={x.label} type="button" className="text-button" onClick={() => insert(x.text)}>{x.label}</button>)}
        {!kit.scheduling && !kit.saved.length && <a href="#outreach">Add your scheduling link and saved replies</a>}
      </div>}
      {cur.kind==='follow' && cur.r.followLimit && <p className="aq-hint">Two emails already sent. Check the conversation in People.</p>}
      {message && cur.p && !cur.r.followLimit && !draft && busy !== 'draft' && <p className="aq-hint">{cur.ask ? 'No draft could be written yet.' : `A LinkedIn note about a job is written on their profile: open it and press ✦ Studio draft.`} <a href={personHref(cur.p.id)}>Open {cur.p.name}</a></p>}
      {held.length > 0 && <p className="aq-held">Held for now: {held.map((r: any) => `${r.company} (${r.hold.why}, until ${when(r.hold.until)})`).join(' · ')}</p>}
    </div>
  </OneAtATime></div>;
}

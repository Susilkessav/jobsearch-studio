import {tone} from './tones.ts';
import {BETA} from './beta.ts';
import {EmailSchedule} from './email-schedule.tsx';
import {startupApplicationHref, startupHref} from './startup-links.ts';
import {personHref} from '../../../packages/contracts/src/studio-links.ts';
import {copyMessage, recordMessage, FollowupActions, type Followup} from './outreach-actions.tsx';
import {approveStandingAnswer} from './answer-field.tsx';
import React, {useEffect, useRef, useState} from 'react';
import {call} from './call.ts';
import {useLive} from './live.ts';
import {FindBar, FirstFew, Fold, Group} from './find.tsx';
import {Choice, Columns, FoldRow, PageTabs, Row, Section, SettingRow, SideCard, useWide} from './pieces.tsx';
import {DeckSettings} from './deck.tsx';
import {matches as textMatches, shortRole} from './find-rules.ts';
import {clock, dayOf, dayTime} from './dates.ts';

// People, startup targets and the Apply queue share Studio's recorded actions.
export function useAction(reload: () => Promise<void>) {
  const [busy, setBusy] = useState(''), [msg, setMsg] = useState('');
  const act = (name: string, fn?: () => Promise<any>, done?: (d: any) => string) => async () => {
    setBusy(name); setMsg('');
    try { const d = await fn?.(); if (done) setMsg(done(d)); await reload(); }
    catch (e) {
      const lost = e instanceof TypeError && /fetch|network/i.test(e.message);
      setMsg(lost ? 'Connection to Studio was lost. The action may have completed; check the refreshed record before trying again.' : (e as Error).message);
      if (lost) await reload().catch(() => {}); // read back a result that may have been saved before the connection broke
    } finally { setBusy(''); }
  };
  return {busy, msg, act};
}
const REL = ['known', 'referral', 'recruiter', 'hiring_manager', 'public', 'unverified'];

// Job templates remain available alongside contact-specific drafts.
export function Templates({jobId, company, applied}: {jobId: string; company: string; applied?: boolean}) {
  const [t, setT] = useState<any>(null), load = async () => setT(await call(`/jobs/${jobId}/outreach/templates`)), {busy, msg, act} = useAction(load);
  const [copied, setCopied] = useState(''); // before the early return: hooks run in the same order every render
  useEffect(() => { void load(); }, [jobId]);
  useLive(load, jobId);
  if (!t) return null;
  const ready = t.templates?.filter((x: any) => x.note).length || 0;
  // The clipboard API refuses when the page isn't focused; the old copy command still works then.
  const copy = async (s: string, what: string) => { let ok = true; try { await navigator.clipboard.writeText(s); } catch { const a = document.createElement('textarea'); a.value = s; a.style.position = 'fixed'; a.style.opacity = '0'; document.body.appendChild(a); a.select(); ok = document.execCommand('copy'); a.remove(); } setCopied(ok ? `Copied the ${what}.` : 'Copy failed: select the text and copy it yourself.'); };
  return <Section title="Message templates" say={
    t.writing || busy === 't' ? 'Being written now…'
      : t.templates ? ready ? `Ready (${ready}), written ${dayTime(t.at)}`
        : 'None passed the checks' : 'None yet'}>
    <div><strong>{BETA ? 'Who to ask about it' : 'Who to message on LinkedIn'}</strong> (people at {company} now):<FindPeople company={company} open/></div>
    {!t.templates && <p>{applied ? 'None since you applied. New ones say you applied. ' : 'None yet. '}Write templates for this job (a fellow alum, an ex-colleague, a recruiter, an engineer and others): the model takes a minute or two.</p>}
    {t.templates?.map((x: any) => <div key={x.kind} style={{borderTop: '1px solid var(--border)', paddingTop: 8}}><strong>{x.label}</strong>
      {x.note ? <>
        {x.fallback && <p className="muted-line">A short, checked template is shown because the model draft failed its checks.</p>}
        <p style={{whiteSpace: 'pre-wrap'}}>{x.note} <small>({x.note.length}/300)</small> <button className="text-button" onClick={() => void copy(x.note, `${x.label} note`)}>Copy note</button></p>
        {x.subject && <p><small>Subject:</small> {x.subject} <button className="text-button" onClick={() => void copy(x.subject, `${x.label} subject`)}>Copy subject</button></p>}
        <p style={{whiteSpace: 'pre-wrap'}}>{x.message} <button className="text-button" onClick={() => void copy(x.message, `${x.label} message`)}>Copy message</button></p>
        {x.reason && <small>Why them: “{x.reason}”</small>}</> : <p role="alert">Not kept: {x.problems.join('; ')}. Write this one yourself.</p>}</div>)}
    <div className="detail-actions"><button className="secondary" disabled={!!busy}
      onClick={act('t', () => call(`/jobs/${jobId}/outreach/templates`, 'POST', {}), d => {
        const n = d.templates.filter((x: any) => x.note).length;
        return n ? `${n} templates ready to review and copy.` : 'No templates passed the checks. See the reasons above.';
      })}>{busy === 't' ? 'Writing (a minute or two)…' : t.templates ? 'Write them again' : 'Write templates'}</button></div>
    {!BETA && <p className="muted-line">Write in People or open a LinkedIn message or connection note and use <strong>✦ Studio draft</strong> (Alt+Shift+D).</p>}
    {(copied || msg) && <p role="status">{copied || msg}</p>}
  </Section>;
}

// On a job's overview: other applications to the same company in 30 days, and the choices when it's over the limit.
export function CompanyLimit({jobId}: {jobId: string}) {
  const [d, setD] = useState<any>(null), load = async () => setD(await call(`/jobs/${jobId}/company-limit`)), {busy, msg, act} = useAction(load);
  useEffect(() => { void load(); }, [jobId]);
  if (!d || !d.others.length) return null;
  const when = dayOf;
  const fit = (f: number | null) => f === null ? '' : ` · fit ${f}/100`;
  return <div className="checklist" role={d.over ? 'alert' : undefined}><strong>{d.over ? `Over the limit: ${d.others.length} ${d.company} applications already` : d.override ? `Applying anyway (${d.others.length} other ${d.company} application${d.others.length === 1 ? '' : 's'})` : `Also at ${d.company}`}</strong>
    <ul>{d.others.map((o: any) => <li key={o.jobId}>{o.title} · {o.state === 'submitted' ? `sent ${when(o.at)}` : o.state.replace('_', ' ')}{fit(o.fit)}
      {d.over && d.betterThan.includes(o.jobId) && <> <button className="text-button" disabled={!!busy} onClick={act('s' + o.jobId, () => call(`/jobs/${jobId}/company-limit`, 'POST', {action: 'swap', otherId: o.jobId}), () => `Swapped: ${o.title} is out of the queue, this one is in.`)}>Swap for this one (fits better{fit(d.fit)})</button></>}</li>)}</ul>
    {d.over && <><p>Studio suggests at most {d.limit} applications per company in 30 days: more can look unfocused. Auto-apply holds this one.</p>
      <div className="detail-actions"><button className="secondary" disabled={!!busy} onClick={act('o', () => call(`/jobs/${jobId}/company-limit`, 'POST', {action: 'override'}), () => 'Auto-apply will send this one too.')}>Apply anyway</button></div></>}
    {msg && <p role="status">{msg}</p>}
  </div>;
}

export function FindPeople({company, open}: {company: string; open?: boolean}) {
  const [links, setLinks] = useState<any[] | null>(null);
  useEffect(() => { if (open) void call(`/people/links?company=${encodeURIComponent(company)}`).then(d => setLinks(d.links)); }, [company, open]);
  if (!links && open) return null;
  if (!links) return <button className="text-button" onClick={() => void call(`/people/links?company=${encodeURIComponent(company)}`).then(d => setLinks(d.links))}>Find people</button>;
  const groups = [...new Set(links.map(l => l.group))];
  return <div className="provenance">{groups.map(g => <p key={g}><strong>{g}:</strong> {links.filter(l => l.group === g).map(l => <React.Fragment key={l.url}><a href={l.url} target="_blank" rel="noreferrer">{l.label} ↗</a>{' '}</React.Fragment>)}</p>)}
    <p>Open a search and verify the person.{!BETA && <> For a job, write LinkedIn notes with <strong>✦ Studio draft</strong> in their message or connection note. People drafts emails, and LinkedIn notes for a company with no posted job.</>}</p></div>;
}

// "reach_out" and "linkedin" as people write them.
const word = (s: string) => s[0].toUpperCase() + s.slice(1).replace('_', ' ');
const channelName = (s: string) => s === 'linkedin' ? 'LinkedIn' : word(s);
export function AddPerson({company, done, name = '', email = '', openContact = false}: {company?: string; done: () => Promise<void>; name?: string; email?: string; openContact?: boolean}) {
  const blank = {company: company || '', name, role: '', email, profileUrl: '', relationship: 'public'};
  const [p, setP] = useState(blank), {busy, msg, act} = useAction(done);
  const set = (k: string) => (e: any) => setP({...p, [k]: e.target.value});
  return <div className="form-grid">
    {!company && <input aria-label="Company" placeholder="Company" value={p.company} onChange={set('company')}/>}
    <input aria-label="Name" placeholder="Name" value={p.name} onChange={set('name')}/>
    <input aria-label="Role" placeholder="Role (e.g. Engineering Manager)" value={p.role} onChange={set('role')}/>
    <input aria-label="Email" placeholder="Email (only if you know it)" value={p.email} onChange={set('email')}/>
    <input aria-label="LinkedIn or profile link" placeholder="LinkedIn or profile link" value={p.profileUrl} onChange={set('profileUrl')}/>
    <select aria-label="Relationship" value={p.relationship} onChange={set('relationship')}>{REL.map(r => <option key={r} value={r}>{word(r)}</option>)}</select>
    <button className="primary" disabled={!p.name.trim() || !p.company.trim() || !!busy} onClick={act('add', async () => {
      const b = Object.fromEntries(Object.entries(p).filter(([, v]) => v)); const d = await call('/people', 'POST', b);
      if (openContact) location.hash = `people/${encodeURIComponent(p.company)}/${encodeURIComponent(d.id)}`;
      setP(blank); return d;
    }, d => d.merged ? 'Already in People: merged with the existing entry.' : 'Added.')}>Add person</button>
    {msg && <p role="status" className="provenance">{msg}</p>}
  </div>;
}

// The conversation with one person, at the side of the list: what's next, everything said, then what you can do.
// edits: text you typed and haven't saved, kept by the page, so going to another person and back doesn't lose it.
function PersonCard({c, reload, edits, messageId}: {c: any; reload: () => Promise<void>; edits: Record<string, string>; messageId?: string}) {
  const {busy, msg, act} = useAction(reload);
  const [outcome, setOutcome] = useState('reply');
  const [intent, setIntent] = useState(''), [channel, setChannel] = useState(c.email ? 'email' : 'linkedin'), [jobId, setJobId] = useState(c.roles.find((r: any) => r.id === c.job_id)?.id || '');
  const draft = [...c.messages].reverse().find((m: any) => m.direction === 'out' && ['draft', 'copied'].includes(m.state));
  const mine = () => (draft && edits[draft.id]) ?? draft?.body ?? '';
  const [text, setText] = useState(mine); useEffect(() => setText(mine()), [draft?.id]);
  const type = (value: string) => { edits[draft.id] = value; setText(value); };
  const replied = /^They replied/.test(c.next);
  const prior = c.messages.filter((m: any) => m.direction === 'out' && m.sent_at);
  // A LinkedIn note about a job is written on their profile by the ✦ Studio draft button; Studio drafts emails, and LinkedIn notes only for a lead with no job.
  const draftChannel = prior[0]?.channel || (jobId && c.email && c.email_status !== 'bounced' ? 'email' : channel);
  const onLinkedIn = draftChannel === 'linkedin' && !!(prior[0]?.job_id || jobId);
  const canDraft = !onLinkedIn && !c.do_not_contact && !c.messages.some((m: any) => m.direction === 'in') && prior.length < 2;
  const draftIntent = prior.length ? 'follow_up' : intent || (['known', 'referral'].includes(c.relationship) ? 'intro' : jobId ? 'posted_role' : 'hiring_inquiry');
  const safeLink = (url: string | null) => url && /^https?:\/\//i.test(url) ? url : undefined;
  const profile = safeLink(c.profile_url);
  const deliveryPending = draft && c.sends.some((s: any) => s.message_id === draft.id && ['queued', 'held', 'sending', 'unknown'].includes(s.state));
  const target = messageId && c.messages.find((m: any) => m.id === messageId);
  useEffect(() => {
    if (messageId) document.getElementById(`message-${messageId}`)?.scrollIntoView({block: 'nearest'});
  }, [messageId, target]);
  // The newest words are what you answer, so a long conversation opens at its end.
  const said = c.messages.filter((m: any) => m.state === 'sent' || m.direction === 'in'), thread = useRef<HTMLOListElement>(null);
  useEffect(() => { if (thread.current && !messageId) thread.current.scrollTop = thread.current.scrollHeight; }, [said.length]);
  return <SideCard title={c.name}>
    <p>{c.mutual ? `${c.mutual.startsWith('school:') ? 'Same school' : 'Same previous company'}: ${c.mutual.split(':')[1]} · ` : ''}{c.company}{c.role ? ` · ${c.role}` : ''}{word(c.relationship).toLowerCase() !== c.role?.toLowerCase() && ` · ${word(c.relationship)}`}{c.email ? ` · ${c.email} (${c.email_status})` : ''}{profile ? <> · <a href={profile} target="_blank" rel="noreferrer">profile ↗</a></> : ''}</p>
    <p><strong>Next:</strong> {c.next}{c.lastTouch ? ` · last contact ${dayOf(c.lastTouch)}` : ''}</p>
    {/* Everything said, both ways, in order: what you sent (and how Studio knows) and what they answered. */}
    {said.length > 0 && <ol className="timeline" ref={thread} tabIndex={0} aria-label={`Conversation with ${c.name}`}>{said.map((m: any) => {
      const inThread = (() => { try { return !!JSON.parse(m.outreach_evidence || '{}').fromThread; } catch { return false; } })();
      return <li key={m.id} id={`message-${m.id}`} className={m.direction}><small>{dayOf(m.sent_at || m.created_at)} · {m.direction === 'in' ? `${c.name.split(' ')[0]} replied` : `You, ${channelName(m.channel)}`}
        {m.direction === 'out' ? ` · ${c.sends.some((s: any) => s.message_id === m.id && s.state === 'sent') ? 'Gmail confirmed' : inThread ? 'as seen in the LinkedIn thread' : 'reported sent by you'}` : inThread ? ' · from the LinkedIn thread' : ''}</small>
        <div>{m.body}</div></li>; })}</ol>}
    {c.alsoWriting.length > 0 && <p role="alert">You're already writing to {c.alsoWriting.join(', ')} at {c.company}. Check the messages don't overlap before sending another.</p>}
    {draft ? <>
      <textarea id={`message-${draft.id}`} aria-label="Draft" rows={6} value={text} onChange={e => type(e.target.value)}/>
      {draft.evidence && <p className="provenance">{draft.evidence.claimId && <>Candidate evidence {draft.evidence.claimId} · </>}{draft.evidence.excerpt && <>“{draft.evidence.excerpt}” </>}{safeLink(draft.evidence.sourceUrl) && <a href={draft.evidence.sourceUrl} target="_blank" rel="noreferrer">View source ↗</a>}</p>}
      <p className="provenance">{channelName(draft.channel)}{draft.subject ? ` · subject: ${draft.subject}` : ''} · {draft.state === 'copied' ? 'copied, not sent yet' : 'draft'}</p>
      <div className="detail-actions">
        {text !== draft.body && <button className="secondary" disabled={!!busy} onClick={act('save', () => call(`/messages/${draft.id}`, 'PUT', {body: text}), () => 'Saved.')}>Save edit</button>}
        <button className="secondary" disabled={!!busy || deliveryPending || !!c.do_not_contact || text !== draft.body} onClick={act('copy', () => copyMessage(draft), () => 'Copied. Send it in your chosen channel, then mark it sent.')}>Copy draft</button>
        {draft.channel === 'linkedin' && <a href={profile || 'https://www.linkedin.com/messaging/'} target="_blank" rel="noreferrer">Open LinkedIn ↗</a>}
        <button className="secondary" disabled={!!busy || deliveryPending || text !== draft.body} onClick={()=>{if(confirm('Record that you already sent this message?')) void act('sent', () => recordMessage(draft.id, 'sent'), () => 'Recorded as sent by you.')();}}>Mark sent</button>
        {deliveryPending && <a href="#startups/outbox">See delivery in Outbox</a>}
        {draft.channel==='email' && draft.evidence?.intent!=='reply' && c.email && !deliveryPending &&
          <EmailSchedule key={draft.id} id={draft.id} disabled={!!busy || text!==draft.body} saved={async()=>{await reload();}}/>}

      </div></> : canDraft && <div className="form-grid">
      {!prior.length && <>
        <label>Opportunity<select value={jobId} onChange={e => setJobId(e.target.value)}><option value="">Company signal</option>{c.roles.map((r: any) => <option key={r.id} value={r.id}>{r.title}</option>)}</select></label>
        <label>Channel<select value={channel} onChange={e => setChannel(e.target.value)}><option value="linkedin">LinkedIn</option>{c.email && c.email_status !== 'bounced' && <option value="email">Email</option>}</select></label>
        <label>Intent<select value={draftIntent} onChange={e => setIntent(e.target.value)}>
          {['known', 'referral'].includes(c.relationship) && <option value="intro">Warm introduction</option>}
          <option value="posted_role">Question about a posted role</option><option value="hiring_inquiry">Ask about hiring</option><option value="client_idea">Offer freelance help</option></select></label>
      </>}
      <button className="secondary" disabled={!!busy || (draftIntent === 'posted_role' && !jobId)} onClick={act('draft', () => call(`/contacts/${c.id}/draft`, 'POST', {
        intent: draftIntent, channel: draftChannel, ...(jobId && !prior.length ? {jobId} : {}),
      }), () => 'Draft ready for review.')}>{prior.length ? 'Draft a follow-up' : 'Write draft'}</button>
    </div>}
    {/* Their reply: the model drafts your answer for you to edit and send yourself. */}
    {!draft && !c.do_not_contact && replied && <div className="detail-actions"><button className="primary" disabled={!!busy} onClick={act('reply-draft', () => call(`/contacts/${c.id}/reply-draft`, 'POST', {}), () => 'Reply drafted: edit it, copy it, send it yourself, then Mark sent.')}>
      {busy === 'reply-draft' ? 'Drafting reply…' : '✦ Draft a reply'}</button></div>}
    {!BETA && !draft && !c.do_not_contact && onLinkedIn && !replied && <p className="provenance">For this job on LinkedIn: open <a href={profile} target="_blank" rel="noreferrer">their profile ↗</a> and press <strong>✦ Studio draft</strong> in the note or message box.</p>}
    {c.followups?.map((f: Followup) => <Row key={f.id} title={f.note} say={`Due ${dayOf(f.due_at)}`}>
      <FollowupActions followup={f} busy={!!busy} run={act}/></Row>)}
    <FoldRow label={`More for ${c.name}`} title="More" say="Log a reply, email, do not contact"><div className="detail-actions">
      <label>Reply outcome <select value={outcome} onChange={e => setOutcome(e.target.value)}><option value="reply">Reply</option><option value="qualified">Qualified reply</option><option value="referral_offered">Referral offered</option><option value="referred">Referral confirmed</option><option value="screen">Screen scheduled</option></select></label>
      <button className="text-button" disabled={!!busy} onClick={act('reply', () => call(`/contacts/${c.id}/reply`, 'POST', {outcome, ...(prior.at(-1)?.channel ? {channel: prior.at(-1).channel} : {})}), () => 'Reply recorded. Follow-ups for them stopped.')}>Record reply</button>
      <button className="text-button" disabled={!!busy} onClick={act('dnc', () => call(`/contacts/${c.id}`, 'PATCH', {doNotContact: !c.do_not_contact}))}>{c.do_not_contact ? 'Allow contact' : 'Do not contact'}</button>
      {!c.email && !c.do_not_contact && <button className="text-button" disabled={!!busy} onClick={act('find', async () => { let r = await fetch(`/api/v1/contacts/${c.id}/find-email`, {method: 'POST', headers: {'content-type': 'application/json'}, body: '{}'}); let d = await r.json(); if (r.status === 422) { const domain = prompt(d.error); if (!domain) return {found: false}; d = await call(`/contacts/${c.id}/find-email`, 'POST', {domain}); } else if (!r.ok) throw new Error(d.error); return d; }, d => d.found ? `Found ${d.email} (${d.verification === 'valid' ? 'verified' : `${d.verification}: kept as unverified`}).` : d.note || 'Hunter found no address for them.')}>Find email (Hunter)</button>}
      {c.email && c.email_status !== 'confirmed' && <button className="text-button" disabled={!!busy} onClick={act('ok', () => call(`/contacts/${c.id}`, 'PATCH', {emailStatus: 'confirmed'}))}>Email confirmed</button>}
    </div></FoldRow>
    {c.sends.length > 0 && <ul className="provenance">{c.sends.map((s: any) => <li key={s.id}>Email “{s.subject}”: {s.state === 'sent' ? `confirmed by Gmail ${dayTime(s.sent_at)}` : s.state === 'queued' ? `approved, sends ${dayTime(s.due_at)}` : s.state}{s.reason ? ` · ${s.reason}` : ''}
      {s.state === 'unknown' && <><a href="https://mail.google.com/mail/u/0/#sent" target="_blank" rel="noreferrer"> Open Gmail Sent ↗</a><button className="text-button" disabled={!!busy} onClick={() => {
        if (confirm('Did you check Gmail Sent and verify this exact email was not sent?')) void act('resolve' + s.id, () => call(`/sends/${s.id}/not-sent`, 'POST', {verified: true}), () => 'Recorded as not sent.')();
      }}>I verified it was not sent</button></>}
      {['queued', 'held'].includes(s.state) && <button className="text-button" disabled={!!busy} onClick={act('c' + s.id, () => call(`/sends/${s.id}/cancel`, 'POST', {}), () => 'Cancelled.')}>Cancel</button>}</li>)}</ul>}
    {target && target.id !== draft?.id && target.state !== 'sent' && target.direction !== 'in' &&
      <blockquote id={`message-${target.id}`}>{target.subject && <strong>{target.subject}</strong>}{target.body}</blockquote>}
    {messageId && !target && !c.archivedDrafts?.some((m: any) => m.id === messageId) && <p role="status">This message is no longer available.</p>}
    {msg && <p role="status" className="provenance">{msg}</p>}
    {!!c.archivedDrafts?.length && <details className="provenance" open={c.archivedDrafts.some((m: any) => m.id === messageId) || undefined}><summary>Archived LinkedIn drafts ({c.archivedDrafts.length})</summary>
      {c.archivedDrafts.map((archived: {id: string; body: string; subject: string | null; created_at: number}) => <div key={archived.id} id={`message-${archived.id}`}>
        <p>{dayOf(archived.created_at)}{archived.subject && ` · ${archived.subject}`}</p>
        <textarea aria-label="Archived LinkedIn draft" readOnly rows={5} value={archived.body}/>
        <button className="secondary" disabled={!!busy} onClick={act('archive-copy', () => navigator.clipboard.writeText(archived.body), () => 'Archived draft copied.')}>Copy archived draft</button>
      </div>)}
    </details>}
  </SideCard>;
}

// R4: the Sending switch, cap and log. Off until you connect the send-only permission and switch it on.
export function Sending({linked}: {linked?: boolean}) {
  const [d, setD] = useState<any>(null), load = async () => setD(await call('/sending')), {busy, msg, act} = useAction(load);
  useEffect(() => { void load(); }, []);
  if (!d) return null;
  return <FoldRow label="Sending from Gmail" title="Sending from Gmail" linked={linked} say={`${d.mode === 'on' ? `On, up to ${d.cap} a day` : 'Off'}${d.connected ? '' : ' · send permission not connected'}`}>
    {!d.connected && <p>Connect the send-only permission once in Terminal: <code>npm run gmail:connect -- --send</code> (it can send mail and nothing else). Until then, copy drafts and send them yourself.</p>}
    <p>You approve each email exactly as written; edits cancel the approval. Before each send Studio checks again: no reply from them or their company, not Do not contact, not bounced, the job not closed, one conversation per company, under the cap, weekdays 8:00–18:00. A lost confirmation is looked up in Sent, never resent on its own. One follow-up at most, in the same thread.</p>
    {/* Without the send permission it can only be turned off. */}
    <div className="detail-actions"><Choice label="Sending from Gmail" value={d.mode as 'on' | 'off'} options={[['on', 'On'], ['off', 'Off']]} disabled={!!busy || (!d.connected && d.mode !== 'on')}
      set={m => void act(m, () => call('/sending', 'PUT', {mode: m}), () => m === 'on' ? 'Sending is on.' : 'Sending is off: approved emails wait.')()}/>
      <label>Daily cap <input type="number" min={0} max={30} defaultValue={d.cap} style={{width: 60}} onBlur={e => void act('cap', () => call('/sending', 'PUT', {cap: Number(e.target.value)}))()}/></label></div>
    {msg && <p role="status">{msg}</p>}
    {d.sends.length > 0 && <ul>{d.sends.slice(0, 15).map((s: any) => <li key={s.id}>{s.name} · “{s.subject}” · {s.state}{s.reason ? ` (${s.reason})` : ''}</li>)}</ul>}
  </FoldRow>;
}

export function LinkedInLimits() {
  const [d, setD] = useState<any>(null), load = async () => setD(await call('/outreach/linkedin-limits')), {busy, msg, act} = useAction(load);
  useEffect(() => { void load(); }, []);
  if (!d) return null;
  const put = (b: object) => act('l', () => call('/outreach/linkedin-limits', 'PUT', b), () => 'Saved.')();
  return <FoldRow label="LinkedIn limits" title="LinkedIn limits" say={`Notes ${d.notesLimit === null ? 'no limit (Premium)' : `${d.notesUsed} of ${d.notesLimit} this month`} · requests ${d.invitesUsed} of about ${d.invitesLimit} this week`}>
    <p>Studio counts the connection notes and requests it records. Set these estimates to match the limits you see in LinkedIn.</p>
    <div className="detail-actions">
      <label><input type="checkbox" checked={d.premium} disabled={!!busy} onChange={e => void put({premium: e.target.checked})}/> Premium (notes have no limit)</label>
      <label>Notes a month <input type="number" min={0} max={100} defaultValue={d.notesLimit ?? 5} disabled={d.premium} style={{width: 60}} onBlur={e => void put({notesLimit: Number(e.target.value)})}/></label>
      <label>Requests a week <input type="number" min={0} max={500} defaultValue={d.invitesLimit} style={{width: 70}} onBlur={e => void put({invitesLimit: Number(e.target.value)})}/></label></div>
    {msg && <p role="status">{msg}</p>}
  </FoldRow>;
}

// The filters read the server's own wording of a person's next step (nextFor in the server's outreach.ts).
// Needs you first, so People opens on what's due.
const PEOPLE_FILTERS: [string, RegExp][] = [['Reply needed', /^They replied/], ['Follow-up due', /^No reply in/], ['Draft ready', /^(Review the draft|Did you send)/],
  ['To write', /^Write a first/], ['Waiting', /^Wait for/], ['All', /./]];
const groupId = (co: string) => 'people-' + co.toLowerCase().replace(/[^a-z0-9]+/g, '-');
const isDue = (p: any) => /^(They replied|No reply in)/.test(p.next);
// People (phase 4, docs/DASHBOARD-CLEANUP.md): one short row per person and the conversation at the side; it
// opens under the row where there's no room. inline: the job page's list of that company, which has cards of its own.
export function People({company, contactId, messageId, inline}: {company?: string; contactId?: string; messageId?: string; inline?: boolean} = {}) {
  const [people, setPeople] = useState<any[] | null>(null), [on, setOn] = useState<string | null>(contactId || null), edits = useRef<Record<string, string>>({}).current;
  const [search, setSearch] = useState(''), [chosen, setFilter] = useState<string | null>(null), [folded, setFolded] = useState<boolean | null>(null), [only, setOnly] = useState('');
  const wide = useWide() && !inline;
  const load = async () => setPeople((await call(contactId ? `/people?id=${encodeURIComponent(contactId)}` : company ? `/people?company=${encodeURIComponent(company)}` : '/people')).people);
  useEffect(() => { void load(); }, [company, contactId]);
  useLive(load, undefined, 3000);
  const byName = (a: string, b: string) => a.localeCompare(b);
  const companies = [...new Set((people || []).map(p => p.company as string))].sort(byName);
  const found = people?.filter(person => (!contactId || person.id === contactId) && (!only || person.company === only) && textMatches(`${person.name} ${person.company} ${person.role || ''}`, search));
  const count = (re: RegExp) => found?.filter(person => re.test(person.next)).length ?? 0;
  // Opens on the first filter that needs you and has anyone in it; a job page's list opens on everyone there.
  const filter = chosen || (company || contactId ? 'All' : PEOPLE_FILTERS.slice(0, 3).find(([, re]) => count(re))?.[0] || 'All');
  const want = PEOPLE_FILTERS.find(f => f[0] === filter)![1], matches = (found || []).filter(person => want.test(person.next)).sort((a, b) => byName(a.company, b.company));
  const byCompany = new Map<string, any[]>(); for (const c of matches) byCompany.set(c.company, [...(byCompany.get(c.company) || []), c]);
  const roles = (list: any[]) => [...new Set(list.flatMap(p => (p.roles || []).map((r: any) => r.title)))].join(', ');
  const groups = [...byCompany], grouped = filter === 'All' && !company && !contactId;
  const open = folded === null ? groups.length <= 3 : !folded;
  // The person you picked stays at the side after an action moves them out of this filter, so its result can be read.
  const current = people?.find(p => p.id === on) || (wide ? !grouped || open ? matches[0] : undefined : matches.find(p => p.messages.some((m: any) => m.direction === 'out' && ['draft', 'copied'].includes(m.state))));
  const card = (c: any) => <PersonCard key={c.id} c={c} reload={load} edits={edits} messageId={messageId}/>;
  const row = (c: any) => {
    const status = PEOPLE_FILTERS.find(([name, re]) => name !== 'All' && re.test(c.next))?.[0], when = c.next.match(/follow up after ([^)]+)/)?.[1], linked = c.roles.find((r: any) => r.id === c.job_id);
    const about = [!grouped && !company && c.company, c.role && shortRole(c.role)].filter(Boolean).join(' · ');
    return <React.Fragment key={c.id}>
      <Row mark={c.name} tone={/Reply|Follow-up/.test(status || '') ? tone('people') : undefined} current={c.id === current?.id} pick={() => setOn(c.id)} title={<button className="job-title" title={c.next}>{c.name}</button>}
        say={<>{about}{(linked ? [linked] : c.roles.slice(0, 2)).map((r: any, i: number) => <React.Fragment key={r.id}>{(about || i > 0) && ' · '}<a href={`#application/${r.id}`}>{r.title}</a></React.Fragment>)}</>}>
        {status && <span className={`pill ${/Reply|Follow-up/.test(status) ? tone('people') : status === 'Draft ready' ? 'blue' : 'neutral'}`}>{status}{when && status === 'Waiting' ? ` · follow up after ${when}` : ''}</span>}</Row>
      {!wide && c.id === current?.id && card(c)}</React.Fragment>; };
  const show = (name: string) => { setFilter(name); setFolded(null); setOn(null); };
  return <section className="people-page">
    {inline && <h2>People</h2>}
    {(company || contactId) && <p className="list-say">Contacts at {people?.[0]?.company || company} · <a href={contactId && people?.[0]?.company ? `#people/${encodeURIComponent(people[0].company)}` : '#people'}>{contactId && people?.length ? 'Show company contacts' : 'Show everyone'}</a></p>}
    <FindBar label="Find a person" value={search} onChange={setSearch} shown={matches.length} total={people?.length}>
      {companies.length > 6 && !company && <select aria-label="Show one company" value={only} onChange={e => { setOnly(e.target.value); setOn(null); }}><option value="">Every company</option>
        {companies.map(co => <option key={co} value={co}>{co}{people!.some(p => p.company === co && isDue(p)) ? ' ● due' : ''}</option>)}</select>}
      <details className="filters"><summary>Add a person</summary><div className="filters-panel"><AddPerson key={company || ''} company={company} done={load}/></div></details>
      <PageTabs label="People filters" tabs={PEOPLE_FILTERS.map(([name, re]) => ({key: name, name, count: count(re), current: filter === name, open: () => show(name)}))}/>
      {grouped && groups.length > 1 && <button className="secondary" onClick={() => setFolded(open)}>{open ? 'Fold all' : 'Open all'}</button>}
    </FindBar>
    <Columns side={wide && people?.length ? current ? card(current) : <SideCard title="Conversation"><p>Pick a person to see what was said and what to do next.</p></SideCard> : undefined}>
      {people?.length === 0 && <p>No one yet.</p>}
      {!!people?.length && !matches.length && <p role="status">No people match here.</p>}
      {/* Everyone is grouped by company: who you have written to at each, and for which roles. */}
      <div className="job-list"><FirstFew key={filter + only + search} cap={25} rows={!grouped ? matches.map(row) : groups.map(([co, list]) => <Group key={co} id={groupId(co)} open={open} searching={!!search.trim()} title={co}
        sub={<>{list.length} {list.length === 1 ? 'person' : 'people'}{roles(list) && ` · for ${roles(list)}`}</>}
        right={list.some(isDue) ? <span className={`pill ${tone('people')}`}>{list.filter(isDue).length} due</span> : undefined} rows={list.map(row)}/>)}/></div>
      <FoldRow label="How sending works" title="How sending works" say="Nothing goes to anyone until you approve or send it."><p>People you add, one entry per person per company. Studio never looks people up. Copy a draft and send it yourself, then mark it sent{BETA ? '.' : <>; or, with Sending on, approve an email and Studio sends exactly that text after its checks. Sending and LinkedIn limits are in <a href="#outreach">Settings → Outreach</a>.</>}</p></FoldRow>
    </Columns>
  </section>;
}

// focus: a startup's key from #startups/<key> (a search result opens that one row, unfolded).
function isYCLead(lead: {details_json?: string; signal_url?: string}) {
  try { if (JSON.parse(lead.details_json || '{}')?.source === 'yc') return true; } catch {}
  return /^https?:\/\/(?:www\.)?ycombinator\.com\//i.test(lead.signal_url || '');
}

export function Targets({focus, ycRoles}: {focus?: string; ycRoles?: boolean} = {}) {
  const [d, setD] = useState<any>(null), [name, setName] = useState(''), [q, setQ] = useState(''), [all, setAll] = useState(false);
  const [loadError,setLoadError] = useState('');
  const load = async () => {
    try {
      const next = await call('/targets');
      if (!Array.isArray(next?.targets)) throw new Error('Incomplete list of leads.');
      setD(next);
      setLoadError('');
    } catch (e) { setLoadError((e as Error).message); }
  };
  const {busy, msg, act} = useAction(load);
  useEffect(() => { void load(); }, []);
  const available = (d?.targets || []).filter((g:any) => !ycRoles || isYCLead(g) && g.status !== 'skip'
    && g.roles.some((role:any)=>role.verified && !role.submitted));
  const shown = available.filter((g:any) => ycRoles
    ? g.roles.some((role:any)=>role.verified && !role.submitted && textMatches(`${g.company} ${role.title}`,q))
    : (!focus || g.company_key === focus) && textMatches(`${g.company} ${g.status} ${g.next} ${g.signal_text || ''} ${g.roles.map((role:any)=>role.title).join(' ')}`, q));
  return <section aria-label={ycRoles ? 'Open YC roles' : 'Startup leads'}>{ycRoles && <h2>Open YC roles</h2>}
    {loadError && <p role="alert">Could not refresh leads. {loadError} <button className="secondary" onClick={load}>Retry</button></p>}
    {!d && !loadError && <p role="status">Loading leads…</p>}
    {d && !shown.length && <p role="status">{q ? 'No matching leads.' : focus ? 'This company is no longer in the list.' : ycRoles ? 'No verified YC openings in Studio.' : 'No leads yet.'}</p>}
    {ycRoles ? <p className="list-say">Verified openings from YC companies in Studio. Search by company or role.</p> : !focus && <FoldRow label="Add a company" title="Add a company" say="Save one you found, then the signal that makes it worth contacting.">
      <div className="form-grid"><input aria-label="Company" placeholder="Company name or a public alias" value={name} onChange={e => setName(e.target.value)}/>
        <button className="primary" disabled={!name.trim() || !!busy} onClick={act('add', async () => { await call('/targets', 'PUT', {company: name}); setName(''); })}>Add target</button></div>
      <p>Places to look: <a href="https://www.ycombinator.com/jobs" target="_blank" rel="noreferrer">YC jobs ↗</a> · <a href="https://wellfound.com/jobs" target="_blank" rel="noreferrer">Wellfound ↗</a> · <a href="https://jobs.a16z.com/companies" target="_blank" rel="noreferrer">a16z portfolio ↗</a></p></FoldRow>}
    {msg && <p role="status" className="banner notice">{msg}</p>}
    {!focus && <FindBar label={ycRoles ? 'Find a YC role' : 'Find a target'} value={q} onChange={setQ} shown={shown.length} total={available.length}/>}
    {/* One line per target (all 164 had their forms open, 990 buttons on one page); the forms open with it. */}
    {ycRoles && <div className="job-list">{shown.slice(0, all ? undefined : 40).map((g:any) =>
      <Row key={g.company_key} mark={g.company} title={<a href={startupHref(g.company_key)}>{g.company}</a>}
        say={g.roles.filter((role:any)=>role.verified && !role.submitted && textMatches(`${g.company} ${role.title}`,q))
          .map((role:any,i:number)=><React.Fragment key={role.id}>{i ? ' · ' : ''}<a href={startupApplicationHref(role.id,g.company_key)}>{role.title}</a></React.Fragment>)}/>)}</div>}
    {!ycRoles && shown.slice(0, all ? undefined : 40).map((g: any) => <Fold key={g.company_key} open={g.company_key === focus} className="target-row" summary={<><strong>{g.company}</strong>
      <span className="pill neutral">{word(g.status)}</span><span className="target-next">{g.next}</span>
      <span className="target-meta">{[g.signal_kind && word(g.signal_kind), g.roles.length && `${g.roles.length} ${g.roles.length === 1 ? 'role' : 'roles'}`, g.people.length && `${g.people.length} ${g.people.length === 1 ? 'person' : 'people'}`].filter(Boolean).join(' · ')}</span></>}>
      <article className="evidence">
      <div><strong>{g.company}</strong><span>
        <select aria-label="Status" value={g.status} onChange={e => void act('s' + g.company_key, () => call('/targets', 'PUT', {company: g.company, status: e.target.value}))()}>{['researching', 'reach_out', 'applied', 'skip'].map(s => <option key={s} value={s}>{word(s)}</option>)}</select></span></div>
      <p><strong>Next:</strong> {g.next}</p>
      {g.roles.length > 0 && <ul>{g.roles.map((r:any) => <li key={r.id}>
        <a href={startupApplicationHref(r.id,g.company_key)}>{r.title}</a> · {r.submitted ? 'applied' : r.verified ? 'open' : 'availability unverified'}
      </li>)}</ul>}
      <p><a className="secondary" href={`#people/${encodeURIComponent(g.company)}`}>Open contacts and drafts</a></p>
      {g.signal_kind && <p>{word(g.signal_kind)} · {dayOf(g.signal_at)} · {g.signal_text}{g.intermediary && ` · ${g.intermediary}`} {g.signal_url && <a href={g.signal_url} target="_blank" rel="noreferrer">Source ↗</a>}</p>}
      <TargetSignal key={`${g.company_key}-${g.updated_at}`} target={g} jobs={d.jobs} busy={!!busy} save={b => void act(g.company_key, () => call('/targets', 'PUT', {company: g.company, ...b}))()}/>
      <button className="secondary" disabled={!!busy || (!g.signal_text && !g.roles.length)} onClick={act('brief' + g.company_key, () => call(`/targets/${encodeURIComponent(g.company_key)}/brief`, 'POST', {}), r => r.error || 'Company brief updated.')}>{g.brief ? 'Refresh brief' : 'Build brief'}</button>
      {g.brief ? <><p className="provenance">Brief {dayOf(g.brief.builtAt)}{g.brief.stale ? ' · stale (over 60 days): refresh before relying on it' : ''}</p>
        <ul>{Object.entries(g.brief.facts).map(([k, f]: any) => <li key={k}>{k}: {f.value} <small>“{f.quote}”{f.url ? <> · <a href={f.url} target="_blank" rel="noreferrer">source ↗</a></> : ''}</small></li>)}</ul></>
        : null}
      <SiteCheck target={g} busy={!!busy} run={url => void act('proof' + g.company_key, () => call(`/targets/${encodeURIComponent(g.company_key)}/proof`, 'POST', {url}), r => r.error || `Checked: ${r.findings.length} ${r.findings.length === 1 ? 'thing' : 'things'} to mention.`)()}
        idea={page => void act('idea' + g.company_key, () => call(`/targets/${encodeURIComponent(g.company_key)}/idea`, 'POST', {url: page}), r => r.error || 'Idea ready: read it, and do the work before you send.')()}/>
      {g.brief?.sources.some((s: any) => s.error) && <ul>{g.brief.sources.filter((s: any) => s.error).map((s: any) => <li key={s.id}>{s.title} · {s.error}</li>)}</ul>}
      {g.projectMap.length > 0 && <><p><strong>Candidate evidence that matches the signal or posting</strong></p>
        <ul>{g.projectMap.map((m: any) => <li key={m.fact}>{m.where}: {m.text} <small>matches {m.matches.join(', ')}</small></li>)}</ul></>}
      <p>People: {g.people.length ? g.people.map((p: any, i: number) => <React.Fragment key={p.id}>{i ? ', ' : ''}<a href={personHref(p.id)}>{p.name}</a>{p.role ? ` (${p.role})` : ''}</React.Fragment>) : 'none yet'}</p>
      <FindPeople company={g.company}/>
      <AddPerson company={g.company} done={load}/>
    </article></Fold>)}
    {!all && shown.length > 40 && <button className="show-all" onClick={() => setAll(true)}>Show all {shown.length}</button>}
  </section>;
}

// Proof of work: a look at their homepage like any visitor, and one small idea from a product or docs page (the model
// writes it, quoting that page, checked like every draft). A draft with no job uses both.
function SiteCheck({target: g, busy, run, idea}: {target: any; busy: boolean; run: (url: string) => void; idea: (url: string) => void}) {
  const p = g.proof || {}, n = p.findings?.length;
  const [url, setUrl] = useState(p.url || ''), [page, setPage] = useState(p.idea?.url || '');
  return <details><summary>Proof of work{p.idea ? ' · idea ready' : ''}{n !== undefined ? ` · site: ${n} ${n === 1 ? 'finding' : 'findings'}` : ''}</summary>
    <form className="form-grid" onSubmit={e => { e.preventDefault(); idea(page); }}>
      <label>Product or docs page<input value={page} onChange={e => setPage(e.target.value)} placeholder="example.com/docs" maxLength={2000} required/></label>
      <button className="secondary" disabled={busy}>{p.idea ? 'Suggest another idea' : 'Suggest an idea'}</button>
    </form>
    {p.idea && <><p>“{p.idea.quote}”</p><p><strong>{p.idea.text}</strong></p>
      <p className="provenance">From <a href={p.idea.url} target="_blank" rel="noreferrer">their page ↗</a> · {dayOf(p.idea.at)} · written by the model, quote and facts checked. Do the work before you send it, or edit the draft.</p></>}
    <form className="form-grid" onSubmit={e => { e.preventDefault(); run(url); }}>
      <label>Company website<input value={url} onChange={e => setUrl(e.target.value)} placeholder="example.com" maxLength={2000} required/></label>
      <button className="secondary" disabled={busy}>{n !== undefined ? 'Check their site again' : 'Check their site'}</button>
    </form>
    {n !== undefined && <><p className="provenance">Checked {dayOf(p.checkedAt)} · only what any visitor sees. A draft with no job mentions the first two.</p>
      {n ? <ul>{p.findings.map((f: string) => <li key={f}>{f[0].toUpperCase() + f.slice(1)}</li>)}</ul> : <p>Nothing obvious to fix on the homepage; the note leaves this out.</p>}</>}
  </details>;
}

function TargetSignal({target: g, jobs, busy, save}: {target: any; jobs: any[]; busy: boolean; save: (body: object) => void}) {
  const [kind, setKind] = useState(g.signal_kind || 'hiring'), [url, setUrl] = useState(g.signal_url || ''), [text, setText] = useState(g.signal_text || '');
  const localDate = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  const [date, setDate] = useState(localDate(new Date(g.signal_at || Date.now()))), [intermediary, setIntermediary] = useState(g.intermediary || '');
  const [jobId, setJobId] = useState(g.linked_job_id || ''), [evidence, setEvidence] = useState(g.link_evidence || '');
  const [note, setNote] = useState(g.note || '');
  const privateSignal = kind === 'intro' || kind === 'stealth';
  return <>
    <details><summary>{g.signal_kind ? 'Edit signal' : 'Add signal'}</summary>
      <form className="form-grid" onSubmit={e => { e.preventDefault(); save({signal: {kind, url, text, intermediary, observedAt: new Date(`${date}T00:00:00`).getTime()}}); }}>
        <label>Signal type<select value={kind} onChange={e => setKind(e.target.value)}><option value="hiring">Hiring signal</option><option value="launch">Product launch</option><option value="intro">Introduction</option><option value="stealth">Stealth recruiter</option></select></label>
        <label>Public source URL<input type="url" value={url} onChange={e => setUrl(e.target.value)} required={!privateSignal}/></label>
        {privateSignal && <label>Recruiter or introducer<input value={intermediary} maxLength={200} onChange={e => setIntermediary(e.target.value)} required/></label>}
        <label>Technical work mentioned<textarea rows={3} maxLength={1000} value={text} onChange={e => setText(e.target.value)} required/></label>
        <label>Date observed<input type="date" value={date} max={localDate(new Date())} onChange={e => setDate(e.target.value)} required/></label>
        <button className="secondary" disabled={busy}>Save signal</button>
      </form>
    </details>
    <details><summary>Link an imported job</summary>
      <form className="form-grid" onSubmit={e => { e.preventDefault(); save({jobLink: {id: jobId, evidence}}); }}>
        <label>Job<select value={jobId} onChange={e => setJobId(e.target.value)}><option value="">No linked job</option>{jobs.map(j => <option key={j.id} value={j.id}>{j.company} · {j.title}</option>)}</select></label>
        {jobId && <label>How you verified the employer<input value={evidence} onChange={e => setEvidence(e.target.value)} maxLength={2000} required/></label>}
        <button className="secondary" disabled={busy || (!jobId && !g.linked_job_id)}>Save job link</button>
      </form>
    </details>
    <details><summary>Qualification notes</summary>
      <form className="form-grid" onSubmit={e => { e.preventDefault(); save({note}); }}>
        <label>Headcount, first deliverable, level, location, and open questions<textarea rows={3} maxLength={4000} value={note} onChange={e => setNote(e.target.value)}/></label>
        <button className="secondary" disabled={busy}>Save notes</button>
      </form>
    </details>
  </>;
}

// F13: the auto-apply queue. Off is the stop switch; trial fills everything and stops before Submit; on submits only
// when every check passes (Tested site, nothing open, approved resume, pre-approved sensitive answers, no CAPTCHA).
// Auto-apply's settings: the mode, limits and pre-approved answers. Its queue is the Pipeline list (applications.tsx).
export function AutoApply() {
  const [d, setD] = useState<any>(null), [cands, setCands] = useState<any[]>([]), [review, setReview] = useState<any[]>([]);
  const [limits, setLimits] = useState({cap: '', companyCap: ''});
  const [run, setRun] = useState<any>(null), [wrong, setWrong] = useState({key: '', text: ''});
  const load = async () => { setD(await call('/auto')); const c = await call('/auto/answers/candidates'); setCands(c.answers); setReview(c.review || []); setRun(await call('/auto/runner').catch(() => null)); };
  const {busy, msg, act} = useAction(load);
  useEffect(() => { void load(); }, []);
  useEffect(() => { if (d) setLimits({cap: String(d.cap), companyCap: String(d.companyCap)}); }, [d?.cap, d?.companyCap]);
  if (!d) return <p role="status">Loading…</p>;
  // A locked answer looked broken: its reason was only in the hover text, and an error only at the top.
  const locked = cands.filter((a: any) => !a.allowed && a.problem).length;
  const allow = (a: any, on: boolean) => { setWrong({key: '', text: ''}); void act('a' + a.key, async () => {
    try { await (on ? approveStandingAnswer(a.question_text, a.answer_text) : call('/auto/answers', 'PUT', {question: a.question_text, allow: false})); }
    catch (e) { setWrong({key: a.key, text: (e as Error).message}); throw e; } })(); };
  const put = (name: string, body: object, said: string) => void act(name, () => call('/auto/settings', 'PUT', body), () => said)();
  return <Section title="Auto-apply" action={<button className="secondary" disabled={!!busy} onClick={act('refresh')}>Refresh status</button>}>
    {d.submitPaused && <p role="alert" className="banner notice">{d.submitPaused}</p>}
    {msg && <p role="status" className="banner notice">{msg}</p>}
    <SettingRow name="Mode"><Choice label="Auto-apply" value={d.mode} disabled={!!busy} options={[['off', 'Off (stop)'], ['trial', 'Trial'], ...(BETA ? [] : [['on', 'On']])] as [string, string][]}
      set={(m: string) => put('m' + m, {mode: m}, m === 'off' ? 'Auto-apply paused.' : m === 'trial' ? 'Trial fills and stops before Submit.' : 'On. Approve and queue what will be sent to submit it.')}/>
      <p>{d.mode === 'off' ? 'Background runs are paused.' : d.mode === 'trial' ? 'Chrome can fill forms and stop before Submit.' : 'An application whose contents you approved and queued can be submitted after the live checks pass.'}</p></SettingRow>
    {/* Standing approval: on Tested sites, submit when every check passes, without approving each. */}
    {!BETA && <SettingRow name="Submit without asking"><Choice label="Submit without asking" value={d.standing ? 'on' : 'off'} disabled={!!busy} options={[['on', 'On'], ['off', 'Off']]}
      set={v => put('s' + v, {standing: v === 'on'}, v === 'on' ? 'Submit without asking: on, for Tested sites.' : 'Submit without asking: off. Each application waits for your approval.')}/>
      <p>{d.standing
      ? "On Tested sites (Greenhouse, and sites you trust), a filled application is submitted as soon as every check passes: nothing required open, sensitive answers you allowed, your approved resume attached, no CAPTCHA, within the daily cap and company limit. Anything that fails a check is left for you. Other sites still wait for your approval."
      : 'Every application waits for you to approve what will be sent.'}</p></SettingRow>}
    <SettingRow name="Prepare jobs"><Choice label="Prepare jobs" value={d.prepare} disabled={!!busy} options={[['ask', 'When I ask'], ['auto', 'Automatically']]} set={(p: string) => put('p' + p, {prepare: p}, 'Saved.')}/>
      <p>{d.prepare === 'ask' ? 'A new job only gets a fit check. Its resume draft, form answers and place in the queue start when you press Prepare on the job.' : 'Every job whose fit check says APPLY gets a resume draft, its form read and a place in the queue.'}</p></SettingRow>
    <SettingRow name="Runs in"><Choice label="Runs in" value={d.runner} disabled={!!busy} options={[['chrome', 'My Chrome'], ['studio', "Studio's own browser"]]}
      set={(w: string) => put('w' + w, {runner: w}, w === 'studio' ? "Auto-apply now runs in Studio's own browser." : 'Auto-apply now runs in your Chrome.')}/>
      {d.runner === 'studio' && <> <label title="A site that refuses a hidden browser may accept a visible one. It takes effect the next time the browser starts."><input type="checkbox" checked={!!d.runnerWindow} disabled={!!busy} onChange={e => void act('win', () => call('/auto/settings', 'PUT', {runnerWindow: e.target.checked}))()}/> Show its window</label></>}
      <p>{d.runner === 'studio'
      ? <>No tab opens in your Chrome. Studio starts a browser of its own when a job is due, fills with the same code as the extension, keeps a screenshot, and closes it. {run?.up ? `Running since ${clock(run.since)}.` : 'Not running now (it starts when a job is due).'}{run?.lastError ? ` Last start failed: ${run.lastError}` : ''}</>
      : 'The extension opens each due job in a background tab of your Chrome (Chrome must be open).'}</p></SettingRow>
    <SettingRow name="Limits"><form className="set-form" onSubmit={e => { e.preventDefault(); void act('caps', () => call('/auto/settings', 'PUT', {cap: Number(limits.cap), companyCap: Number(limits.companyCap)}), () => 'Limits saved.')(); }}>
      {!BETA && <label>Daily submission cap <input className="short" type="number" min={0} max={60} required value={limits.cap} onChange={e => setLimits({...limits, cap: e.target.value})}/></label>}
      <label>Per company in 30 days <input className="short" type="number" min={0} max={10} required value={limits.companyCap} onChange={e => setLimits({...limits, companyCap: e.target.value})}/></label>
      <button className="secondary" disabled={!!busy || (String(d.cap) === limits.cap && String(d.companyCap) === limits.companyCap)}>Save limits</button>
    </form>{!BETA && <p>{d.today} confirmed automatic submission(s) today</p>}</SettingRow>
    <DeckSettings/>
    <FoldRow label="Sensitive answers Studio may fill without asking" title="Sensitive answers Studio may fill without asking"
      say={cands.length ? `${cands.filter((a: any) => a.allowed).length} of ${cands.length} allowed${locked ? ` · ${locked} locked, each with its reason` : ''}` : 'No confirmed sensitive answers yet. Answer them once on a form; they appear here.'}>
    <p className="provenance">This applies everywhere: a Fill you press in the side panel, the Answers sheet on a job, and Auto-apply. Tick an answer once and it fills every wording that means the same thing (sponsorship, work authorization, the demographic questions, office days, start date, relocation, and salary as a yearly US-dollar amount), as the form's matching option. Remote preference, a flipped wording ("not willing to…"), and pay in another currency, per hour or your current pay cover only the wording shown. Anything not ticked leaves the application for you.</p>
    {cands.map((a: any) => <label key={a.key} className="evidence" style={{display: 'flex', gap: 8}}>
      <input type="checkbox" checked={a.allowed} disabled={!!busy || (!a.allowed && !!a.problem)} onChange={e => allow(a, e.target.checked)}/>
      <span><strong>{a.name}</strong> → {a.answer_text}
        {a.name !== a.question_text && <small className="provenance"> · from "{a.question_text}"{a.wordings > 1 ? ` and ${a.wordings - 1} other wording${a.wordings > 2 ? 's' : ''}` : ''}</small>}
        {a.allowed && a.allowedAnswer !== a.answer_text && <small className="needs_you"> · allowed as "{a.allowedAnswer}": tick again to allow your newer answer</small>}
        {!a.allowed && a.problem && <small className="locked-why">Locked: {a.problem}</small>}
        {wrong.key === a.key && <small className="locked-why" role="alert">Not saved: {wrong.text}</small>}</span></label>)}</FoldRow>
    {review.length > 0 && <FoldRow label="Approvals to check" title={`Approvals to check · ${review.length}`} say="Answers you allowed that need another look">
      <p className="provenance">Studio has changed none of these. One that can't be used asks you on each form.</p>
      {review.map((a: any) => <div key={a.question_text} className="evidence"><div><strong>{a.question_text}</strong> → {a.answer_text}<small className="needs_you"> · {a.why}</small></div>
        <div className="detail-actions"><button className="secondary" disabled={!!busy} onClick={act('r' + a.question_text, () => call('/auto/answers', 'PUT', {question: a.question_text, allow: false}), () => 'Approval removed. Your saved answer is kept.')}>Remove this approval</button></div></div>)}</FoldRow>}
  </Section>;
}

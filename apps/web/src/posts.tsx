import {personHref} from '../../../packages/contracts/src/studio-links.ts';
import {taskHref, taskStatus} from './tasks.tsx';
import {AddPerson} from './outreach.tsx';
import React, {useEffect, useState} from 'react';
import {useLive} from './live.ts';
import {FindBar, Fold} from './find.tsx';
import {matches} from './find-rules.ts';
import {FoldRow, Row, Section} from './pieces.tsx';

// Jobs → Hiring posts: people's posts about openings, captured from a LinkedIn or X search you opened (side panel →
// Capture hiring posts). The searches below are links you open yourself; Studio reads only the page you have open.
// Collect while you're away (apify.ts): public posts by keyword, logged out, once a day, inside your monthly cap.
// An error answer hides the panel; read as data, it took the whole Sources page down.
export function ApifyPanel() {
  const [a, setA] = useState<any>(null), [msg, setMsg] = useState('');
  const load = () => fetch('/api/v1/apify').then(r => r.ok ? r.json() : null).then(setA).catch(() => null);
  useEffect(() => { void load(); }, []);
  if (!a) return null;
  const set = async (body: object) => { await fetch('/api/v1/apify', {method: 'PUT', headers: {'content-type': 'application/json'}, body: JSON.stringify(body)}); await load(); };
  const runNow = async () => { setMsg('Collecting… (a minute or two)'); const r = await (await fetch('/api/v1/apify/run', {method: 'POST', headers: {'content-type': 'application/json'}, body: '{}'})).json();
    setMsg(r.ran ? `${r.runs.reduce((n: number, x: any) => n + (x.posts || 0), 0)} posts collected; $${r.spent.toFixed(2)} spent this month.` : `Not run: ${r.why}.`); await load(); };
  const last = a.last?.runs || [];
  return <FoldRow label="LinkedIn and X posts (Apify)" title="LinkedIn and X posts (Apify)" say={`${a.stopped ? 'Stopped' : !a.token ? 'No Apify token yet' : a.on ? `On, every day${a.jobs ? ', job ads too' : ''}` : 'Off'} · $${Number(a.spent).toFixed(2)} of $${a.cap} this month${a.last ? ` · last run ${new Date(a.last.at).toLocaleDateString()}` : ''}`}>
    <p className="provenance">Once a day after 7am: your first {a.searches} role searches on LinkedIn ({a.actors.linkedin.perSearch} posts each) and X ({a.actors.x.perSearch} each), searched logged out by Apify (never your login, never profiles). Each run is counted at its largest cost before it starts and none starts past the cap.</p>
    {a.stopped && <p role="alert" className="banner error">{a.stopped}</p>}
    {!a.token && <p role="alert">No Apify token yet. In Terminal: <code>security add-generic-password -U -s jobsearch-studio-app.apify -a apify -w</code> and paste your token from apify.com → Settings → API.</p>}
    <label><input type="checkbox" checked={a.on} onChange={e => void set({on: e.target.checked})}/> Collect every day</label>{' '}
    <label title={`LinkedIn Jobs (${a.jobActors?.linkedin?.perSearch} ads a search) and Google Jobs (${a.jobActors?.google?.perSearch}), posted in the last day, US; senior titles skipped; each ad imported once and triaged`}>
      <input type="checkbox" checked={a.jobs} onChange={e => void set({jobs: e.target.checked})}/> Job ads too</label>{' '}
    <label>Monthly cap $<input type="number" min={0} max={200} value={a.cap} style={{width: 60}} onChange={e => void set({cap: Number(e.target.value)})}/></label>{' '}
    <span className="provenance">· ${Number(a.spent).toFixed(2)} used this Apify month</span>{' '}
    <button className="secondary" disabled={!a.on || !a.token} onClick={() => void runNow()}>Collect now</button>
    {a.last && <p className="provenance">Last run {new Date(a.last.at).toLocaleString()}: {last.filter((x: any) => x.posts !== undefined).map((x: any) => `${x.site} "${x.role}" ${x.posts}`).join(' · ') || 'nothing collected'}
      {last.some((x: any) => x.error || x.held) ? ` · ${last.filter((x: any) => x.error || x.held).map((x: any) => `${x.site} "${x.role}": ${x.error || 'held by ' + x.held}`).slice(0, 3).join('; ')}` : ''}</p>}
    {a.last?.ads?.length > 0 && <p className="provenance">Job ads: {a.last.ads.filter((x: any) => x.jobs !== undefined).map((x: any) => `${x.site} "${x.role}" ${x.imported} new of ${x.jobs}`).join(' · ') || 'none'}
      {a.last.ads.some((x: any) => x.error || x.held) ? ` · ${a.last.ads.filter((x: any) => x.error || x.held).map((x: any) => `${x.site} "${x.role}": ${x.error || 'held by ' + x.held}`).slice(0, 3).join('; ')}` : ''}</p>}
    {msg && <p role="status" className="provenance">{msg}</p>}
  </FoldRow>;
}

// Bluesky (bluesky.ts): its own public search, no account or key, free; once a day with the Apify runs.
export function BlueskyPanel() {
  const [b, setB] = useState<any>(null), [msg, setMsg] = useState('');
  const load = () => fetch('/api/v1/bluesky').then(r => r.ok ? r.json() : null).then(setB).catch(() => null);
  useEffect(() => { void load(); }, []);
  if (!b) return null;
  const set = async (on: boolean) => { await fetch('/api/v1/bluesky', {method: 'PUT', headers: {'content-type': 'application/json'}, body: JSON.stringify({on})}); await load(); };
  const runNow = async () => { setMsg('Searching Bluesky…'); const r = await (await fetch('/api/v1/bluesky/run', {method: 'POST', headers: {'content-type': 'application/json'}, body: '{}'})).json();
    setMsg(`${r.runs.reduce((n: number, x: any) => n + (x.posts || 0), 0)} posts found.`); await load(); };
  const last = b.last?.runs || [];
  return <FoldRow label="Bluesky posts (free)" title="Bluesky posts (free)" say={`${b.on ? 'On, every day' : 'Off'}${b.last ? ` · last run ${new Date(b.last.at).toLocaleDateString()}` : ''}`}>
    <p className="provenance">Once a day after 7am: each role search on Bluesky's public search, the posts since the last run. No account, no cost.</p>
    <label><input type="checkbox" checked={b.on} onChange={e => void set(e.target.checked)}/> Search every day</label>{' '}
    <button className="secondary" disabled={!b.on} onClick={() => void runNow()}>Search now</button>
    {b.last && <p className="provenance">Last run {new Date(b.last.at).toLocaleString()}: {last.filter((x: any) => x.posts !== undefined).map((x: any) => `"${x.role}" ${x.posts}`).join(' · ') || 'nothing found'}
      {last.some((x: any) => x.error) ? ` · ${last.filter((x: any) => x.error).map((x: any) => `"${x.role}": ${x.error}`).slice(0, 3).join('; ')}` : ''}</p>}
    {msg && <p role="status" className="provenance">{msg}</p>}
  </FoldRow>;
}

export function HiringPosts({postId, xOnly}: {postId?: string; xOnly?: boolean} = {}) {
  const [d, setD] = useState<any>(null), [roles, setRoles] = useState<string | null>(null), [msg, setMsg] = useState(''), [leads, setLeads] = useState<any>(null);
  const [q, setQ] = useState(''), [shownN, setShownN] = useState(20);
  const [replyDraft, setReplyDraft] = useState<{id:string; text:string}|null>(() => {
    try { return JSON.parse(sessionStorage.getItem('studio-post-reply') || 'null'); }
    catch { return null; }
  });
  useEffect(()=>{
    try {
      if (replyDraft) sessionStorage.setItem('studio-post-reply',JSON.stringify(replyDraft));
      else sessionStorage.removeItem('studio-post-reply');
    } catch { /* Keep the editable draft available in this view. */ }
  },[replyDraft]);
  const load = () => Promise.all([
    fetch(postId ? `/api/v1/posts?id=${encodeURIComponent(postId)}` : '/api/v1/posts').then(r => r.json()).then(x => { if (Array.isArray(x?.posts)) setD(x); }),
    fetch('/api/v1/posts/leads').then(r => r.json()).then(x => { if (Array.isArray(x?.leads)) setLeads(x); })]).catch(() => {});
  const mark = async (postIds: string[], status: string) => {
    try {
      const response = await fetch('/api/v1/posts/status', {method:'PUT',headers:{'content-type':'application/json'},
        body:JSON.stringify({postIds,status})});
      if (!response.ok) throw new Error('Could not update the hiring post.');
      await load();
      if (status==='reached') {
        setReplyDraft(null);
        setMsg('Outreach recorded.');
      }
    } catch (error) {setMsg((error as Error).message);}
  };
  const reply = async (id: string) => {
    setReplyDraft(null);
    setMsg('Drafting reply…');
    try {
      const response = await fetch(`/api/v1/posts/${encodeURIComponent(id)}/reply`, {
        method:'POST', headers:{'content-type':'application/json'}, body:'{}',
      });
      const result = await response.json();
      if (!response.ok || !result.text) throw new Error(result.error || 'No reply was drafted.');
      setReplyDraft({id,text:result.text});
      setMsg('Reply ready to review.');
    } catch (error) { setMsg((error as Error).message); }
  };
  const copyReply = async (text: string) => {
    try { await navigator.clipboard.writeText(text); setMsg('Reply copied. Open the post to paste it.'); }
    catch { setMsg('Clipboard access failed. Select and copy the reply below.'); }
  };
  const sortNow = async () => { setMsg('Sorting…'); await fetch('/api/v1/posts/sort', {method: 'POST', headers: {'content-type': 'application/json'}, body: '{}'}); setMsg(''); await load(); };
  useEffect(() => { void load(); }, []);
  useLive(load);
  if (!d) return <section className="panel"><p role="status">Loading hiring posts…</p></section>;
  const sourceLeads = (leads?.leads || []).map((lead:any) => xOnly
    ? {...lead,posters:lead.posters.filter((poster:any)=>poster.site==='x')} : lead).filter((lead:any)=>lead.posters.length);
  const captured = xOnly ? d.posts.filter((post:any)=>post.site==='x') : d.posts;
  const found = sourceLeads.filter((l: any) => (!postId || l.posters.some((p: any) => p.postId === postId)) && matches(`${l.company || ''} ${l.roles.join(' ')} ${l.location || ''} ${l.posters.map((p: any) => p.author).join(' ')}`, q));
  const roleText = roles ?? d.searches.map((s: any) => s.role).join('\n');
  const save = async () => { const sent = roleText;
    const r = await fetch('/api/v1/posts/searches', {method: 'PUT', headers: {'content-type': 'application/json'}, body: JSON.stringify({roles: sent.split('\n').map((x: string) => x.trim()).filter((x: string) => x.length > 1)})});
    setMsg(r.ok ? 'Saved.' : 'Not saved.'); await load();
    if (r.ok) setRoles(current => current === sent ? null : current);
  };
  // What you can do about an opening: the first two on the row, the rest under More.
  const actions = (l: any): React.ReactNode[] => [
    l.jobId ? <a className="row-go" href={xOnly ? `#application/${encodeURIComponent(l.jobId)}/hiring-post/${encodeURIComponent(l.posters[0].postId)}` : `#application/${l.jobId}`}>Open the job</a>
      : l.importTask ? <a className="row-go" href={taskHref(l.importTask.id)}>Job import · {taskStatus(l.importTask)}</a> : null,
    // Reach out to the poster: on LinkedIn, their profile, where ✦ Studio draft opens with their post; on X, a reply to copy. Studio never sends.
    ...l.posters.map((p: any) => p.site === 'linkedin' && p.profileUrl
      ? <a className="secondary" href={p.profileUrl} target="_blank" rel="noreferrer" title="On their profile, press ✦ Studio draft in the message box: it opens with their post">Reach out to {p.author || 'them'} on LinkedIn</a>
      : p.site === 'x' || p.site === 'bluesky' ? <button className="secondary" onClick={() => void reply(p.postId)}>Draft a reply to {p.author || 'them'}</button> : null),
    ...l.posters.filter((p: any) => p.contactId).map((p: any) => <a className="secondary" href={personHref(p.contactId)}>Open {p.author || 'saved contact'}</a>),
    l.email && !l.posters.some((p: any) => p.contactId && p.email === l.email) ? <a className="secondary" href={`#people/${encodeURIComponent(l.company || '')}`} title="Add them in People with this address (from the post) and draft the email there">Email {l.email}</a> : null,
    <button className="text-button" onClick={() => void mark(l.posters.map((p: any) => p.postId), 'skipped')}>Skip</button>,
  ].filter(Boolean).map((x, i) => <React.Fragment key={i}>{x}</React.Fragment>);
  const more = (all: React.ReactNode[]) => all.length <= 2 ? all : <>{all.slice(0, 2)}<details className="row-more" name="row-more"><summary>More</summary><div className="detail-actions">{all.slice(2)}</div></details></>;
  return <><Section title={`${xOnly ? 'Openings from X posts' : 'Openings from posts'} · ${leads ? sourceLeads.length : '…'}`}
    action={<div className="detail-actions">{postId && <a href="#posts">Show all hiring posts</a>}<a href={xOnly ? '#posts' : '#posts/x'}>{xOnly ? 'All hiring posts' : 'X hiring posts'}</a>{xOnly && <a href="#startups">Startups</a>}</div>}
    say={<>Collected each day by Apify and Bluesky (<a href="#sources">settings in Settings → Sources</a>). Several people posting about one opening are one row.
      {leads?.counts ? ` Not shown: ${leads.abroad || 0} outside the US and India · ${leads.noSponsorship || 0} saying no sponsorship · not hiring: ${leads.counts.not_hiring || 0} · copies: ${leads.counts.copy || 0} · waiting to be sorted: ${leads.counts.new || 0}.` : ''} <button className="text-button" onClick={() => void sortNow()}>Sort now</button></>}>
    {msg && <p role="status" className="banner notice">{msg}</p>}
    <FindBar label="Find an opening" value={q} onChange={setQ} shown={found.length} total={sourceLeads.length}/>
    {found.length ? <div>{found.slice(0, q.trim() ? undefined : shownN).map((l: any) => <React.Fragment key={l.key}>
      <Row mark={l.company || '?'} title={l.roles.join(' · ') || 'Role not named'} say={<>
        {l.company || 'Company not named'}{l.location ? ` · ${l.location}` : ''}{l.remote ? ' · remote' : ''}{l.level ? ` · ${l.level}` : ''}{l.noSponsorship ? ' · says no sponsorship' : ''}<br/>
        How to apply: {l.apply || 'not said'}{l.email ? ` (${l.email})` : ''} · Posted by {l.posters.map((p: any, i: number) => <React.Fragment key={p.postId}>{i ? ', ' : ''}<a href={p.url} target="_blank" rel="noreferrer">{p.author || 'someone'}</a>{p.headline ? ` (${p.headline})` : ''}</React.Fragment>)}</>}>{more(actions(l))}</Row>
      {postId && l.posters.filter((p: any) => p.postId === postId && p.email && !p.contactId).map((p: any) =>
        <details key={p.postId} open><summary>Add the contact from this post</summary>
          <AddPerson company={l.company} name={p.author || ''} email={p.email} openContact done={async () => {}}/>
        </details>)}
      {replyDraft && l.posters.some((p:any)=>p.postId===replyDraft.id) && <div className="form-grid">
        <textarea aria-label="Reply draft" rows={4} value={replyDraft.text}
          onChange={e=>setReplyDraft({...replyDraft,text:e.target.value})}/>
        <div className="detail-actions">
          <button className="secondary" onClick={()=>void copyReply(replyDraft.text)}>Copy reply</button>
          <a href={l.posters.find((p:any)=>p.postId===replyDraft.id)?.url} target="_blank" rel="noreferrer">Open post ↗</a>
          <button className="secondary" onClick={()=>{
            if(confirm('Record that you already posted this reply?')) void mark([replyDraft.id],'reached');
          }}>Mark reply posted</button>
        </div>
      </div>}
    </React.Fragment>)}</div> : <p role="status">{!leads ? 'Loading openings…' : q.trim() ? 'No opening matches.' : 'None yet.'}</p>}
    {!q.trim() && found.length > shownN && <button className="show-all" onClick={() => setShownN(n => n + 20)}>Show 20 more ({found.length - shownN} left)</button>}
  </Section>
  <Fold summary={`Capture posts yourself · ${d.searches.length} role searches on LinkedIn and X`}>
    <p className="sect-say">Open a search, scroll to load posts, then press <strong>Capture hiring posts on this page</strong> in the side panel. Studio reads only that page and keeps each post once.</p>
    <div style={{overflowX: 'auto'}}><table><thead><tr><th scope="col">Role</th><th scope="col">LinkedIn (latest, 24 hours)</th><th scope="col">X (latest)</th></tr></thead>
      <tbody>{d.searches.map((s: any) => <tr key={s.role}><th scope="row">{s.role}</th><td><a href={s.linkedin} target="_blank" rel="noreferrer">Open on LinkedIn</a></td><td><a href={s.x} target="_blank" rel="noreferrer">Open on X</a></td></tr>)}</tbody></table></div>
    <details><summary>Edit the roles searched</summary><textarea rows={5} value={roleText} onChange={e => setRoles(e.target.value)} aria-label="Roles, one per line"/>
      <p><button className="secondary" onClick={() => void save()}>Save</button></p></details></Fold>
  <Fold open={!!postId} summary={postId ? 'Captured post' : `Every captured post · ${captured.length}`}>
    {captured.length === 0 ? <p>{postId ? 'This captured post is no longer available.' : 'None yet.'}</p> : captured.map((p: any) =>
      <Row key={p.id} mark={p.author || '?'} title={p.author || 'Someone'} say={<>{[p.headline, p.site === 'x' ? 'X' : p.site === 'bluesky' ? 'Bluesky' : 'LinkedIn', p.posted, p.status === 'reached' && 'Outreach recorded'].filter(Boolean).join(' · ')}
        <span className="post-text">{!postId && p.text.length > 600 ? p.text.slice(0, 600) + '…' : p.text}</span>
        <a href={p.url} target="_blank" rel="noreferrer">The post</a>{p.links.slice(0, 3).map((l: string) => <React.Fragment key={l}> · <a href={l} target="_blank" rel="noreferrer">{l.replace(/^https?:\/\//, '').slice(0, 40)}</a></React.Fragment>)}</>}/>)}
  </Fold></>;
}

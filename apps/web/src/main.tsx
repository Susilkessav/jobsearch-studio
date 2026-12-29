import {Logo} from './logo.tsx';
import {sourceHref} from '../../../packages/contracts/src/studio-links.ts';
import {ApprovalRecovery} from './resume-approval.tsx';
import {FailedImports, Tasks, taskHref} from './tasks.tsx';
import {DecideWay, JobControls, JobRows, type Filters, type SetFilter, type Way} from './jobs.tsx';
import {People, AutoApply, Sending, LinkedInLimits} from './outreach.tsx';
import {Insights, Autofill} from './insights.tsx';
import {Palette, Search} from './search.tsx';
// Startups and Hiring posts load when first opened, as the resume studio does: they were a third of the main bundle.
const startups = () => import('./startups.tsx');
const FormdPanel = React.lazy(() => startups().then(m => ({default: m.FormdPanel})));
const HunterAuto = React.lazy(() => startups().then(m => ({default: m.HunterAuto})));
const ReplyKit = React.lazy(() => startups().then(m => ({default: m.ReplyKit})));
const ResumeBank = React.lazy(() => startups().then(m => ({default: m.ResumeBank})));
const SendRule = React.lazy(() => startups().then(m => ({default: m.SendRule})));
const Startups = React.lazy(() => startups().then(m => ({default: m.Startups})));
const StartupPortfolioSources = React.lazy(() => startups().then(m => ({default: m.StartupPortfolioSources})));
import {onChange, useLive, useUpdating, type Change} from './live.ts';
import {RecipeStudy} from './recipes.tsx';
import {ApplicationWorkspace} from './workspace.tsx';
import {WorkingChip, ActivityNow} from './activity.tsx';
import {ThemeButton, Appearance} from './theme.tsx';
import {Fold} from './find.tsx';
import {SourceYield} from './yield.tsx';
import {BETA} from './beta.ts';
import {call} from './call.ts';
import {DailyCheck, HeldBack} from './flow.tsx';
import {Boards, boardName} from './sources.tsx';
import {SponsorLeads} from './leads.tsx';
import {Triage} from './triage.tsx';
import {Deck} from './deck.tsx';
import {Toasts, setJobState} from './act.tsx';
import {NavMemory, SavedLinks, SiteTrust} from './autorun.tsx';
import {Applications} from './applications.tsx';
import React,{useEffect,useLayoutEffect,useState,useRef} from 'react';
import {Answers,NotifySwitch} from './tracking.tsx';
import {Today} from './today.tsx';
import {ImportBox} from './import.tsx';
import {ResumeModeDefault} from './resume.tsx';
import {Columns, FoldRow, PageHeader, PageTabs, Section} from './pieces.tsx';
import {System} from './system.tsx';
import {prepareApplication, preparationMessage} from './prepare.tsx';
const posts = () => import('./posts.tsx');
const HiringPosts = React.lazy(() => posts().then(m => ({default: m.HiringPosts})));
const ApifyPanel = React.lazy(() => posts().then(m => ({default: m.ApifyPanel})));
const BlueskyPanel = React.lazy(() => posts().then(m => ({default: m.BlueskyPanel})));
// The resume studio pulls in CodeMirror, so it loads only when opened.
const Setup=React.lazy(()=>import('./setup.tsx').then(m=>({default:m.Setup})));
const Review=React.lazy(()=>import('./review.tsx').then(m=>({default:m.Review})));
import {createRoot} from 'react-dom/client';
import type {Job,Source} from '../../../packages/contracts/src/index.ts';
import {LetterBank} from './cover.tsx';
import './style.css';
import {watchForUpdate} from './live.ts';
import {moveButtons} from './button-moves.ts';
// Companies to follow, one list (phase 6): the boards you already follow first, each opening its card under
// Settings → Sources, where checking pace and pausing stay.
function FollowedBoards({sources}:{sources:Source[]}){const boards=sources.filter(s=>s.connector!=='manual');if(!boards.length)return null;
  return <FoldRow label="Companies you follow" title={`Companies you follow · ${boards.length} job boards (${boards.filter(s=>s.access_state!=='enabled').length} paused)`} say="Checked by Studio for new postings. Open one to see its pace, or pause it.">
    <ul className="board-list">{[...boards].sort((a,b)=>a.company.localeCompare(b.company)).map(s=><li key={s.id}><a href={`#sources/${s.id}`}>{s.company}</a> <small>{boardName(s.connector)}{s.access_state!=='enabled'?' · paused':''}</small></li>)}</ul></FoldRow>;}
// What each tab's number counts, said beside it (phase 7): a bare number is read as "to do".
function UpdatingMark(){return useUpdating()?<span className="updating" role="status"><span className="spinner" aria-hidden="true"/>Updating…</span>:null;}
const COUNT_WORD:Record<string,string>={inbox:'to decide',all:'jobs in all',sources:'boards'};
// "Job board link": the board's own address (a bare name is taken as a Greenhouse token, as before).
function boardOf(input:string){const v=input.trim().replace(/^https?:\/\//,'');const m=v.match(/^(?:job-boards|boards)\.greenhouse\.io\/([\w-]+)|^jobs\.ashbyhq\.com\/([\w.-]+)|^jobs\.lever\.co\/([\w.-]+)/i);
  if(m)return m[1]?{ats:'greenhouse',board:m[1]}:m[2]?{ats:'ashby',board:m[2]}:{ats:'lever',board:m[3]};
  // The same boards the server's boardOf (boards.ts) knows: Workable, Recruitee, SmartRecruiters.
  const o=v.match(/^apply\.workable\.com\/([\w.-]+)|^([a-z0-9-]+)\.recruitee\.com|^(?:jobs|careers)\.smartrecruiters\.com\/([\w.-]+)/i);
  if(o)return o[1]?{ats:'workable',board:o[1]}:o[2]?{ats:'recruitee',board:o[2]}:{ats:'smartrecruiters',board:o[3]};
  if(/^[\w-]+$/.test(v))return {ats:'greenhouse',board:v};throw new Error('Paste the board link, like jobs.ashbyhq.com/acme, jobs.lever.co/acme or job-boards.greenhouse.io/acme.');}
const ago=(time:number|null)=>{if(!time)return 'Not yet checked';const minutes=Math.max(0,Math.floor((Date.now()-time)/60000));return minutes<1?'Just now':minutes<60?`${minutes}m ago`:minutes<1440?`${Math.floor(minutes/60)}h ago`:`${Math.floor(minutes/1440)}d ago`;};
async function api<T=any>(path:string,method='GET',body?:unknown):Promise<T>{const response=await fetch(`/api/v1${path}`,{method,headers:body===undefined?{}:{'Content-Type':'application/json','Idempotency-Key':crypto.randomUUID()},body:body===undefined?undefined:JSON.stringify(body)});const data=await response.json();if(!response.ok)throw new Error(data.error||'Request failed.');return data;}
// The sidebar's signs.
const NAV: Record<string, React.ReactNode> = {Today:<><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="4"/></>,Jobs:<><rect x="3" y="7" width="18" height="13" rx="3"/><path d="M8.5 7V5.5A1.5 1.5 0 0 1 10 4h4a1.5 1.5 0 0 1 1.5 1.5V7M3 12.5h18"/></>,
  Pipeline:<path d="M5 4v16M12 4v11M19 4v6"/>,People:<><circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0M16 4.8a3.5 3.5 0 0 1 0 6.4M18 14.2a6.5 6.5 0 0 1 3.5 5.8"/></>,Settings:<><path d="M4 7h9M19 7h1M4 17h1M11 17h9"/><circle cx="16" cy="7" r="2.5"/><circle cx="8" cy="17" r="2.5"/></>};
function NavIcon({name}:{name:string}){return <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{NAV[name]}</svg>;}
function Icon({name}:{name:string}){const paths:Record<string,React.ReactNode>={inbox:<><path d="M4 4h16v16H4z"/><path d="M4 13h5l2 3h2l2-3h5"/></>,saved:<path d="M6 3h12v18l-6-4-6 4z"/>,sources:<><circle cx="12" cy="12" r="3"/><circle cx="5" cy="5" r="2"/><circle cx="19" cy="5" r="2"/><circle cx="5" cy="19" r="2"/><circle cx="19" cy="19" r="2"/><path d="m7 7 3 3m4 4 3 3m0-10-3 3m-4 4-3 3"/></>,review:<><circle cx="12" cy="12" r="9"/><path d="M12 7v6m0 3v1"/></>,plus:<path d="M12 5v14M5 12h14"/>,search:<><circle cx="10" cy="10" r="6"/><path d="m15 15 5 5"/></>,arrow:<path d="M5 12h14m-5-5 5 5-5 5"/>,close:<path d="m6 6 12 12M6 18 18 6"/>,check:<path d="m5 12 4 4L19 6"/>,download:<><path d="M12 3v12m-4-4 4 4 4-4M5 17v4h14v-4"/></>};return <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[name]||paths.inbox}</svg>;}
// #application/<jobId> is the job page and #review/<jobId> the resume studio; everything else is the workspace.
// Where Fill is Tested, Partial or Unsupported (extension/support.json, the same table the side panel shows).
// Recent changes, newest first: kept for the whole visit (not per page), so Activity still shows them after you move on.
let recentChanges:Change[]=[];const recentSubs=new Set<(c:Change[])=>void>();let recentOn=false;
// Listening starts when Studio's page opens (App), so changes before you open Activity are kept too.
function listenRecent(){if(recentOn)return;recentOn=true;onChange(c=>{if(!c.say)return;recentChanges=[c,...recentChanges].slice(0,25);recentSubs.forEach(f=>f(recentChanges));});}
function useRecent(){const [rows,setRows]=useState(recentChanges);useEffect(()=>{recentSubs.add(setRows);listenRecent();return()=>{recentSubs.delete(setRows);};},[]);return rows;}
function Activity(){const rows=useRecent();
  return <Section title="Recent">{!rows.length?<p>Nothing yet since you opened Studio.</p>:<ul className="activity" aria-live="polite">{rows.map((r,i)=><li key={r.at+r.kind+i}><a href={`#application/${r.jobId}`}>{r.say}</a> · {r.job} · {new Date(r.at).toLocaleTimeString(undefined,{hour:'numeric',minute:'2-digit'})}</li>)}</ul>}</Section>;}
function SupportTable(){const [t,setT]=useState<any>(null);useEffect(()=>{void fetch('/api/v1/support').then(r=>r.json()).then(setT).catch(()=>{});},[]);
  if(!t?.platforms?.length)return null;
  return <section><h2>Where Fill works</h2><p className="provenance">Tested: {t.levels.tested} Partial: {t.levels.partial} Unsupported: {t.levels.unsupported}</p><table><thead><tr><th>Site</th><th>Step</th><th>Support</th><th>Evidence</th></tr></thead><tbody>{t.platforms.flatMap((p:any)=>p.steps.map((s:any)=><tr key={p.platform+s.step}><td>{p.platform}</td><td>{s.step}</td><td>{s.level}</td><td>{s.evidence}</td></tr>))}</tbody></table></section>;}
// The job-site accounts Fill created or signed in to, and where each stands (never the password: that is in Keychain).
const ACCOUNT_STATE:Record<string,string>={created:'Created',waiting_email:'Waiting for the email',verified:'Verified',signed_in:'Signed in',needs_you:'Needs you',failed:'Needs you'};
function AccountsTable(){const [a,setA]=useState<any[]|null>(null);useEffect(()=>{void fetch('/api/v1/accounts').then(r=>r.json()).then(d=>setA(d.accounts)).catch(()=>{});},[]);
  if(!a?.length)return null;
  const needs=a.filter(x=>ACCOUNT_STATE[x.state]==='Needs you').length;
  return <FoldRow label="Job-site accounts" title="Job-site accounts" say={`${a.length} site${a.length===1?'':'s'}${needs?` · ${needs} need${needs===1?'s':''} you`:''}`}><p className="provenance">New accounts use a separate password per employer site, kept in macOS Keychain. Older Workday accounts may still use your original shared login.</p><table><thead><tr><th>Site</th><th>Email</th><th>State</th><th>Note</th><th>Updated</th></tr></thead><tbody>{a.map(x=><tr key={x.host}><td>{x.host}</td><td>{x.email}</td><td>{ACCOUNT_STATE[x.state]||x.state}</td><td>{x.note||''}</td><td>{new Date(x.updatedAt).toLocaleString()}</td></tr>)}</tbody></table></FoldRow>;}
const viewLabels: Record<string, string> = {today:'Today',deck:'To decide',inbox:'To decide',all:'All jobs',targets:'Companies to follow',startups:'Startups',posts:'Hiring posts',applications:'Pipeline',people:'People',insights:'Reports',answers:'Profile & answers',rules:'Auto-apply',outreach:'Outreach',sources:'Sources',settings:'System',activity:'Activity',setup:'Setup'};
// What each Jobs view is for, in one line under its tabs (the section was hard to understand).
const VIEW_SAY: Record<string, string> = {
  deck: 'Five jobs the fit check picked for you. Apply prepares one; nothing is sent until you approve it.',
  inbox: "Jobs that fit you and aren't started yet, newest first.",
  all: 'Every job Studio has found, including ones you skipped or applied to.',
  targets: 'Employers whose job boards Studio checks, and visa sponsors you could follow.',
  posts: "People's posts saying they're hiring, collected each day."};
// The sidebar: one entry per group. A group with several views shows them as tabs above the page.
const viewGroups = [
  {label:'Today', views:['today']},
  // The deck first (docs/archive/JOB-DECK.md): five jobs to decide, then where each one you chose is.
  {label:'Jobs', views:['deck','inbox','all','targets','posts']},
  {label:'Pipeline', views:['applications']},
  // Everyone you reach out to in one area (phase 6): people, and startup leads (docs/STARTUPS.md).
  {label:'People', views:['people','startups']},
  // Settings in two parts: yours (your answers, what Studio may do for you) and Studio's own (what it watches
  // and how it is running).
  // Reports (Insights) sit with Studio's own settings (phase 6): how it's going, not a place to act.
  {label:'Settings', views:['answers','setup','rules','outreach','sources','settings','insights'], headings:{answers:'You', sources:'Studio'} as Record<string,string>},
  // Activity (phase 3): everything Studio is doing, opened from the sidebar's working chip, not a sidebar entry.
  {label:'Activity', views:['activity'], hidden:true},
].map(g=>BETA?{...g,views:g.views.filter(v=>!['posts','startups','outreach'].includes(v))}:g);
const views = viewGroups.flatMap(group => group.views);
// Links and bookmarks to views that were merged still land somewhere sensible.
// Deck and Inbox are one "To decide" tab (phase 4): List or Deck, the one you used last.
const decideMode=()=>{try{return localStorage.getItem('studio.decide')==='deck'?'deck':'inbox';}catch{return 'inbox';}};
const rememberDecideMode=(v:string)=>{try{localStorage.setItem('studio.decide',v);}catch{}};
const movedViews: Record<string, string> = {saved:'inbox',review:'inbox',tasks:'activity',auto:'applications'};

function WorkspaceDialog({labelledBy, detail, close, children}:{labelledBy:string; detail?:boolean; close:()=>void; children:React.ReactNode}){
  const ref=useRef<HTMLDialogElement>(null);
  useLayoutEffect(()=>{
    const dialog=ref.current!;
    const trigger=document.activeElement;
    dialog.showModal();
    return ()=>{
      dialog.close();
      if(trigger instanceof HTMLElement && trigger.isConnected && trigger.getClientRects().length) trigger.focus();
    };
  },[]);
  return <dialog ref={ref} aria-labelledby={labelledBy} className={`workspace-dialog overlay${detail?' detail-overlay':''}`}
    onCancel={event=>{event.preventDefault();close();}} onClick={event=>{if(event.target===event.currentTarget)close();}}>
    {children}
  </dialog>;
}
function routePart(part = '') { try { return decodeURIComponent(part); } catch { return ''; } }
function App(){
  useEffect(listenRecent,[]);
  // The practice copy (ops/dev.ts) says what it is, so nobody works in it by mistake.
  const [hash,setHash]=useState(location.hash);
  // Nothing entered yet: Studio opens on its setup page (once, so every other page can still be looked at).
  useEffect(()=>{if(/^#?(today)?$/.test(location.hash))void call('/setup').then(d=>{if(d.entered===false&&/^#?(today)?$/.test(location.hash))location.hash='#setup';}).catch(()=>{});},[]);
  const [kind,part]=hash.slice(1).split('/');
  const detail=(kind==='application' || kind==='review') && !!part;
  const lastWorkspace=useRef({view:'today',hash:'#today'});
  const view=detail ? lastWorkspace.current.view : views.includes(kind) ? kind : movedViews[kind] || 'today';
  if(!detail) lastWorkspace.current={view,hash:hash || '#today'};
  // Closing the job card goes back to the list it came from (made here: hooks before any early return).
  const close=useRef(()=>{location.hash=lastWorkspace.current.hash;}).current;
  // f() at once too: an old link opened in a new tab is replaced (below) before this listens, and stayed a blank page.
  useEffect(()=>{const f=()=>setHash(location.hash);addEventListener('hashchange',f);f();return()=>removeEventListener('hashchange',f);},[]);
  // The studio's answers and cover-letter tabs moved to the job page; the side panel's links to them still work.
  const moved=kind==='review'&&part?({application:'answers',cover:'cover'} as Record<string,string>)[hash.split('/')[2]]:undefined;
  const [rail,setRail]=useState(() => !window.matchMedia('(max-width: 900px)').matches);
  useEffect(() => {
    const media = window.matchMedia('(max-width: 900px)');
    const resize = () => setRail(!media.matches);
    media.addEventListener('change',resize);
    return () => media.removeEventListener('change',resize);
  },[]);
  useEffect(() => { if (window.innerWidth <= 900) setRail(false); }, [hash]);
  if(moved){location.replace(`#application/${part}/${moved}`);return null;}
  // Review resumes is Pipeline's Resume to approve tab now; old links and bookmarks land there.
  if(kind==='resumes'){location.replace('#applications/resume');return null;}
  // Keep the list mounted underneath details so Back returns to the same filters. Only the rail stays interactive.
  const pane=kind==='application'&&!!part, studio=kind==='review'&&!!part;
  return <>
    <Toasts/><ApprovalRecovery/>
    <a className="skip-link" href="#workspace-content" onClick={event=>{
      event.preventDefault();
      const content = document.querySelector<HTMLElement>(detail ? '.folio' : '#workspace-content');
      if (content) { content.tabIndex=-1; content.focus(); }
    }}>Skip to content</a>
    <button className="rail-toggle" aria-label="Toggle navigation" aria-controls="studio-nav" aria-expanded={rail}
      title={rail ? 'Hide sidebar' : 'Show sidebar'} onClick={()=>setRail(x=>!x)}>
      {/* A window with its sidebar marked off: an arrow here looked like Back. A narrow window keeps the menu sign: there it opens over the page. */}
      <svg className="rail-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="3"/><path d="M9 4v16"/></svg>
      <span className="rail-menu" aria-hidden="true">☰</span></button>
    {rail && <button className="rail-shade" aria-label="Close navigation" onClick={()=>setRail(false)}/>}
    <div className={rail ? 'rail-open' : 'rail-closed'}><Workspace view={view} active={!studio} part={routePart(lastWorkspace.current.hash.split('/')[1])} item={routePart(lastWorkspace.current.hash.split('/')[2])} focus={routePart(lastWorkspace.current.hash.split('/')[3])}/></div>
    {pane && <aside className="folio job-pane" aria-label="Job"><ApplicationWorkspace key={part} jobId={routePart(part)} close={close}/></aside>}
    {studio && <React.Suspense fallback={<div className="folio"><div className="fo-loading">Opening the resume studio…</div></div>}><Review key={part} jobId={routePart(part)}/></React.Suspense>}
  </>;
}
// part: what follows the view in the address (#people/<company>, #applications/<stage>).
function Workspace({view,active,part,item,focus}:{view:string;active:boolean;part:string;item:string;focus:string}){
  const setView=(v:string)=>{location.hash=v;};
  const [tab,setTab]=useState('all'),[search,setSearch]=useState(''),[term,setTerm]=useState(''),[total,setTotal]=useState(0),[fitSkips,setFitSkips]=useState(0),[role,setRole]=useState(''),[arrangement,setArrangement]=useState(''),[where,setWhereState]=useState(()=>{try{return localStorage.getItem('studio-where')||'us';}catch{return 'us';}}),[sort,setSort]=useState('');
  // The Posted window is kept for the next visit (browser storage may be blocked: then it starts at Any time).
  const [posted,setPostedState]=useState(()=>{try{return localStorage.getItem('studio.posted')||'';}catch{return '';}});
  const setPosted=(v:string)=>{setPostedState(v);try{localStorage.setItem('studio.posted',v);}catch{}};
  // Compact rows (phase 4): one line per job, more on screen; remembered.
  const [dense,setDenseState]=useState(()=>{try{return localStorage.getItem('studio.dense')==='1';}catch{return false;}});
  const setDense=(v:boolean)=>{setDenseState(v);try{localStorage.setItem('studio.dense',v?'1':'');}catch{}};
  // Which source found the job (phase 2): remembered like the posting-date filter.
  const [origin,setOriginState]=useState(()=>{try{return localStorage.getItem('studio.origin')||'';}catch{return '';}});
  const setOrigin=(v:string)=>{setOriginState(v);try{localStorage.setItem('studio.origin',v);}catch{}};
  const [jobs,setJobs]=useState<Job[]>([]),[sources,setSources]=useState<Source[]>([]),[stats,setStats]=useState<{total:number;inbox:number;applied?:number;appliedLedger?:number;inReview?:number;closed?:number}>({total:0,inbox:0}),[cursor,setCursor]=useState<string|null>(null),[loading,setLoading]=useState(true),[error,setError]=useState(''),[notice,setNotice]=useState('');
  const [modal,setModal]=useState<'import'|'source'|null>(null),[saving,setSaving]=useState(false),[task,setTask]=useState<string|null>(null),[sourceLink,setSourceLink]=useState('');
  const [form,setForm]=useState({url:'',title:'',company:'',location:'',text:'',board:'',careersUrl:''});
  const listView=['inbox','all'].includes(view),[on,setOn]=useState<string|null>(null);
  const query=()=>{const q=new URLSearchParams({limit:'100',search:term});if(view==='inbox')q.set('view','relevant');if(tab==='skips')q.set('fit','skipped');if(tab==='saved')q.set('userState','saved');if(tab==='stretch')q.set('career','stretch');if(role)q.set('family',role);if(arrangement)q.set('arrangement',arrangement);q.set('where',where==='any'?'us_india':where);if(tab==='confirmed')q.set('sponsorship','explicit_yes');if(sort)q.set('sort',sort);if(posted)q.set('posted',posted);if(origin)q.set('origin',origin);return q;};
  const request=useRef(0), pageRequest=useRef<number|null>(null), activeQuery=useRef('');
  const queryKey=view+'?'+query().toString();activeQuery.current=queryKey;
  const [paging,setPaging]=useState(false);
  async function load(){if(view==='applications' && part==='resume')return;
    if(document.hidden||activeQuery.current!==queryKey)return;const token=++request.current;const current=()=>request.current===token&&activeQuery.current===queryKey;
    try{const q=query();const [list,registry,counts]=await Promise.all([listView?api(`/jobs?${q}`):null,api('/sources'),api('/stats')]);if(!current())return;if(list){setJobs(list.jobs);setCursor(list.nextCursor);setTotal(list.total);setFitSkips(list.fitSkips||0);}setSources(registry.sources);setStats(counts);setError('');}catch(e){if(current())setError((e as Error).message);}finally{if(current())setLoading(false);}}
  // 25 rows, then 25 more: what is loaded first, then the next page from the server.
  const [shown,setShown]=useState(25);
  async function more(){if(jobs.length>shown){setShown(shown+25);return;}if(pageRequest.current!==null||!cursor||activeQuery.current!==queryKey)return;const token=++request.current;pageRequest.current=token;setPaging(true);
    try{const q=query();q.set('cursor',cursor);const next=await api(`/jobs?${q}`);if(request.current!==token||activeQuery.current!==queryKey)return;setJobs(old=>{const ids=new Set(old.map(j=>j.id));return [...old,...next.jobs.filter((j:Job)=>!ids.has(j.id))];});setShown(n=>n+25);setCursor(next.nextCursor);}catch(e){if(request.current===token&&activeQuery.current===queryKey)setError((e as Error).message);}finally{if(pageRequest.current===token){pageRequest.current=null;setPaging(false);}}}
  useEffect(()=>{const t=setTimeout(()=>setTerm(search.trim()),250);return ()=>clearTimeout(t);},[search]);
  useEffect(()=>{setLoading(true);setShown(25);setOn(null);setCursor(null);pageRequest.current=null;setPaging(false);void load();const shown=()=>{if(!document.hidden)void load();};document.addEventListener('visibilitychange',shown);return ()=>{request.current++;document.removeEventListener('visibilitychange',shown);};},[view,part,tab,term,role,arrangement,where,sort,posted,origin]);
  // New jobs, triage verdicts and state changes show up as they happen; a dropped stream reloads on reconnect.
  useLive(()=>load(),undefined,3000);

  // Keyboard on any list of jobs (Inbox, Pipeline, Today): J/K move, Enter opens it beside the list (with a job open,
  // J/K open the next one), A applies and S skips the selected job in the Inbox. Never while typing.
  const [oneAtATime,setOneAtATime]=useState(false),cursorAt=useRef(-1);
  // The job you are on in Jobs' list: its facts are at the side, and Enter, A and S are for it.
  // Jobs ticked for "Prepare these applications" (phase 25).
  const [picked,setPicked]=useState<string[]>([]);
  // Applying to or skipping the job you are on moves you to the one that takes its place.
  const onAt=useRef(0),rowsNow=jobs.slice(0,shown);
  useEffect(()=>{if(!on||!listView)return;const i=rowsNow.findIndex(j=>j.id===on);if(i>=0)onAt.current=i;else setOn(rowsNow[Math.min(onAt.current,rowsNow.length-1)]?.id||null);},[on,jobs,shown]);
  const applyTo=async(id:string)=>{try{setNotice(preparationMessage(await prepareApplication(id)));void load();}catch(e){setError((e as Error).message);}};
  const skipJob=async(job:Job)=>{try{await setJobState(job,'dismissed',load);void load();}catch(e){setError((e as Error).message);}};
  useEffect(()=>{
    const key=async(e:KeyboardEvent)=>{
      if(!active || (e.target as HTMLElement)?.closest('.sidebar,.rail-toggle,.aq'))return;
      if(e.metaKey||e.ctrlKey||e.altKey||(e.target as HTMLElement)?.closest('input,textarea,select,[contenteditable],dialog,.folio'))return;
      if(oneAtATime&&listView)return; // the one-at-a-time card has its own keys
      const rows=[...document.querySelectorAll<HTMLElement>('main [data-job-id]')],k=e.key.toLowerCase();if(!rows.length)return;
      // Jobs' list goes by the job you are on, not by a row number: a refresh can move the rows.
      if(listView)cursorAt.current=rows.findIndex(r=>r.dataset.jobId===on);
      if(k==='j'||k==='k'){e.preventDefault();(document.activeElement as HTMLElement|null)?.blur();cursorAt.current=Math.max(0,Math.min(rows.length-1,cursorAt.current+(k==='j'?1:-1)));
        const r=rows[cursorAt.current];if(listView)setOn(r.dataset.jobId!);else rows.forEach((x,i)=>x.classList.toggle('kbd-selected',i===cursorAt.current));r.scrollIntoView({block:'nearest'});
        if(location.hash.startsWith('#application/'))location.hash=`#application/${r.dataset.jobId}`;return;}
      const r=rows[cursorAt.current];if(!r)return;
      // Enter on a button or link is that control's.
      if(k==='enter'){if(!(e.target as HTMLElement)?.closest('button,a,summary'))location.hash=`#application/${r.dataset.jobId}`;}
      else if(listView&&k==='a')await applyTo(r.dataset.jobId!);
      else if(listView&&k==='s'){const j=jobs.find(x=>x.id===r.dataset.jobId);if(j)await skipJob(j);}
    };
    addEventListener('keydown',key);return()=>removeEventListener('keydown',key);
  });
  async function submit(e: React.FormEvent) {
    e.preventDefault(); setSaving(true); setError('');
    try {
      const result = form.board.trim()
        ? await api('/sources', 'POST', {company: form.company, ...boardOf(form.board), careersUrl: form.careersUrl})
        : await api('/sources/find', 'POST', {company: form.company, url: form.careersUrl});
      setTask(result.taskId);
      setSourceLink(result.sourceId);
      setModal(null);
      setForm({...form, company: '', board: '', careersUrl: ''});
      setNotice(result.state === 'paused' ? 'This employer board is paused.' : result.added ? 'Following this board. The first check is queued.' : 'Already following this board.');
      void load();
    } catch (e) { setError((e as Error).message); }
    finally { setSaving(false); }
  }

  // A job title anywhere opens the job page.
  const open=(job:{id:string})=>{location.hash=`#application/${encodeURIComponent(job.id)}`;};
  // The Deck, the list and one at a time are three ways to decide on the same jobs; List or Deck is remembered.
  const way:Way=view==='deck'?'deck':oneAtATime?'one':'list';
  const setWay=(w:Way)=>{setOneAtATime(w==='one');const to=w==='deck'?'deck':view==='all'?'all':'inbox';if(to!=='all')rememberDecideMode(to);if(to!==view)navigate(to);};
  const ways=<DecideWay way={way} set={setWay} deck={view!=='all'}/>;
  const filters:Filters={tab,role,arrangement,where,posted,origin,sort,dense};
  const setWhere=(v:string)=>{setWhereState(v);try{localStorage.setItem('studio-where',v);}catch{}};
  const setFilter:SetFilter=(key,value)=>({tab:setTab,role:setRole,arrangement:setArrangement,where:setWhere,posted:setPosted,origin:setOrigin,sort:setSort,dense:setDense} as Record<keyof Filters,(v:any)=>void>)[key](value);
  const navigate=(value:string)=>{if(value!==view || location.hash.startsWith('#application/') || !active){setView(value);setTab('all');setSort('');}};
  const group=viewGroups.find(entry=>entry.views.includes(view));
  const counts:Record<string,number>={inbox:stats.inbox,all:stats.total,sources:sources.length};
  function field(key:keyof typeof form,title:string,options:{required?:boolean;type?:string;placeholder?:string}={}){return <label className="field">{title}<input type={options.type||'text'} required={options.required} placeholder={options.placeholder} value={form[key]} onChange={e=>setForm({...form,[key]:e.target.value})}/></label>;}
  return <div className="app">
  <aside id="studio-nav" className="sidebar">
    <a className="brand" href="#today" aria-label="JobSearch Studio home"><Logo/></a>
    <nav aria-label="Workspace">
      {viewGroups.filter(g=>!('hidden' in g)).map(({label,views:destinations})=><button key={label} className={destinations.includes(view)?'active':''}
        aria-current={destinations.includes(view)?'location':undefined} onClick={()=>navigate(destinations[0]==='deck'?decideMode():destinations[0])}><NavIcon name={label}/>{label}</button>)}
    </nav>
    <div className="local-status"><WorkingChip/></div>
    <p className="private"><span className="live-dot"/> Private. Your data is kept on this Mac.</p>
  </aside>
  <main inert={!active || location.hash.startsWith('#application/')} id="workspace-content" tabIndex={-1}>
  <React.Suspense fallback={<div className="empty"><span className="spinner"/>Loading…</div>}>
    <PageHeader parent={group && group.views.length>1 ? group.label : undefined} title={viewLabels[view]}>
      <UpdatingMark/>
      <Search/>
      <Palette views={viewLabels}/>
      <ThemeButton/>
      <button className="primary" onClick={()=>{setModal(view==='sources'?'source':'import');setError('');}}><Icon name="plus"/>{view==='sources'?'Add employer board':'Import a job'}</button>
    </PageHeader>
    <section className="content">
    {group && group.views.length>1 && <PageTabs label={group.label} tabs={group.views.filter(value=>value!=='deck').map(value=>({key:value,name:viewLabels[value],heading:group.headings?.[value],
      count:counts[value],unit:COUNT_WORD[value],current:view===value||(value==='inbox'&&view==='deck'),open:()=>navigate(value==='inbox'?decideMode():value)}))}/>}
    {VIEW_SAY[view] && <p className="view-purpose">{VIEW_SAY[view]}</p>}
  {error&&<div role="alert" className="banner error">{error}<button aria-label="Dismiss error" onClick={()=>setError('')}>×</button></div>}{notice&&<div role="status" className="banner notice"><Icon name="check"/>{notice}{sourceLink && notice.includes('board') && <> · <a href={sourceHref(sourceLink)}>Open board</a>{task && <> · <a href={taskHref(task)}>Background work</a></>}</>}<button aria-label="Dismiss notice" onClick={()=>setNotice('')}>×</button></div>}
  {view==='insights'?<Insights/>:
    view==='applications'?<Applications stage={part}/>:
    view==='people'?<People key={JSON.stringify([part, item, focus])} company={part||undefined} contactId={item||undefined} messageId={focus||undefined}/>:
    view==='targets'?<>
    <FollowedBoards sources={sources}/>
    <SponsorLeads/></>:
    view==='startups'?<Startups key={part} focus={part||undefined}/>:
    view==='posts'?<HiringPosts key={part} postId={part==='x' ? undefined : part||undefined} xOnly={part==='x'}/>:
    view==='deck'?<Deck ways={ways} where={where} setWhere={setWhere}/>:
    view==='setup'?<Setup step={part||undefined}/>:
    view==='today'?<Today part={part}/>:
    view==='answers'?<Columns>
    <Section title="Studio and new drafts">
    <Appearance/>
    <NotifySwitch/>
    <ResumeModeDefault/></Section>
    <Answers/></Columns>:
    view==='rules'?<Columns>
    <AutoApply/>
    {!BETA&&<><SiteTrust/>
    <DailyCheck/></>}
    <HeldBack/>
    <Section title="Links and accounts">
    <SavedLinks/>
    <NavMemory/>
    {!BETA&&<AccountsTable/>}{/* Everything about applying in one place (phase 8): the job-site accounts and Fill's diagnostics moved here from System; quiet until opened. */}<Fold className="diagnostics" summary="How Fill is doing: where it works, Fill by site, recipe study and saved page layouts">
    <SupportTable/>
    <Autofill/>
    <RecipeStudy/></Fold></Section>
    <LetterBank/></Columns>:
    view==='outreach'?<Columns>
    <Section title="Outreach" say="How your emails and messages go out. Studio never presses Send on LinkedIn.">
    <Sending linked={part==='gmail'}/>
    <SendRule linked={part==='rule'}/>
    <ReplyKit/>
    <ResumeBank linked={part==='bank'}/>
    <HunterAuto linked={part==='hunter'}/>
    <LinkedInLimits/></Section></Columns>:
    view==='activity'?<Columns><ActivityNow/><Activity/><FailedImports paste={()=>setModal('import')}/><Tasks key={part} taskId={part || undefined}/></Columns>:
    view==='settings'?<System/>:
    view==='sources'?<Columns>
    <Boards key={part} sources={sources} part={part} loading={loading} ago={ago} empty={<Empty type="sources" action={()=>setModal('source')}/>} reload={()=>void load()}
      queued={(id,taskId)=>{setSourceLink(id);setTask(taskId);setNotice('Employer board refresh queued.');}} notice={setNotice} fail={setError}/>
    <SourceYield/>
    {!BETA&&<Section title="Collected each day" say="Hiring posts and new startups, read once a day.">
    <ApifyPanel/>
    <BlueskyPanel/>
    <FormdPanel/>
    <StartupPortfolioSources/></Section>}</Columns>:<>
  <JobControls inbox={view==='inbox'} f={filters} set={setFilter} search={search} setSearch={setSearch} way={ways}/>
  {/* Never a number while loading (phase 7: "0 of 971" showed before the list came). */}
  <p className="list-say">{loading?'Loading…':<><b>{total}</b> {tab==='saved'?'in your shortlist':tab==='skips'?'skipped by the fit check':view==='all'?'saved records':'to decide'}
    {view==='inbox'&&tab==='all'&&total<stats.inbox&&` · ${stats.inbox-total} more outside your filters${where==='us'?' (US only)':''}`}
    {view==='inbox'&&tab==='all'&&fitSkips>0&&<> · {fitSkips} the fit check skipped: <button type="button" className="text-button" onClick={()=>setTab('skips')}>show them</button></>}</>}
    {!oneAtATime&&<span className="list-keys">keys: J/K move, Enter open, A apply, S skip</span>}</p>
  {loading?<div className="empty"><span className="spinner"/>Loading your workspace…</div>:jobs.length===0?<Empty type={stats.total===0?'inbox':'filtered'} action={()=>setModal('import')}/>:
    oneAtATime?<Triage jobs={jobs} done={()=>void load()}/>:
    <JobRows jobs={rowsNow} inbox={view==='inbox'} dense={dense} on={on} pick={setOn} picked={picked} setPicked={setPicked} open={open} apply={j=>void applyTo(j.id)} skip={j=>void skipJob(j)}
      save={j=>void setJobState(j,j.userState==='saved'?'seen':'saved',load).catch(e=>setError((e as Error).message))}/>}
  {!loading&&!oneAtATime&&(cursor||jobs.length>shown)&&<button className="secondary load-more" disabled={paging} onClick={()=>void more()}>{paging?'Loading more…':'Load more opportunities'}</button>}
  <div className="footnote"><span className="live-dot"/> Evidence, not guesses. Import time is kept separate from employer publication time.<a href="/api/v1/export">Export inventory ↗</a></div></>}
  </section></React.Suspense></main>
  {active&&modal&&<WorkspaceDialog labelledBy="modal-title" close={()=>setModal(null)}><section className="modal"><button className="close" aria-label="Close dialog" onClick={()=>setModal(null)}><Icon name="close"/></button><div className="eyebrow">GROW YOUR INBOX</div><h2 id="modal-title">{modal==='source'?'Follow an employer board':'Bring an opportunity in'}</h2><p>{modal==='source'?'Start with the employer’s own careers page. We’ll check its link to the board.':'Paste job links from any careers site. Each is read, fit-checked, and gets a JD file and a resume draft.'}</p>{error&&<div role="alert" className="banner error">{error}</div>}{modal==='source'?<form onSubmit={submit}>{field('company','Company name',{required:true,placeholder:'Example Company'})}{field('careersUrl','Official employer careers URL',{required:true,type:'url',placeholder:'https://company.com/careers'})}{field('board','Job board link (optional)',{required:false,placeholder:'Leave blank: Studio finds it on the careers page'})}<div className="hint">Public collection every 3 hours. An unverified board remains clearly labeled.</div><button className="primary submit" disabled={saving}>{saving?'Queuing…':'Add and collect board'}<Icon name="arrow"/></button></form>:<ImportBox close={()=>setModal(null)} onImported={()=>void load()} openJob={id=>{setModal(null);void open({id} as Job);}}/>}</section></WorkspaceDialog>}
  </div>;
}
function Empty({type,action}:{type:string;action:()=>void}){return <div className="empty"><div className="empty-illustration"><div/><div/><div/><span><Icon name={type==='sources'?'sources':'inbox'}/></span></div><div className="eyebrow">YOUR SEARCH STARTS HERE</div><h2>{type==='sources'?'Go straight to the source.':type==='filtered'?'No matches in this view.':'Make room for the right opportunity.'}</h2><p>{type==='sources'?'Add a Greenhouse, Ashby or Lever employer board to collect public openings and track source health.':type==='filtered'?'Try another queue or loosen your filters. Saved jobs remain in your shortlist.':'Import a job you’ve found, or add an employer board. We’ll keep the original evidence and explain what matches.'}</p><button className="secondary" onClick={action}><Icon name="plus"/>{type==='sources'?'Add your first board':'Import an opportunity'}</button><div className="empty-bottom">No sample jobs. Your inventory begins with real evidence.</div></div>;}
moveButtons();
createRoot(document.getElementById('root')!).render(<App/>);
// A newer build is served: a bar to reload, never a reload by itself (see watchForUpdate).
watchForUpdate(()=>{const bar=document.createElement('div');bar.className='update-bar';bar.setAttribute('role','status');
  bar.innerHTML='Studio was updated. <button type="button">Reload</button>';bar.querySelector('button')!.onclick=()=>location.reload();document.body.append(bar);});

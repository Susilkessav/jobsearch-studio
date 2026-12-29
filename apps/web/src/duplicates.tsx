import React, {useEffect, useState} from 'react';
import {FoldRow, Menu} from './pieces.tsx';
import {call} from './call.ts';
import {useLive} from './live.ts';
import {dayTime} from './dates.ts';

export function DuplicateQueue(){
  const [open,setOpen]=useState(false),[data,setData]=useState<any>(null),[error,setError]=useState('');
  const load=async()=>{const d=await call('/duplicates');setData(d);setError('');};
  useEffect(()=>{if(open)void load().catch(e=>setError(e.message));},[open]);
  useLive(()=>open?load().catch(e=>setError(e.message)):undefined);
  return <Menu label="Possible duplicates" title={`Review possible duplicates${data?` · ${data.total} groups`:''}`} opened={setOpen}>
    <p>Matching company and title suggest a comparison; they do not prove two listings are the same opening. Groups with approved resumes appear first.</p>
    {error&&<p role="alert">{error} <button className="secondary" onClick={()=>void load().catch(e=>setError(e.message))}>Retry</button></p>}
    {open&&!data&&!error&&<p role="status">Finding records to compare…</p>}
    {data?.groups.map((g:any)=><p key={g.jobId}><a href={`#application/${g.jobId}/duplicates`}>{g.company} · {g.title}</a>
      {' '}· {g.records} records · {g.approvedResumes} approved resume(s)</p>)}
    {data?.total===0&&<p>No unresolved company/title matches.</p>}
    {data?.nextOffset!==null&&data?.nextOffset!==undefined&&<button className="secondary" onClick={async()=>{
      try{const next=await call(`/duplicates?offset=${data.nextOffset}`);setData({...next,groups:[...data.groups,...next.groups]});}
      catch(e){setError((e as Error).message);}
    }}>Show more groups</button>}
  </Menu>;
}

export function DuplicateReview({jobId}: {jobId:string}) {
  const [data,setData]=useState<any>(null),[error,setError]=useState(''),[busy,setBusy]=useState('');
  const load=async()=>{const d=await call(`/jobs/${jobId}/duplicates`);setData(d);setError('');};
  useEffect(()=>{void load().catch(e=>setError(e.message));},[jobId]);
  useLive(()=>load().catch(e=>setError(e.message)),jobId);
  const decide=async(p:any,decision:string)=>{
    setBusy(p.right.id);setError('');
    try{
      const r=await call('/duplicates/resolve','POST',{left:p.left.id,right:p.right.id,revision:p.revision,decision});
      if(r.canonicalId){location.hash=`application/${r.canonicalId}`;await load();}else await load();
    }catch(e){setError((e as Error).message);}finally{setBusy('');}
  };
  if(!data)return error?<FoldRow label="Duplicates" title="Duplicate check unavailable">
    <p role="alert">{error}</p><button className="secondary" onClick={()=>void load().catch(e=>setError(e.message))}>Retry duplicate check</button></FoldRow>:null;
  if(!data.candidates.length&&!data.reconciled.length)return null;
  const title=data.candidates.length?`Possible duplicates: ${data.candidates.length}`:'Duplicate records reconciled';
  return <FoldRow label="Duplicates" title={title} open={location.hash.endsWith('/duplicates')}
    say={data.candidates.length?'Compare before preparing another application':'Original history retained'}>
    {error&&<p role="alert">{error}</p>}
    {data.candidates.map((p:any)=> <article className="checklist" key={p.right.id}>
      <strong>{p.evidence}</strong>
      {[p.left,p.right].map((j:any)=>{
        const w=p.work.find((w:any)=>w.id===j.id);
        return <div key={j.id}><a href={`#application/${j.id}`}>{j.company} · {j.title}</a>
          <p>{j.location||'Location unstated'} · {w.approvedResumes} approved resume(s) · {w.savedAnswers} saved answer(s) · {w.historyEvents} history events</p>
          <a href={j.url||undefined} target="_blank" rel="noreferrer">{j.url}</a>
          <details><summary>Posting text</summary><p>{j.description||'No posting text saved.'}</p></details>
        </div>;
      })}
      <p>Same opening keeps {p.keepId===p.left.id?'the first':'the second'} record and its existing approvals. Original histories stay recorded.
        This choice does not grant automatic submission permission or prove a new application URL.</p>
      {p.blocked&&<p role="note">{p.blocked}</p>}
      <div className="detail-actions">
        <button className="secondary" disabled={!!busy||!!p.blocked} onClick={()=>void decide(p,'same')}>Same opening · reconcile</button>
        <button className="secondary" disabled={!!busy} onClick={()=>void decide(p,'different')}>Different openings</button>
        <button className="secondary" disabled={!!busy} onClick={()=>void decide(p,'later')}>Decide later</button>
      </div>
    </article>)}
    {data.reconciled.map((j:any)=><RetainedHistory key={j.id} id={j.id}/>)}
  </FoldRow>;
}

function RetainedHistory({id}:{id:string}){
  const [events,setEvents]=useState<any[]|null>(null),[error,setError]=useState('');
  return <details onToggle={e=>{if(e.currentTarget.open&&!events)void call(`/duplicates/history/${id}`)
    .then(d=>setEvents(d.events)).catch(e=>setError(e.message));}}>
    <summary>Original history · {id}</summary>
    {error&&<p role="alert">{error}</p>}
    {events?.map((e,i)=><p key={i}>{dayTime(e.created_at)} · {e.kind.replaceAll('_',' ')}</p>)}
  </details>;
}

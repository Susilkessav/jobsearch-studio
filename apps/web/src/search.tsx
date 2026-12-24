import {jobPersonHref, postHref} from '../../../packages/contracts/src/studio-links.ts';
// Search everything Studio holds (the server's full-text index, search.ts): jobs with where each stands, your messages,
// hiring posts, people, companies, saved answers, approved resumes, company briefs and interview notes, in the top bar and in the command palette (⌘K or Ctrl+K), which also goes to any screen by name.
import React, {useEffect, useRef, useState} from 'react';
import {call} from './call.ts';

type Hit = {kind: 'job' | 'message' | 'post' | 'person' | 'brief' | 'note' | 'company' | 'startup' | 'answer' | 'resume'; ref: string; title: string; snippet: string; meta: string; href?: string; stage?: string};
const KIND = {job: 'job', message: 'message', post: 'hiring post', person: 'person', brief: 'company brief', note: 'interview notes', company: 'company', startup: 'startup', answer: 'saved answer', resume: 'resume'};
const hrefOf = (h: Hit) => h.href || (h.kind === 'brief' ? `#application/${encodeURIComponent(h.ref)}/company`
  : h.kind === 'note' ? `#application/${encodeURIComponent(h.ref)}/interview`
  : h.kind === 'job' ? `#application/${encodeURIComponent(h.ref)}`
  : h.kind === 'message' ? (h.ref.startsWith('people:') ? `#people/${encodeURIComponent(h.ref.slice(7))}` : jobPersonHref(h.ref))
  : h.kind === 'post' ? postHref(h.ref) : `#people/${encodeURIComponent(h.ref)}`);
// The snippet marks matched words with [ ]; shown in bold, as text (never as HTML).
const Snippet = ({s}: {s: string}) => <>{s.replace(/\s+/g, ' ').split(/(\[[^\]]*\])/).map((p, i) => p.startsWith('[') ? <b key={i}>{p.slice(1, -1)}</b> : p)}</>;

function useHits(q: string) {
  const [hits, setHits] = useState<Hit[]>([]), term = q.trim();
  useEffect(() => {
    if (term.length < 2) { setHits([]); return; }
    let live = true;
    const t = setTimeout(async () => { const d = await call(`/search?limit=12&q=${encodeURIComponent(term)}`).catch(() => ({hits: []})); if (live) setHits(d.hits); }, 150);
    return () => { live = false; clearTimeout(t); };
  }, [term]);
  return term.length < 2 ? [] : hits;
}

const Result = ({h, onPick, active}: {h: Hit; onPick: () => void; active?: boolean}) =>
  <a href={hrefOf(h)} onClick={onPick} className={active ? 'active' : ''}>{h.title}<small>{KIND[h.kind]}{h.meta ? ` · ${h.meta}` : ''}</small>
    {h.snippet && <small className="snippet"><Snippet s={h.snippet}/></small>}</a>;

export function Search() {
  const [q, setQ] = useState(''), [open, setOpen] = useState(false), hits = useHits(q);
  const done = () => { setOpen(false); setQ(''); };
  return <div className="global-search" onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false); }} onKeyDown={e => { if (e.key === 'Escape') setOpen(false); }}>
    <input type="search" aria-label="Search everything" placeholder="Search everything: jobs, people, companies, answers…  ⌘K" value={q} onChange={e => { setQ(e.target.value); setOpen(true); }} onFocus={() => setOpen(true)}/>
    {open && q.trim().length >= 2 && <div className="global-results">
      {hits.map(h => <Result key={h.kind + h.ref + h.title} h={h} onPick={done}/>)}
      {!hits.length && <span>No matches.</span>}
    </div>}
  </div>;
}

// ⌘K / Ctrl+K: type a screen's name or anything to search; ↑ ↓ to move, Enter to open, Esc to close.
export function Palette({views}: {views: Record<string, string>}) {
  const [open, setOpen] = useState(false), [q, setQ] = useState(''), [at, setAt] = useState(0), hits = useHits(q), box = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setOpen(o => !o); setQ(''); setAt(0); } };
    addEventListener('keydown', k); return () => removeEventListener('keydown', k);
  }, []);
  useEffect(() => { if (open) box.current?.focus(); }, [open]);
  if (!open) return null;
  const t = q.trim().toLowerCase();
  const go = Object.entries(views).filter(([, name]) => !t || name.toLowerCase().includes(t)).slice(0, t ? 4 : 13)
    .map(([key, name]) => ({href: `#${key}`, label: name, sub: 'go to', hit: undefined as Hit | undefined}));
  const items = [...go, ...hits.map(h => ({href: hrefOf(h), label: h.title, sub: `${KIND[h.kind]}${h.meta ? ` · ${h.meta}` : ''}`, hit: h}))];
  const pick = (i: number) => { const x = items[i]; if (!x) return; location.hash = x.href; setOpen(false); };
  return <div className="palette-backdrop" onMouseDown={e => { if (e.target === e.currentTarget) setOpen(false); }}>
    <div className="palette" role="dialog" aria-label="Command palette">
      <input ref={box} aria-label="Go to or search" placeholder="Go to a screen, or search everything…" value={q}
        onChange={e => { setQ(e.target.value); setAt(0); }}
        onKeyDown={e => { if (e.key === 'Escape') setOpen(false); else if (e.key === 'ArrowDown') { e.preventDefault(); setAt(a => Math.min(items.length - 1, a + 1)); }
          else if (e.key === 'ArrowUp') { e.preventDefault(); setAt(a => Math.max(0, a - 1)); } else if (e.key === 'Enter') { e.preventDefault(); pick(at); } }}/>
      <div className="global-results palette-results" role="listbox">
        {items.map((x, i) => x.hit ? <Result key={'h' + i} h={x.hit} active={i === at} onPick={() => setOpen(false)}/>
          : <a key={x.href} href={x.href} className={i === at ? 'active' : ''} onClick={() => setOpen(false)}>{x.label}<small>{x.sub}</small></a>)}
        {!items.length && <span>{t.length >= 2 ? 'No matches.' : 'Type to search.'}</span>}
      </div>
    </div>
  </div>;
}

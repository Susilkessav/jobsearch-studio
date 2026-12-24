// Find, don't scroll: the pieces every long list shares. A find bar that stays at the top ("/" jumps to it)
// and says how many rows match, groups that fold with their count, and the first few rows of a group with "Show all". The sorting rules are in find-rules.ts.
import React, {useEffect, useState} from 'react';

// "/" focuses the find box of the page you're on (Jobs' search too), unless you're typing somewhere.
if (typeof window !== 'undefined') addEventListener('keydown', e => {
  if (e.key !== '/' || e.metaKey || e.ctrlKey || (e.target as HTMLElement).closest?.('input,textarea,select,[contenteditable=true]')) return;
  const box = [...document.querySelectorAll<HTMLInputElement>('.find-bar input, .inbox-controls .toolbar .search input')].find(i => i.offsetParent);
  if (box) { e.preventDefault(); box.focus(); }
});

export function FindBar({label, value, onChange, shown, total, children}: {label: string; value: string; onChange: (v: string) => void; shown?: number; total?: number; children?: React.ReactNode}) {
  return <div className="find-bar">
    <label className="find-box"><span className="sr-only">{label}</span>
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>
      <input type="search" placeholder="Filter this list" value={value} onChange={e => onChange(e.target.value)}/>
      {value.trim() && total !== undefined && <span className="find-count" role="status">{shown} of {total}</span>}
      <kbd aria-hidden="true">/</kbd>
    </label>
    {children}
  </div>;
}

// A group of rows: folded or open, its count and anything due on the header, the first `cap` rows, then "Show all".
// While you search, matching groups open and show every match.
export function Group({id, title, sub, right, rows, open, searching, cap = 5}: {id?: string; title: React.ReactNode; sub?: React.ReactNode; right?: React.ReactNode;
  rows: React.ReactNode[]; open?: boolean; searching?: boolean; cap?: number}) {
  const [isOpen, setOpen] = useState(!!open), [all, setAll] = useState(false);
  useEffect(() => { setOpen(!!open); }, [open]);
  const shownOpen = isOpen || !!searching, list = all || searching ? rows : rows.slice(0, cap);
  return <details className="fold-group" id={id} open={shownOpen} onToggle={e => { const o = (e.currentTarget as HTMLDetailsElement).open; if (o !== shownOpen) setOpen(o); }}>
    <summary><span className="chev" aria-hidden="true">›</span><span className="group-title">{title}</span>{sub && <span className="group-sub">{sub}</span>}{right && <span className="group-right">{right}</span>}</summary>
    {shownOpen && <div className="group-rows">{list}
      {!all && !searching && rows.length > cap && <button className="show-all" onClick={() => setAll(true)}>Show all {rows.length}</button>}</div>}
  </details>;
}

// The first few of a long list, and the rest when you ask.
export function FirstFew({rows, cap = 5}: {rows: React.ReactNode[]; cap?: number}) {
  const [all, setAll] = useState(false);
  return <>{all ? rows : rows.slice(0, cap)}{!all && rows.length > cap && <button className="show-all" onClick={() => setAll(true)}>Show all {rows.length}</button>}</>;
}

// Folded until you open it, and not drawn until then: a long page's rarely used parts cost nothing while shut.
export function Fold({summary, className, open: start = false, children}: {summary: React.ReactNode; className?: string; open?: boolean; children: React.ReactNode}) {
  const [open, setOpen] = useState(start);
  return <details className={className ? `fold-lazy ${className}` : 'fold-lazy'} open={open} onToggle={e => setOpen((e.currentTarget as HTMLDetailsElement).open)}>
    <summary>{summary}</summary>{open && children}</details>;
}

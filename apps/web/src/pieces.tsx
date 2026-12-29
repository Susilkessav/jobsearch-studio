// The shared pieces every screen is built from (docs/DASHBOARD-CLEANUP.md phase 3): a header with tabs, a row, a setting,
// a card at the side, and one thing at a time. A screen moved in phase 4 uses these and drops its own versions. Sizes and
// colours are the tokens at the top of style.css, never numbers of its own.
import React, {useEffect, useLayoutEffect, useRef, useState} from 'react';

// The top of every page: where you are, the controls every page has, then the section's tabs.
export function PageHeader({parent, title, children}: {parent?: string; title: string; children?: React.ReactNode}) {
  return <header className="topbar">
    <h1 className="page-title">{parent && <><span className="breadcrumb">{parent}</span> <span className="slash">/</span> </>}{title}</h1>
    <div className="topbar-right">{children}</div>
  </header>;
}
export type Tab = {key: string; name: string; heading?: string; count?: number; unit?: string; mark?: 'done' | 'now'; tone?: string; current: boolean; open: () => void};
// A tab with a heading starts a group: the tabs up to the next heading share one tray, with the heading above it.
// tone: the tabs are stages, each in its stage's colour (tones.ts). after: a button that belongs to the tabs.
export function PageTabs({label, tabs, after}: {label: string; tabs: Tab[]; after?: React.ReactNode}) {
  const button = (t: Tab) => <button key={t.key} className={t.tone} aria-current={t.current ? 'page' : undefined} onClick={t.open}>{t.tone && <i className="stage-dot" aria-hidden="true"/>}{t.mark && <i className={`tab-mark ${t.mark}`} role="img" aria-label={t.mark === 'done' ? 'done' : 'needs you'}>{t.mark === 'done' ? '✓' : ''}</i>}{t.name}{t.count !== undefined && <span title={t.unit}> {t.count} <small>{t.unit}</small></span>}</button>;
  const groups: Tab[][] = [];
  for (const t of tabs) if (t.heading || !groups.length) groups.push([t]); else groups[groups.length - 1].push(t);
  return <nav className={`workspace-subnav${tabs.some(t => t.heading) ? ' grouped' : tabs.some(t => t.tone) ? ' stages' : ''}`} aria-label={label}>{groups.map(g => g[0].heading
    ? <div key={g[0].key} className="subnav-group" role="group" aria-label={g[0].heading}><b className="subnav-heading" aria-hidden="true">{g[0].heading}</b><div>{g.map(button)}</div></div>
    : g.map(button))}{after}</nav>;
}

// The page's main column with its cards beside it; the cards go below when there's no room.
export function Columns({side, children}: {side?: React.ReactNode; children: React.ReactNode}) {
  return <div className={side ? 'cols' : 'cols one'}><div className="col-main">{children}</div>{side && <div className="col-side">{side}</div>}</div>;
}
// Room for the facts at the side; without it they open under the row you pick.
const WIDE = '(min-width: 1101px)';
export function useWide() {
  const [wide, setWide] = useState(() => matchMedia(WIDE).matches);
  useEffect(() => { const m = matchMedia(WIDE), f = () => setWide(m.matches); m.addEventListener('change', f); return () => m.removeEventListener('change', f); }, []);
  return wide;
}
export function Section({title, say, action, children}: {title: string; say?: React.ReactNode; action?: React.ReactNode; children: React.ReactNode}) {
  return <section className="sect"><div className="sect-head"><h2>{title}</h2>{action}</div>{say && <p className="sect-say">{say}</p>}{children}</section>;
}

// One thing in a list: what it is, one line about it, what you can do.
// tone: the colour of its stage (tones.ts), on the mark.
// jobId: J and K move over rows that name a job (main.tsx). pick and current: a list whose facts show at the side.
export function Row({mark, tone, title, say, jobId, current, pick, children}: {mark?: string; tone?: string; jobId?: string; current?: boolean; pick?: () => void; title: React.ReactNode; say?: React.ReactNode; children?: React.ReactNode}) {
  return <div className="row" data-job-id={jobId} aria-current={current || undefined} onClick={pick} onFocus={pick}>{mark && <span className={tone ? `row-mark ${tone}` : 'row-mark'} aria-hidden="true">{mark.trim().charAt(0).toUpperCase()}</span>}
    <div className="row-main"><strong>{title}</strong>{say && <p>{say}</p>}</div>{children && <div className="row-do">{children}</div>}</div>;
}

// A row that opens in place: a list or a tool too long for the page, one line until you want it.
// linked: a link points at this row (#outreach/bank), so it opens and comes into view. open: it starts open where it is.
// lazy: not drawn until it is opened, so a rarely used part costs nothing while shut.
export function FoldRow({label, title, say, linked, id, open, lazy, children}: {lazy?: boolean; label: string; title: React.ReactNode; say?: React.ReactNode; linked?: boolean; id?: string; open?: boolean; children: React.ReactNode}) {
  const box = useRef<HTMLDetailsElement>(null), [seen, setSeen] = useState(!lazy || !!open);
  useEffect(() => { if (linked && box.current) { box.current.open = true; box.current.scrollIntoView({block: 'start'}); } }, [linked]);
  return <section aria-label={label} id={id}><details className="row-fold" ref={box} open={open || undefined} onToggle={e => { if (e.currentTarget.open) setSeen(true); }}><summary className="row"><div className="row-main"><strong>{title}</strong>{say && <p>{say}</p>}</div><span className="row-go">See</span></summary>
    <div className="row-inside">{seen && children}</div></details></section>;
}
// The choices a row has beyond its first ones; opening one row's closes another's.
export function More({children}: {children: React.ReactNode}) {
  return <details className="row-more" name="row-more"><summary>More</summary><div className="detail-actions">{children}</div></details>;
}
// A button that opens a small panel beside a list's find box. It closes when you go elsewhere on the page, or with Escape;
// not when you go to another window to copy something. on: something in it is set.
export function Menu({label, title, on, opened, children}: {label: string; title: React.ReactNode; on?: boolean; opened?: (open: boolean) => void; children: React.ReactNode}) {
  return <details className="filters" onToggle={e => opened?.(e.currentTarget.open)}
    onBlur={e => { if (document.hasFocus() && !e.currentTarget.contains(e.relatedTarget)) e.currentTarget.open = false; }}
    onKeyDown={e => { if (e.key === 'Escape') { e.currentTarget.open = false; e.currentTarget.querySelector('summary')!.focus(); } }}>
    <summary className={on ? 'on' : undefined}>{title}</summary>
    <div className="filters-panel" role="group" aria-label={label} tabIndex={-1}>{children}</div></details>;
}
// Every table: one look (style.css), and a wide one scrolls inside its own box.
export function Table({children}: {children: React.ReactNode}) {
  return <div className="table"><table>{children}</table></div>;
}

// One setting or fact: its name, its value now (or the control that changes it), and help under the name.
// num: a number at the right of its name, on one line (a side card's figures).
export function SettingRow({name, say, num, children}: {name: string; num?: boolean; say?: React.ReactNode; children: React.ReactNode}) {
  return <div className={num ? 'set-row num' : 'set-row'}><div className="set-name">{name}{say && <p>{say}</p>}</div><div className="set-value">{children}</div></div>;
}

// A setting with a few values: the one in use is pressed.
export function Choice<T extends string>({label, value, options, set, disabled}: {label: string; value: T; options: readonly (readonly [value: T, label: string, title?: string])[]; set: (v: T) => void; disabled?: boolean}) {
  return <div className="segmented" role="group" aria-label={label}>{options.map(([v, l, title]) =>
    <button key={v} type="button" title={title} aria-pressed={value === v} disabled={disabled} onClick={() => set(v)}>{l}</button>)}</div>;
}

export function SideCard({title, tag, children}: {title: string; tag?: React.ReactNode; children: React.ReactNode}) {
  return <section className="side-card"><h2>{title}{tag && <> {tag}</>}</h2>{children}</section>;
}

// One thing at a time: how far along you are and its keys, what it is, the choices (always in the same place, whatever the
// length of what follows), then the details to decide by.
// The next one turns in like a page, line by line. Only the words move: the buttons stay under your pointer and keep the
// keyboard, so Later can be pressed again at once.
// Dismiss alone is different: the card itself drops off the screen and a new one appears. What drops is a picture of the
// card taken at the click, and it drops only once the item has really gone, so one that couldn't be saved stays.
const SOFT = 'cubic-bezier(.22,1,.36,1)';
type Leaving = {card: HTMLElement; box: DOMRect; page: Element; at: number};
function drop({card, box, page}: Leaving) {
  Object.assign(card.style, {position: 'fixed', left: `${box.left}px`, top: `${box.top}px`, width: `${box.width}px`, height: `${box.height}px`, margin: '0', zIndex: '5', pointerEvents: 'none'});
  page.append(card);
  const fall = card.animate([{transform: 'none', opacity: 1, easing: 'ease-out'}, {transform: 'translateY(-8px) rotate(-.6deg)', opacity: 1, offset: .18, easing: 'cubic-bezier(.5,0,.85,.6)'},
    {transform: `translateY(${innerHeight - box.top}px) rotate(5deg)`, opacity: .2}], {duration: 680, fill: 'forwards', id: 'card-drop'});
  fall.onfinish = fall.oncancel = () => card.remove();
}
function useCardMoves(page: string) {
  const ref = useRef<HTMLElement>(null), shown = useRef(page), leaving = useRef<Leaving | null>(null);
  const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
  // Five seconds at most: after that the click and the change are not the same thing.
  const take = () => { const l = leaving.current; leaving.current = null; return l && Date.now() - l.at < 5000 ? l : null; };
  const press = (e: React.MouseEvent) => {
    const b = (e.target as Element).closest<HTMLElement>('[data-do]'), one = ref.current!;
    leaving.current = null;
    if (b?.dataset.do !== 'dismiss' || still()) return;
    const card = one.cloneNode(true) as HTMLElement;
    card.querySelectorAll('iframe,embed,object,[role=status]').forEach(x => x.remove()); card.querySelectorAll('[id]').forEach(x => x.removeAttribute('id'));
    card.inert = true; card.setAttribute('aria-hidden', 'true');
    leaving.current = {card, box: one.getBoundingClientRect(), page: one.closest('.content') || document.body, at: Date.now()};
  };
  useLayoutEffect(() => {
    if (shown.current === page) return;
    shown.current = page;
    const gone = take(), one = ref.current!;
    if (still()) return;
    if (gone) {
      drop({...gone, box: one.getBoundingClientRect()});
      const appear = one.animate([{opacity: 0, transform: 'scale(.96)'}, {opacity: 1, transform: 'none'}], {duration: 460, delay: 300, easing: SOFT, fill: 'backwards', id: 'card-appear'});
      return () => appear.cancel();
    }
    const lines = [...one.children], end = lines.findIndex(e => e.classList.contains('detail-actions'));
    const turns = lines.slice(0, end < 0 ? undefined : end).filter(e => !e.matches('[role=status]')).map((e, i) => e.animate(
      [{opacity: 0, transform: 'perspective(900px) translateX(36px) rotateY(-16deg)', transformOrigin: 'left'}, {opacity: 1, transform: 'none', transformOrigin: 'left'}],
      {duration: 460, delay: i * 35, easing: SOFT, fill: 'backwards', id: 'page-turn'}));
    return () => turns.forEach(t => t.cancel());
  }, [page]);
  // The last one drops too, though no card takes its place.
  useLayoutEffect(() => () => { const gone = take(); if (gone?.page.isConnected) drop(gone); }, []);
  return {ref, press};
}
export function OneAtATime({label, page, at, total, keys, message, about, actions, children}: {label: string; page: string; at: number; total: number | string; keys?: string;
  message?: string; about: React.ReactNode; actions: React.ReactNode; children?: React.ReactNode}) {
  const {ref, press} = useCardMoves(page);
  return <section ref={ref} onClickCapture={press} className="one" aria-label={label}>
    <p className="provenance">{at} of {total}{keys ? ` · keys: ${keys}` : ''}</p>
    {message && <p role="status" className="banner notice">{message}</p>}
    {about}
    <div className="detail-actions">{actions}</div>
    {children}
  </section>;
}

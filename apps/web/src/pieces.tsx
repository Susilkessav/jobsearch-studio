// The shared pieces every screen is built from (docs/DASHBOARD-CLEANUP.md phase 3): a header with tabs, a row, a setting,
// a card at the side, and one thing at a time. A screen moved in phase 4 uses these and drops its own versions. Sizes and
// colours are the tokens at the top of style.css, never numbers of its own.
import React, {useEffect, useRef, useState} from 'react';

// The top of every page: where you are, the controls every page has, then the section's tabs.
export function PageHeader({parent, title, children}: {parent?: string; title: string; children?: React.ReactNode}) {
  return <header className="topbar">
    <h1 className="page-title">{parent && <><span className="breadcrumb">{parent}</span> <span className="slash">/</span> </>}{title}</h1>
    <div className="topbar-right">{children}</div>
  </header>;
}
export type Tab = {key: string; name: string; heading?: string; count?: number; unit?: string; mark?: 'done' | 'now'; current: boolean; open: () => void};
export function PageTabs({label, tabs}: {label: string; tabs: Tab[]}) {
  return <nav className="workspace-subnav" aria-label={label}>{tabs.map(t => <React.Fragment key={t.key}>
    {t.heading && <b className="subnav-heading">{t.heading}</b>}
    <button aria-current={t.current ? 'page' : undefined} onClick={t.open}>{t.mark && <i className={`tab-mark ${t.mark}`} role="img" aria-label={t.mark === 'done' ? 'done' : 'needs you'}>{t.mark === 'done' ? '✓' : ''}</i>}{t.name}{t.count !== undefined && <span title={t.unit}> {t.count} <small>{t.unit}</small></span>}</button>
  </React.Fragment>)}</nav>;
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
// jobId: J and K move over rows that name a job (main.tsx). pick and current: a list whose facts show at the side.
export function Row({mark, title, say, jobId, current, pick, children}: {mark?: string; jobId?: string; current?: boolean; pick?: () => void; title: React.ReactNode; say?: React.ReactNode; children?: React.ReactNode}) {
  return <div className="row" data-job-id={jobId} aria-current={current || undefined} onClick={pick} onFocus={pick}>{mark && <span className="row-mark" aria-hidden="true">{mark.trim().charAt(0).toUpperCase()}</span>}
    <div className="row-main"><strong>{title}</strong>{say && <p>{say}</p>}</div>{children && <div className="row-do">{children}</div>}</div>;
}

// A row that opens in place: a list or a tool too long for the page, one line until you want it.
// linked: a link points at this row (#outreach/bank), so it opens and comes into view.
export function FoldRow({label, title, say, linked, children}: {label: string; title: React.ReactNode; say?: React.ReactNode; linked?: boolean; children: React.ReactNode}) {
  const box = useRef<HTMLDetailsElement>(null);
  useEffect(() => { if (linked && box.current) { box.current.open = true; box.current.scrollIntoView({block: 'start'}); } }, [linked]);
  return <section aria-label={label}><details className="row-fold" ref={box}><summary className="row"><div className="row-main"><strong>{title}</strong>{say && <p>{say}</p>}</div><span className="row-go">See</span></summary>
    <div className="row-inside">{children}</div></details></section>;
}

// One setting or fact: its name, its value now (or the control that changes it), and help under the name.
// num: a number at the right of its name, on one line (a side card's figures).
export function SettingRow({name, say, num, children}: {name: string; num?: boolean; say?: React.ReactNode; children: React.ReactNode}) {
  return <div className={num ? 'set-row num' : 'set-row'}><div className="set-name">{name}{say && <p>{say}</p>}</div><div className="set-value">{children}</div></div>;
}

// A setting with a few values: the one in use is pressed.
export function Choice<T extends string>({label, value, options, set, disabled}: {label: string; value: T; options: readonly (readonly [T, string])[]; set: (v: T) => void; disabled?: boolean}) {
  return <div className="segmented" role="group" aria-label={label}>{options.map(([v, l]) =>
    <button key={v} type="button" aria-pressed={value === v} disabled={disabled} onClick={() => set(v)}>{l}</button>)}</div>;
}

export function SideCard({title, tag, children}: {title: string; tag?: React.ReactNode; children: React.ReactNode}) {
  return <section className="side-card"><h2>{title}{tag && <> {tag}</>}</h2>{children}</section>;
}

// One thing at a time: how far along you are and its keys, what it is, the choices (always in the same place, whatever the
// length of what follows), then the details to decide by.
export function OneAtATime({label, at, total, keys, message, about, actions, children}: {label: string; at: number; total: number | string; keys?: string;
  message?: string; about: React.ReactNode; actions: React.ReactNode; children?: React.ReactNode}) {
  return <section className="one" aria-label={label}>
    <p className="provenance">{at} of {total}{keys ? ` · keys: ${keys}` : ''}</p>
    {message && <p role="status" className="banner notice">{message}</p>}
    {about}
    <div className="detail-actions">{actions}</div>
    {children}
  </section>;
}

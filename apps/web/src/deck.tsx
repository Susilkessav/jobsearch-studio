import {prepareApplication, preparationMessage} from './prepare.tsx';
// Jobs → Deck (docs/archive/JOB-DECK.md phases 1–2): five jobs at a time to decide. Where each one you picked is now is
// Pipeline's; the line under the cards counts them and links there (before, a copy of Pipeline's list). Apply prepares it the way Prepare does (nothing is submitted without your approval),
// Skip takes it out of the Inbox, Later sends it to the back. When all five are decided the next five come.
import React, {useEffect, useRef, useState} from 'react';
import {call} from './call.ts';
import {useLive} from './live.ts';
import {label, originLabel} from './labels.ts';
import {workspaceShortcut} from './shortcuts.ts';
import {Section, SettingRow} from './pieces.tsx';

type Card = {id: string; company: string; title: string; location: string; arrangement: string; postedDays: number | null; foundDays: number; origin?: string | null;
  verdict: string | null; fit: number | null; asks: {proven: number; total: number; missing: string[]}; sponsor: string | null; salary: string | null; later: boolean; approved?: boolean; sameOpening?: {id: string; title: string; ad: boolean}[]};
type Lane = 'preparing' | 'resume' | 'needs' | 'ready' | 'held' | 'submitted' | 'interviewing' | 'declined';
type Progress = {jobs: {jobId: string; company: string; title: string; lane: Lane; tab: string; label: string; step: string; href: string; since: number | null}[]; appliedToday: number; hold?: number; goal?: number; prepared?: string[]; best?: {taken: string[]; picked: number; goal: number; noNote: {id: string; company: string}[]}};
// Pipeline's stages and names (apps/server/src/pipeline.ts), so a deck job shows in the same stage on both screens.
const LANES: [Lane, string][] = [['preparing', 'Being prepared'], ['resume', 'Resume to approve'], ['needs', 'Needs you'], ['ready', 'Ready to fill'], ['held', 'Held for fit'], ['submitted', 'Submitted'], ['interviewing', 'Interviews and offers']];
// The US, or every country you look in: no "Anywhere".
const WHERE = [['us', 'US'], ['us_india', 'All my countries']] as const;
const POSTED = [['1d', '24 hours'], ['7d', 'Week'], ['30d', 'Month']] as const;
const posted = (c: Card) => c.postedDays === null ? `found ${c.foundDays ? `${c.foundDays}d ago` : 'today'}` : c.postedDays < 1 ? 'posted today' : `posted ${c.postedDays}d ago`;

export function Deck({ways, where, setWhere}: {ways: React.ReactNode; where: string; setWhere: (v: string) => void}) {
  const [cards, setCards] = useState<Card[] | null>(null), [done, setDone] = useState<Record<string, string>>({}), [set, setSet] = useState(0);
  const [sel, setSel] = useState(0), [busy, setBusy] = useState(''), [msg, setMsg] = useState(''), [last, setLast] = useState<{id: string; action: 'apply' | 'skip' | 'later'; company: string; previous?: string; revision?: number} | null>(null);
  // Posted within: kept between visits, like Where.
  const [within, setWithinState] = useState(() => localStorage.getItem('deck-posted') || '30d');
  const setWithin = (v: string) => { localStorage.setItem('deck-posted', v); setWithinState(v); };
  // Which jobs: all of them, or the best-fits trial (docs/SEND-FEWER.md). Kept between visits too.
  const [best, setBestState] = useState(() => localStorage.getItem('deck-best') === '1');
  const setBest = (v: boolean) => { localStorage.setItem('deck-best', v ? '1' : '0'); setBestState(v); };
  const [left, setLeft] = useState(0), [p, setP] = useState<Progress | null>(null), [anyway, setAnyway] = useState(false);
  // A deal that failed is not an empty deck ("No jobs left" showed while 182 waited, after a restart).
  const [failed, setFailed] = useState(false);
  const request = useRef(0), filter = `${where}|${within}|${best}`, currentFilter = useRef(filter); currentFilter.current = filter;
  const deal = async () => {
    if (currentFilter.current !== filter) return;
    const token = ++request.current, current = () => token === request.current && currentFilter.current === filter;
    setCards(null); setDone({}); setSel(0); setLast(null); setMsg(''); setFailed(false);
    try { const d = await call(`/deck?n=5&where=${where}&posted=${within}${best ? '&best=1' : ''}`);
      if (!current()) return;
      setCards(d.cards); setLeft(d.left); setSet(n => n + 1);
    } catch { if (current()) { setLeft(0); setCards([]); setFailed(true); } }
  };
  const loadProgress = () => call('/deck/progress').then(setP).catch(() => {});
  useEffect(() => { void deal(); return () => { request.current++; }; }, [where, within, best]);
  // Tried again by itself every 5 seconds until Studio answers.
  useEffect(() => { if (failed) { const t = setTimeout(() => void deal(), 5000); return () => clearTimeout(t); } }, [failed, where, within, best]);
  useEffect(() => { void loadProgress(); }, []);
  useLive(loadProgress, undefined, 3000);
  // What waits on you: questions and stops, and resumes to approve (two lanes since they follow Pipeline's stages).
  const needs = p?.jobs.filter(j => j.lane === 'needs' || j.lane === 'resume') || [], held = needs.length >= (p?.hold ?? 8) && !anyway;
  // A dealt card prepared elsewhere meanwhile (the Inbox's Prepare) counts as applied, so the next five can come.
  const prepared = new Set(best ? p?.best?.taken : p?.prepared), gone = (c: Card) => done[c.id] || (prepared.has(c.id) ? 'apply' : '');
  const open = cards?.filter(c => !gone(c)) || [];
  // All five decided: the next five, unless too much waits on you.
  useEffect(() => { if (cards?.length && !open.length && !held) { const t = setTimeout(() => void deal(), 700); return () => clearTimeout(t); } }, [open.length, held, where, within, best]);

  const act = async (c: Card | undefined, action: 'apply' | 'skip' | 'later') => {
    if (!c || busy || gone(c)) return; setBusy(c.id); setMsg('');
    try {
      const r = action === 'apply' && !best ? await prepareApplication(c.id) : await call(`/deck/${c.id}`, 'POST', {action: action === 'apply' ? 'best' : action});
      setDone(d => ({...d, [c.id]: action})); setLast({id: c.id, action, company: c.company, previous: r.previous, revision: r.revision});
      if (action === 'apply') { setMsg(`${c.company}: ${r.status === 'approved' ? 'counted. Its resume is already approved: open it below to finish and send it.' : preparationMessage(r)}`); void loadProgress(); }
      const next = cards!.findIndex(x => x.id !== c.id && !gone(x)); if (next >= 0) setSel(next);
    } catch (e) { setMsg((e as Error).message); } finally { setBusy(''); }
  };
  const undo = async () => {
    if (!last || last.action === 'apply') return;
    try { await call(`/deck/${last.id}`, 'POST', {action: 'undo', undo: {decision: last.action, previous: last.previous, revision: last.revision}}); setDone(d => { const {[last.id]: _, ...rest} = d; return rest; }); setMsg(`${last.company} is back.`); setLast(null); } catch (e) { setMsg((e as Error).message); }
  };
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (!workspaceShortcut(e)) return;
      const k = e.key.toLowerCase(), c = cards?.[sel];
      if (/^[1-5]$/.test(k) && cards?.[Number(k) - 1]) setSel(Number(k) - 1);
      else if (k === 'a') void act(c, 'apply'); else if (k === 's') void act(c, 'skip'); else if (k === 'l') void act(c, 'later');
      else if (k === 'u') void undo(); else if (k === 'enter' && c) location.hash = `#application/${c.id}`;
      else if (k === 'r' && needs[0]) location.hash = needs[0].href.slice(1);
    };
    addEventListener('keydown', key); return () => removeEventListener('keydown', key);
  });

  const lane = (l: Lane) => (p?.jobs || []).filter(j => j.lane === l);
  const declined = lane('declined').filter(j => j.tab !== 'closed'), closed = lane('declined').length - declined.length;
  return <section className="deck-view" aria-label="Job deck">
    <div className="dk-head">
      {ways}
      <div className="segmented where-switch" role="group" aria-label="Where the job is">{WHERE.map(([v, l]) => <button key={v} type="button" aria-pressed={where === v} onClick={() => setWhere(v)}>{l}</button>)}</div>
      <div className="segmented where-switch" role="group" aria-label="Which jobs"><button type="button" aria-pressed={!best} onClick={() => setBest(false)}>All fits</button><button type="button" aria-pressed={best} onClick={() => setBest(true)}>Best fits</button></div>
      <div className="segmented where-switch" role="group" aria-label="Posted within">{POSTED.map(([v, l]) => <button key={v} type="button" aria-pressed={within === v} onClick={() => setWithin(v)}>{l}</button>)}</div>
      <button className="secondary" disabled={!cards} onClick={() => void deal()}>Deal next 5</button>
    </div>
    <p className="list-say"><b>Set {set || 1}</b>{cards ? ` · ${open.length} of ${cards.length} left` : ''} · <span title="Jobs you pressed Apply on in the deck today; Pipeline → Submitted counts what was sent">picked today: <b>{p?.appliedToday ?? 0}</b> of {p?.goal ?? 10}</span>
      <span className="list-keys dk-keys"><kbd>1</kbd>–<kbd>5</kbd> pick · <kbd>A</kbd> apply · <kbd>S</kbd> skip · <kbd>L</kbd> later · <kbd>U</kbd> undo · <kbd>R</kbd> review</span></p>
    {best && p?.best && <p className="list-say"><b>{p.best.picked} of {p.best.goal}</b> best fits picked this week{p.best.picked >= p.best.goal ? ': that is the week’s number, though you can go on' : ''}. Fit 70 or more, posted in the last 14 days, one per company.
      {p.best.noNote.length > 0 && <> No message to anyone yet: {p.best.noNote.slice(0, 5).map((j, i) => <React.Fragment key={j.id}>{i > 0 && ', '}<a href={`#application/${encodeURIComponent(j.id)}/people`}>{j.company}</a></React.Fragment>)}{p.best.noNote.length > 5 ? ` and ${p.best.noNote.length - 5} more` : ''}.</>}</p>}
    {held && <div className="dk-hold" role="status">{needs.length} of your picks wait on you ({needs.filter(j => j.lane === 'resume').length} resumes to approve, {needs.filter(j => j.lane === 'needs').length} need you): clear a few first. <a href={needs[0].href}>Review the first</a><button className="secondary" onClick={() => setAnyway(true)}>Deal anyway</button></div>}
    {(msg || (last && last.action !== 'apply')) && <p role="status" className="banner notice">{msg || `${last!.company}: ${last!.action === 'skip' ? 'skipped' : 'moved to the back'}.`}
      {last && last.action !== 'apply' && <button className="text-button" onClick={() => void undo()}>Undo (U)</button>}</p>}
    {cards === null ? <div className="empty"><span className="spinner"/>Dealing five jobs…</div>
      : failed ? <div className="empty" role="alert"><p>Studio didn't answer, so the Deck couldn't be dealt. Your jobs are still there; trying again in a few seconds.</p><button className="secondary" onClick={() => void deal()}>Try now</button></div>
      : !cards.length ? <div className="empty"><p>{best ? 'No best fits left to deal' : 'No jobs left to deal'}{best ? ': see All fits above' : where === 'us' ? ' here: try All my countries above' : within !== '30d' ? ' this recent: try Month above' : ''}. New ones arrive as Studio collects them.</p></div>
      : <div className="dk-deck">{cards.map((c, i) => gone(c)
        ? <div key={c.id} className="dk-done"><b>{({apply: 'Applying', skip: 'Skipped', later: 'Later'} as Record<string, string>)[gone(c)]}</b>{gone(c) === 'apply' ? <a href={`#application/${c.id}`}>{c.company}</a> : c.company}</div>
        : <article key={c.id} className={`dk-card${i === sel ? ' sel' : ''}`} onClick={() => setSel(i)} aria-label={`${i + 1}: ${c.company}, ${c.title}`}
          {...swipe(dir => { setSel(i); void act(c, dir === 'right' ? 'apply' : dir === 'left' ? 'skip' : 'later'); }, !!busy)}>
          <span className="dk-n">{i + 1}</span>
          <div className="dk-co">{c.company}</div>
          <a className="dk-ti" href={`#application/${c.id}`}>{c.title}</a>
          <div className="dk-meta">{c.location || 'Location unstated'}{c.arrangement !== 'unknown' ? ` · ${label(c.arrangement)}` : ''} · {posted(c)} · <span className="origin">{originLabel(c.origin)}</span></div>
          {c.fit !== null && <div className="dk-fit"><span>fit <b>{c.fit}</b></span><span className="dk-meter"><i style={{width: `${Math.min(100, c.fit)}%`}}/></span></div>}
          {c.asks.total > 0 && <div className="dk-asks">{c.asks.proven} of {c.asks.total} top asks proven{c.asks.missing.length ? <><br/><span className="dk-gap">not in your facts: {c.asks.missing.join(', ')}</span></> : ''}</div>}
          {c.sameOpening?.map(o => <div className="dk-asks" key={o.id}>May be the same opening as <a href={`#application/${o.id}`}>{o.ad ? 'its ad' : "the employer's own posting"}</a>. Choose one.</div>)}
          <div className="dk-tags">
            {c.verdict && <span className="pill green">{c.verdict === 'APPLY' ? 'Fit check: apply' : 'Apply with a referral'}</span>}
            {c.sponsor && <span className="pill blue">{c.sponsor}</span>}
            {c.salary && <span className="pill neutral">{c.salary}</span>}
            {c.approved && <span className="pill green">Resume already approved</span>}
            {c.later && <span className="pill neutral">From Later</span>}
          </div>
          <div className="dk-acts">
            <button className="primary" data-do="go" disabled={!!busy} onClick={e => { e.stopPropagation(); void act(c, 'apply'); }}>{busy === c.id ? '…' : 'Apply'}</button>
            <button className="secondary" data-do="skip" disabled={!!busy} onClick={e => { e.stopPropagation(); void act(c, 'skip'); }}>Skip</button>
            <button className="secondary" data-do="later" disabled={!!busy} onClick={e => { e.stopPropagation(); void act(c, 'later'); }} aria-label="Later in this Deck">⤓</button>
          </div>
        </article>)}</div>}
    {cards && left > 0 && <p className="list-say">{left} more after these: {best ? 'best fit first, then newest.' : 'newest posting first.'}</p>}
    <Section title="Your picks" say="Jobs you applied to, here or in the list, in the last two weeks. Each opens in Pipeline.">
      <p className="dk-picks">{LANES.filter(([l]) => lane(l).length).map(([l, name]) => <a key={l} href={`#applications/${l}`}>{name} <b>{lane(l).length}</b></a>)}
        {closed > 0 && <a href="#applications/closed">Closed <b>{closed}</b></a>}{p && !p.jobs.length && 'None yet.'}</p></Section>
    {declined.length > 0 && <p className="list-say">The fit check turned down {declined.map(j => j.company).join(', ')} after Apply; nothing was prepared for {declined.length === 1 ? 'it' : 'them'}.</p>}
  </section>;
}

// Settings → Auto-apply (JOB-DECK.md phase 4): when the deck holds, and the daily goals Today's rings fill to.
const GOALS = [['apply', 'applications sent'], ['reach', 'messages sent'], ['goal', 'jobs picked']] as const;
export function DeckSettings() {
  const [d, setD] = useState<{hold: number; goal: number; apply: number; reach: number} | null>(null), [msg, setMsg] = useState('');
  useEffect(() => { void call('/deck/settings').then(setD).catch(() => {}); }, []);
  if (!d) return null;
  const put = async (b: object) => { try { setD(await call('/deck/settings', 'PUT', b)); setMsg('Saved.'); } catch (e) { setMsg((e as Error).message); } };
  return <><SettingRow name="Your Deck"><div className="set-form">
    <label>Stop dealing when <input className="short" type="number" min={1} max={30} defaultValue={d.hold} onBlur={e => void put({hold: Math.round(Number(e.target.value))})}/> picked jobs wait on you</label></div></SettingRow>
    <SettingRow name="Daily goals" say="The rings on Today. 0 hides a ring"><div className="set-form">
    {/* An emptied box is not a goal of 0: it goes back to what it was. */}
    {GOALS.map(([k, of]) => <label key={k}><input className="short" type="number" min={0} max={60} defaultValue={d[k]} onBlur={e => { if (e.target.value === '') e.target.value = String(d[k]); else if (Number(e.target.value) !== d[k]) void put({[k]: Math.round(Number(e.target.value))}); }}/> {of}</label>)}</div>
    {msg && <p role="status">{msg}</p>}</SettingRow></>;
}

// Deck phase 3: swipe a card on a touch screen or with the mouse: right Apply, left Skip, down Later, the same
// actions as A, S and L (and Undo still works). The card follows the pointer and slides out; with Reduce motion it
// doesn't move. A press that starts on a button or link is that control's, not a swipe.
const FAR = 110;
function swipe(done: (dir: 'right' | 'left' | 'down') => void, off: boolean) {
  let start: {x: number; y: number; id: number} | null = null;
  const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
  const move = (el: HTMLElement, dx: number, dy: number) => { if (!still()) el.style.transform = dx || dy ? `translate(${dx}px, ${Math.max(0, dy)}px) rotate(${dx / 30}deg)` : ''; };
  return {
    onPointerDown: (e: React.PointerEvent<HTMLElement>) => {
      if (off || (e.target as HTMLElement).closest('button, a, input, select, textarea')) return;
      start = {x: e.clientX, y: e.clientY, id: e.pointerId}; e.currentTarget.setPointerCapture(e.pointerId); e.currentTarget.classList.add('dragging');
    },
    onPointerMove: (e: React.PointerEvent<HTMLElement>) => { if (start?.id === e.pointerId) move(e.currentTarget, e.clientX - start.x, e.clientY - start.y); },
    onPointerUp: (e: React.PointerEvent<HTMLElement>) => {
      if (start?.id !== e.pointerId) return;
      const dx = e.clientX - start.x, dy = e.clientY - start.y, el = e.currentTarget; start = null; el.classList.remove('dragging');
      const dir = Math.abs(dx) >= FAR && Math.abs(dx) > dy ? (dx > 0 ? 'right' : 'left') : dy >= FAR ? 'down' : null;
      if (!dir) { move(el, 0, 0); return; }
      if (!still()) el.style.transform = dir === 'down' ? 'translateY(120%)' : `translateX(${dir === 'right' ? 140 : -140}%) rotate(${dir === 'right' ? 12 : -12}deg)`;
      done(dir);
      // If the action failed the card is still here: bring it back once the slide is over.
      setTimeout(() => { if (el.isConnected) move(el, 0, 0); }, 700);
    },
    onPointerCancel: (e: React.PointerEvent<HTMLElement>) => { start = null; e.currentTarget.classList.remove('dragging'); move(e.currentTarget, 0, 0); },
  };
}

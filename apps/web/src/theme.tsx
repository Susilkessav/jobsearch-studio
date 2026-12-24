// Light and dark: a button in the top bar switches between them; Settings → Appearance can follow the Mac
// instead. public/theme.js sets the theme before the first paint; this keeps it in step after that.
import React, {useSyncExternalStore} from 'react';
import {Choice, SettingRow} from './pieces.tsx';

type Pref = 'system' | 'light' | 'dark';
const mq = matchMedia('(prefers-color-scheme: dark)');
const subs = new Set<() => void>();
let pref: Pref = (() => { try { const v = localStorage.getItem('studio-theme'); return v === 'light' || v === 'dark' ? v : 'system'; } catch { return 'system'; } })();
const resolved = () => pref === 'system' ? (mq.matches ? 'dark' : 'light') : pref;
function apply() { document.documentElement.dataset.theme = resolved(); subs.forEach(f => f()); }
function setTheme(p: Pref) {
  pref = p;
  try { if (p === 'system') localStorage.removeItem('studio-theme'); else localStorage.setItem('studio-theme', p); } catch { /* private window: this visit only */ }
  apply();
}
mq.addEventListener('change', apply);
const useTheme = () => useSyncExternalStore(f => { subs.add(f); return () => { subs.delete(f); }; }, () => `${pref}:${resolved()}`);

const Sun = () => <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>;
const Moon = () => <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" aria-hidden="true"><path d="M20 14.5A8 8 0 0 1 9.5 4 8 8 0 1 0 20 14.5z"/></svg>;

export function ThemeButton() {
  useTheme();
  const dark = resolved() === 'dark';
  return <button className="theme-button" onClick={() => setTheme(dark ? 'light' : 'dark')} aria-label={`Switch to ${dark ? 'light' : 'dark'} theme`}>
    {dark ? <Sun/> : <Moon/>}<span>{dark ? 'Light' : 'Dark'}</span></button>;
}

export function Appearance() {
  useTheme();
  return <SettingRow name="Appearance" say="The button at the top switches light and dark.">
    <Choice label="Theme" value={pref} set={setTheme} options={[['system', 'Match my Mac'], ['light', 'Light'], ['dark', 'Dark']]}/></SettingRow>;
}

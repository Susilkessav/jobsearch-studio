// Clicking the toolbar icon opens the side panel.
chrome.sidePanel.setPanelBehavior({openPanelOnActionClick: true});

// F13 auto-apply: every 5 minutes, ask the dashboard for a job that is due (10–12 hours after you reached out). It
// opens the posting and, beside it, a run page (sidepanel.html in auto mode) in background tabs; the run page fills it
// and either stops before Submit (trial) or submits after the dashboard's readiness check. One run at a time.
const API = 'http://127.0.0.1:4328/api/v1';
// Studio's own background browser loads a copy of this extension marked "runner" (apps/server/src/runner.ts): it asks
// for work every 30 seconds, says so, and leaves the heartbeat (which reports your Chrome's copy) alone.
const RUNNER = chrome.runtime.getManifest().version_name === 'runner';
// Your Chrome asks every minute (it was 5): forms for you to submit fill one after another into the Ready
// to submit group, at most 10 waiting at once, so a sitting has a row of filled tabs (docs/STEADY-APPLYING.md phase 3).
chrome.alarms.create('auto', {periodInMinutes: RUNNER ? 0.5 : 1});
const READY_GROUP = 'Ready to submit · Studio';
const readyTabs = async () => { const [g] = await chrome.tabGroups?.query({title: READY_GROUP}).catch(() => []) || []; return g ? chrome.tabs.query({groupId: g.id}) : []; };
// The submission tracker (owner: "track it without me clicking I submitted"). Every tab Studio filled is watched
// for two days: when it loads a page, and once a minute, the page-state table (filler.js studioState) reads it, and a
// confirmation page records the application in Studio with the page's own words. Nothing is clicked or typed.
const WATCH_MS = 2 * 86400000;
async function watched() {
  const all = await chrome.storage.local.get(null), now = Date.now(), out = [];
  for (const [k, v] of Object.entries(all)) if (k.startsWith('watch-')) {
    if (!v?.jobId || now - v.at > WATCH_MS) { await chrome.storage.local.remove(k); continue; }
    out.push({tabId: Number(k.slice(6)), ...v});
  }
  return out;
}
async function checkConfirmation(tabId, w) {
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (!tab) { await chrome.storage.local.remove(`watch-${tabId}`); return; }
  if (tab.status !== 'complete' || !/^https:/.test(tab.url || '')) return;
  // Its frames too: an employer's page can hold the form, and then the thank-you page, in one (7.3).
  const target = {tabId, allFrames: true};
  await chrome.scripting.executeScript({target, world: 'MAIN', files: ['filler.js']}).catch(() => {});
  const thanks = (await chrome.scripting.executeScript({target, world: 'MAIN',
    func: () => globalThis.studioState ? {...globalThis.studioState(), url: location.href, text: document.body.innerText.slice(0, 8000)} : null}).catch(() => [])).map(x => x.result).filter(x => x?.state === 'confirmation');
  if (!thanks.length) return;
  const {token} = await chrome.storage.local.get('token'); if (!token) return;
  let r = null;
  for (const x of thanks) { r = await fetch(`${API}/jobs/${encodeURIComponent(w.jobId)}/submitted`, {method: 'POST', headers: {'x-studio-token': token, 'content-type': 'application/json'},
    body: JSON.stringify({evidence: 'confirmation_page', attempt: w.attempt, url: x.url, text: x.text})}).catch(() => null); if (r?.status !== 422) break; }
  // Recorded, or already recorded (409): this tab's job is done. Anything else (422: not verifiable) tries again later.
  if (r && (r.ok || r.status === 409)) await chrome.storage.local.remove(`watch-${tabId}`);
  // A startup's job (STARTUP-FLOW phase 4): who to tell, waiting in the side panel, with a mark on the Studio button.
  if (r?.ok) { const t = await fetch(`${API}/startups/after-apply/${encodeURIComponent(w.jobId)}`, {headers: {'x-studio-token': token}}).then(x => x.ok ? x.json() : null).catch(() => null);
    if (t?.tell) { await chrome.storage.local.set({tell: {...t.tell, at: Date.now()}}); chrome.action.setBadgeText({text: '1'}).catch(() => {}); chrome.action.setBadgeBackgroundColor({color: '#c98a1b'}).catch(() => {}); } }
}
async function checkWatched() { for (const w of await watched()) await checkConfirmation(w.tabId, w).catch(() => {}); }
chrome.tabs.onUpdated.addListener((tabId, info) => {
  if (info.status !== 'complete') return;
  void chrome.storage.local.get(`watch-${tabId}`).then(x => x[`watch-${tabId}`] && checkConfirmation(tabId, x[`watch-${tabId}`])).catch(() => {});
});

// Some thank-you pages replace the form without loading anything (Ashby), and the once-a-minute look misses one in a tab
// closed sooner than that. So a filled page tells Studio when its words change to a confirmation's; the
// same reading and server check as above decide.
const tellWhenSent = () => {
  if (globalThis.__studioTell) return; let left = 10, wait = 0;
  const look = () => { wait = 0; if (left > 0 && /thank(s| you) for (applying|submitting)|application.{0,40}(submitted|received)|received your application/i.test(document.body?.innerText || '')) { left--; chrome.runtime.sendMessage({studioThanks: true}).catch(() => {}); } };
  globalThis.__studioTell = new MutationObserver(() => { wait ||= setTimeout(look, 300); });
  globalThis.__studioTell.observe(document.documentElement, {childList: true, subtree: true, characterData: true});
};
chrome.storage.onChanged?.addListener((changes, area) => {
  if (area === 'local') for (const [k, c] of Object.entries(changes)) if (k.startsWith('watch-') && c.newValue)
    void chrome.scripting.executeScript({target: {tabId: Number(k.slice(6)), allFrames: true}, func: tellWhenSent}).catch(() => {});
});
chrome.runtime.onMessage.addListener((m, sender) => {
  if (!m?.studioThanks || !sender.tab?.id) return;
  const id = sender.tab.id; void chrome.storage.local.get(`watch-${id}`).then(x => x[`watch-${id}`] && checkConfirmation(id, x[`watch-${id}`])).catch(() => {});
});

// A filled tab whose application has gone out (from this tab, another tab, or another listing of the same posting)
// closes, so it can't be submitted a second time (one posting was applied to 3 times from old
// filled tabs). The tab you're looking at is left alone until you move on.
async function closeSent() {
  const tabs = await readyTabs(); if (!tabs.length) return;
  const keys = tabs.map(t => `ready-${t.id}`), seen = await chrome.storage.local.get(keys);
  const jobIds = [...new Set(Object.values(seen))]; if (!jobIds.length) return;
  const {token} = await chrome.storage.local.get('token'); if (!token) return;
  const r = await fetch(`${API}/auto/applied`, {method: 'POST', headers: {'x-studio-token': token, 'content-type': 'application/json'}, body: JSON.stringify({jobIds})}).then(x => x.json()).catch(() => null);
  const sent = new Set(r?.applied || []);
  for (const t of tabs) if (sent.has(seen[`ready-${t.id}`]) && !t.active) { await chrome.tabs.remove(t.id).catch(() => {}); await chrome.storage.local.remove(`ready-${t.id}`); }
}
chrome.tabs.onRemoved.addListener(id => { chrome.storage.local.remove([`ready-${id}`, `watch-${id}`]).catch(() => {});
  void chrome.storage.local.get(null).then(all => chrome.storage.local.remove(Object.keys(all).filter(k => k.startsWith('held-') && all[k]?.tabId === id))).catch(() => {}); });
chrome.alarms.onAlarm.addListener(async a => {
  if (a.name !== 'auto') return;
  await checkWatched(); // every minute, run or no run
  const runs = await chrome.tabs.query({url: chrome.runtime.getURL('sidepanel.html') + '?auto=*'});
  // Studio's own browser runs up to 3 at once (phase 8; the server never hands out two on one site). Your Chrome
  // keeps one at a time: its filled forms wait in Ready to submit for you.
  if (runs.length >= (RUNNER ? 3 : 1)) return;
  if (!RUNNER) await closeSent();
  if (!RUNNER && (await readyTabs()).length >= 10) return; // ten filled tabs wait for you: submit some first
  const {token} = await chrome.storage.local.get('token'); if (!token) return;
  const headers = {'x-studio-token': token, 'content-type': 'application/json'};
  const jobSitePermission = await chrome.permissions.contains({origins: ['https://*/*']}).catch(() => false);
  // Newer files on disk (an update): reload, between runs only (no run tab is open here), so Chrome runs the new code.
  const beat = RUNNER ? null : await fetch(`${API}/extension/heartbeat`, {method: 'POST', headers, body: JSON.stringify({version: chrome.runtime.getManifest().version, jobSitePermission})}).then(x => x.json()).catch(() => null);
  if (beat?.onDisk && beat.onDisk !== chrome.runtime.getManifest().version) { chrome.runtime.reload(); return; }
  const r = await fetch(`${API}/auto/next`, {method: 'POST', headers,
    body: JSON.stringify({...(RUNNER ? {runner: true, contract: 2} : {}), version: chrome.runtime.getManifest().version})}).then(x => x.json()).catch(() => null);
  if (!r?.jobId || !r.url) return;
  // Every ending names its run. Nothing was opened to fill here, so Submit can't have been pressed. (An older server gives
  // no runId; it ends the job's run from the rest.)
  const stop = (code, reason) => fetch(`${API}/auto/${encodeURIComponent(r.jobId)}/report`, {method: 'POST', headers,
    body: JSON.stringify({outcome: 'left_for_you', ...(r.runId ? {runId: r.runId, code, submit: 'no'} : {}), reason})}).catch(() => {});
  // Without your one-time OK for the site, Chrome won't let the run read the page: say so without opening anything.
  const origin = `${new URL(r.url).protocol}//${new URL(r.url).hostname}/*`;
  if (!(await chrome.permissions.contains({origins: [origin]}))) { await stop('other', `Chrome hasn't allowed the extension on ${new URL(r.url).hostname}: press "Allow auto-apply on job sites" in the side panel once, then Run again`); return; }
  // The run page gets its run and the contract the server speaks: without both it never presses Submit.
  const tab = await chrome.tabs.create({url: r.url, active: false}).catch(() => null);
  const page = tab && new URLSearchParams({auto: r.jobId, tab: tab.id, ...(r.grant ? {grant: r.grant} : {}), ...(r.runId ? {run: r.runId} : {}), ...(r.contract ? {contract: r.contract} : {})});
  if (!page || !(await chrome.tabs.create({url: `${chrome.runtime.getURL('sidepanel.html')}?${page}`, active: false}).catch(() => null)))
    await stop('interrupted', "Chrome couldn't open the page for this run.");
});

// The LinkedIn button (linkedin.js) talks to the dashboard through here, and only for these calls: a draft, recording the
// message you sent or a connection request, and a reply in a conversation you opened. Only from linkedin.com tabs.
// "Next ready tab" on a filled form's note: the next tab in the Ready to submit group (back to the first after the last).
chrome.runtime.onMessage.addListener(m => {
  if (!m?.studioNextReady) return;
  void (async () => {
    const [current] = await chrome.tabs.query({active: true, currentWindow: true}), tabs = await readyTabs();
    const others = tabs.filter(t => t.id !== current?.id); if (!others.length) return;
    const next = others.find(t => t.index > (current?.index ?? -1)) || others[0];
    await chrome.tabs.update(next.id, {active: true});
  })();
});
// "Show me" on a stopped run (docs/UNIVERSAL-APPLYING.md 3.9): the tab it stopped on, only while it is the very page the
// run left (same address and same document; a reload, another posting or a reused tab number isn't). Never another page.
chrome.runtime.onMessage.addListener((m, sender, reply) => {
  if (!m?.studioShow) return;
  if (sender.frameId !== 0 || !/^http:\/\/127\.0\.0\.1:4328\//.test(sender.url || '')) { reply({ok: false}); return; }
  (async () => {
    const {jobId, runId, field} = m.studioShow, key = `held-${jobId}`, held = (await chrome.storage.local.get(key))[key];
    if (!held || held.runId !== runId) return reply({ok: false});
    const tab = await chrome.tabs.get(held.tabId).catch(() => null);
    const [at] = tab?.url === held.url ? await chrome.scripting.executeScript({target: {tabId: tab.id}, func: () => location.href}).catch(() => []) : [];
    if (!at || at.documentId !== held.documentId || at.result !== held.url) { await chrome.storage.local.remove(key); return reply({ok: false}); }
    await chrome.tabs.update(tab.id, {active: true}); await chrome.windows.update(tab.windowId, {focused: true}).catch(() => {});
    if (field) await chrome.scripting.executeScript({target: {tabId: tab.id, allFrames: true}, args: [field], func: id => {
      const el = document.getElementById(id) || document.getElementsByName(id)[0]; if (el) { el.scrollIntoView({block: 'center'}); el.focus({preventScroll: true}); } }}).catch(() => {});
    reply({ok: true});
  })().catch(() => reply({ok: false}));
  return true;
});
chrome.runtime.onMessage.addListener((m, sender, reply) => {
  if (!m?.studioLinkedInJob) return;
  const panel = sender.url?.split('?')[0] === chrome.runtime.getURL('sidepanel.html');
  const page = sender.frameId === 0 && /^https:\/\/www\.linkedin\.com\//.test(sender.url || '');
  const {company, jobId} = m.studioLinkedInJob;
  if ((!panel && !page) || typeof company !== 'string' || company.length > 200 ||
      (jobId !== undefined && (typeof jobId !== 'string' || jobId.length > 64))) {
    reply({error: 'Not allowed.'}); return;
  }
  const key = `linkedin-job:${company.replace(/["“”]/g, '').trim().replace(/\s+/g, ' ').toLowerCase()}`;
  (async () => {
    if (jobId) await chrome.storage.session.set({[key]: jobId});
    reply({jobId: (await chrome.storage.session.get(key))[key] || ''});
  })().catch(() => reply({}));
  return true;
});
chrome.runtime.onMessage.addListener((m, sender, reply) => {
  if (!m?.studioApi) return;
  const p = String(m.studioApi), allowed = ['/outreach/linkedin-draft', '/outreach/linkedin-sent', '/outreach/linkedin-invite', '/outreach/linkedin-reply', '/outreach/linkedin-thread', '/extension/linkedin-applied'].includes(p);
  if (sender.frameId !== 0 || !allowed || !/^https:\/\/www\.linkedin\.com\//.test(sender.url || '')) { reply({error: 'Not allowed.'}); return; }
  (async () => {
    const {token} = await chrome.storage.local.get('token'); if (!token) return reply({error: 'Pair the extension first (open the side panel).'});
    const r = await fetch(API + p, {method: 'POST', headers: {'x-studio-token': token, 'content-type': 'application/json'}, body: JSON.stringify(m.body || {})});
    const d = await r.json().catch(() => ({})); reply(r.ok ? d : {error: d.error || d.message || `Dashboard error ${r.status}`});
  })().catch(e => reply({error: /fetch/i.test(e.message) ? 'Studio is not running. Double-click Open Studio in the JobSearchStudio folder (or: npm run up).' : e.message}));
  return true;
});
chrome.commands?.onCommand.addListener(async c => {
  if (c !== 'studio-draft') return;
  const [tab] = await chrome.tabs.query({active: true, currentWindow: true});
  if (tab?.id && /^https:\/\/www\.linkedin\.com\//.test(tab.url || '')) chrome.tabs.sendMessage(tab.id, {studioDraftFocused: true}).catch(() => {});
});

// When the extension updates, Chrome stops the copy running in open LinkedIn tabs and doesn't start the new one there,
// so the ✦ Studio draft button and reply recording went quiet until each tab was reloaded. Put them back now.
// linkedin.js clears its earlier bars first, as the side panel's own check relies on.
chrome.runtime.onInstalled?.addListener(async () => {
  if (chrome.runtime.getManifest?.().version_name === 'early preview') return; // no LinkedIn in the early version
  for (const t of await chrome.tabs.query({url: 'https://www.linkedin.com/*'}).catch(() => []))
    if (t.id) chrome.scripting.executeScript({target: {tabId: t.id}, files: ['job-picker.js', 'linkedin.js']}).catch(() => {});
});

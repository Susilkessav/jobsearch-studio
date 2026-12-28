const API = 'http://127.0.0.1:4328/api/v1', DASH = 'http://127.0.0.1:4328';
const $ = id => document.getElementById(id);
// The most choices of one question the server reads (OPTIONS_MAX in run-codes.ts; fill-repair.test.ts keeps them the same).
const OPTIONS_MAX = 5000;
let fillTarget = null, scannedUrl = '', scannedJob = '';
let token = '', state = {match: null, ready: []}, found = [], jobId = '', frameId = 0, scanned = [], rows = [], tabId = 0, sheetMode = false;
// Field ids a recipe filled on this page (its "covers"): the regular fill leaves them alone instead of asking again.
let recipeCovers = [];
// Learn from your edits (on until learnUntil, set in the dashboard's Answers). recipeAsks: list picks a recipe left to
// you, by element id ({value, options}), so the pick you make on the page is remembered as that value's list choice.
let learnUntil = null, recipeAsks = new Map();
// What is supported where (support.json): shown for the page you're on, so an untested step is never a surprise.
let support = null, pageUrl = '';
// Waiting for a verification email: the Stop waiting button ends the wait (polling only while one is active).
let waiting = false;
// On someone's LinkedIn profile: the job's message templates, with their first name in. Fill message types into the box
// that's open on the page (connection note or message); it never presses Send. I sent it starts the job's auto-apply
// clock and saves the person.
// The early public version has no LinkedIn, hiring posts, startups or emailed codes (apps/server/src/beta.ts).
const BETA = globalThis.chrome?.runtime?.getManifest?.()?.version_name === 'early preview';
const isLinkedIn = url => !BETA && /^https:\/\/www\.linkedin\.com\//.test(url || '');
const LINKEDIN_PROFILE = /^https:\/\/www\.linkedin\.com\/in\/[^/?#]+/;
let tplJobs = [], tplMatched = new Set(), tplWhy = null, tplUrl = '', tplPerson = {name: '', first: '', url: '', company: ''};
const tplWriting = new Set(); let tplRecipient = {name: '', url: ''};
// Which job you're reaching out about: the job this page is, else your jobs at the company the person works at (read
// from their profile), else you pick. Never another company's drafts by default.
async function showTemplates(tab, pageJobId) {
  const url = (tab?.url || '').split('#')[0], samePage = url === tplUrl; tplUrl = url;
  if (!samePage) { tplPerson = {name: '', first: '', url: '', company: ''}; tplRecipient = {name: '', url: ''}; }
  const reread = !samePage || !tplPerson.name; // the name may not have been on the page yet last time
  if (reread && LINKEDIN_PROFILE.test(url) && await sitePermission(tab.url)) {
    const [{result} = {}] = await chrome.scripting.executeScript({target: {tabId: tab.id}, func: () => {
      const text = e => (e?.innerText || '').trim(), name = text(document.querySelector('main h1') || document.querySelector('h1'));
      // Their current company: the top card's "Current company: X" button, else the first experience entry, else "… at X" in the headline.
      let company = (/Current company:\s*([^.]+)/i.exec(document.querySelector('[aria-label^="Current company" i]')?.getAttribute('aria-label') || '') || [])[1] || '';
      if (!company) { const li = document.getElementById('experience')?.closest('section')?.querySelector('li'); const spans = li ? [...li.querySelectorAll('span[aria-hidden="true"]')].map(text).filter(Boolean) : []; company = (spans[1] || '').split('·')[0]; }
      if (!company) company = (/\b(?:at|@)\s+([^|,·]+)/.exec(text(document.querySelector('main .text-body-medium'))) || [])[1] || '';
      return {name, company: company.trim()};
    }}).catch(() => [{}]);
    const name = String(result?.name || '').split('•')[0].trim();
    tplPerson = {name, first: name.split(/\s+/)[0] || '', url, company: result?.company || ''};
  }
  const company = tplPerson.company || (isLinkedIn(url) ? new URL(url).searchParams.get('company') || '' : '');
  const d = await api(`/outreach/for?jobId=${encodeURIComponent(pageJobId || '')}&company=${encodeURIComponent(company)}`).catch(() => null);
  if (!d) { $('tpl').hidden = true; return; }
  tplJobs = [...d.matched, ...d.others]; tplMatched = new Set(d.matched.map(x => x.jobId)); tplWhy = d.why;
  $('tpl').hidden = !tplJobs.length && !LINKEDIN_PROFILE.test(url); if ($('tpl').hidden) return;
  const keep = samePage ? $('tpljob').value : '';
  const remembered = await studioLinkedInJob(company);
  const selected = remembered.jobId && tplJobs.some(x => x.jobId === remembered.jobId) ? remembered.jobId :
    keep && tplJobs.some(x => x.jobId === keep) ? keep : d.matched.length === 1 ? d.matched[0].jobId : '';
  const picker = studioJobPicker({jobs: tplJobs, value: selected, suggested: d.matched.map(j => j.jobId), onChange: id => {
    if (id !== picker.value && $('tpltext').value.trim() && !confirm('Replace the current template with this job’s template?')) return false;
  }});
  picker.id = 'tpljob'; $('tpljob').replaceWith(picker);
  picker.onchange = () => {
    const job = tplJobs.find(j => j.jobId === picker.value);
    if (job) void studioLinkedInJob(job.company, job.jobId);
    renderTemplate(true);
  };
  if (selected && !remembered.jobId) {
    const job = tplJobs.find(j => j.jobId === selected);
    if (job) void studioLinkedInJob(job.company, job.jobId);
  }
  if (samePage && keep && $('tpljob').value === keep && !(reread && tplPerson.first)) return; // the panel refreshed on the same page: keep your edits
  if (!samePage || (reread && tplPerson.first)) $('tplfirst').value = tplPerson.first;
  renderTemplate(true);
}
async function writeTemplates() {
  const id = $('tpljob').value; if (!id) return;
  tplWriting.add(id); renderTemplate(false);
  try {
    const r = await api(`/jobs/${id}/outreach/templates`, {}), kept = r.templates.filter(t => t.note), j = tplJobs.find(x => x.jobId === id);
    if (j) j.templates = kept.length ? kept : null;
    tplWriting.delete(id);
    if ($('tpljob').value === id) { renderTemplate(true); if (kept.length < r.templates.length) $('tplmsg').textContent = `Kept ${kept.length} of ${r.templates.length}: the others didn't pass the fact checks (the job's page in the dashboard shows why).`; }
  } catch (e) { tplWriting.delete(id); if ($('tpljob').value === id) renderTemplate(false); $('tplmsg').textContent = e.message; }
}
function renderTemplate(kinds) {
  const j = tplJobs.find(x => x.jobId === $('tpljob').value), writing = !!j && tplWriting.has(j.jobId);
  $('tplfor').innerHTML = j ? `For <b>${esc(j.company)} · ${esc(j.title)}</b> <span class="muted">(${tplMatched.has(j.jobId) && tplWhy ? esc(tplWhy) : 'you picked it'})</span>`
    : tplPerson.company ? `<span class="warn">No saved job at ${esc(tplPerson.company)}.</span> <span class="muted">Pick one, or import that company's job first.</span>` : '<span class="muted">Pick the job you\'re reaching out about.</span>';
  $('tplwrite').hidden = !j || !!j.templates; $('tplwrite').disabled = writing; $('tplwrite').textContent = writing ? 'Writing (a minute or two)…' : 'Write templates for this job';
  $('tplbody').hidden = !j?.templates;
  if (!j?.templates) { $('tplmsg').textContent = j && !writing ? `No templates for ${j.company} yet.` : ''; return; }
  if (kinds) { const k = $('tplkind').value; $('tplkind').innerHTML = j.templates.map(t => `<option value="${esc(t.kind)}">${esc(t.label)}</option>`).join(''); if (k && j.templates.some(t => t.kind === k)) $('tplkind').value = k; }
  const t = j.templates.find(x => x.kind === $('tplkind').value) || j.templates[0];
  const first = $('tplfirst').value.trim().split(/\s+/)[0], isMsg = $('tpllen').value === 'message';
  // A connection note has no subject; a message (InMail) does.
  $('tplsubject').hidden = !isMsg; $('tplsubject').value = isMsg && t?.subject ? t.subject : '';
  $('tpltext').value = t ? t[$('tpllen').value].replace(/\{\{FirstName\}\}/g, first || '{{FirstName}}') : '';
  $('tplmsg').textContent = first ? `For ${tplPerson.name || first}. Read it, edit it, then Fill message (on LinkedIn) or Copy.` : 'Type their first name above (read automatically on a LinkedIn profile).';
}
// Fill: puts the text into whatever message box is open on the page (a profile's note or message, an InMail or a
// message window opened from search), in any frame. {{FirstName}} left in the text is taken from the name at the top
// of that message window. It never presses Send.
async function fillTemplate() {
  const tab = await activeTab(), text = $('tpltext').value, subject = $('tplsubject').hidden ? '' : $('tplsubject').value;
  if (!isLinkedIn(tab?.url)) throw new Error('Open the LinkedIn message or connection note first.');
  const fill = (t, subj) => {
    if (location.origin !== 'https://www.linkedin.com') return {none: true, seen: 0, visible: 0, labels: []};
    // Every element, including inside open shadow roots (parts of LinkedIn's newer pages live there).
    const all = (sel, root = document) => { const out = [...root.querySelectorAll(sel)]; for (const e of root.querySelectorAll('*')) if (e.shadowRoot) out.push(...all(sel, e.shadowRoot)); return out; };
    const vis = e => !!e && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
    const label = e => [e.getAttribute('aria-label'), e.getAttribute('placeholder'), e.getAttribute('aria-placeholder'), e.id, e.getAttribute('name'), typeof e.className === 'string' ? e.className : ''].join(' ').toLowerCase();
    const found = all('textarea, [contenteditable="true"], [contenteditable=""], [role="textbox"]'), boxes = found.filter(e => vis(e) && !/search|comment|subject/.test(label(e)));
    const box = boxes.find(e => /message|note|msg-form/.test(label(e))) || boxes.at(-1);
    if (!box) return {none: true, seen: found.length, visible: found.filter(vis).length, labels: found.slice(0, 5).map(e => `${e.tagName.toLowerCase()} "${label(e).trim().slice(0, 40)}"`)};
    const win = box.closest('[role="dialog"], .msg-overlay-conversation-bubble, .artdeco-modal, form, aside') || box.getRootNode().host?.parentElement || document.body;
    // The ✦ button's reader (linkedin.js) when it runs in this frame; this copy only for a frame it doesn't.
    const shared = globalThis.studioLinkedInPerson?.(win);
    const nameEl = shared ? null : [...win.querySelectorAll('.artdeco-entity-lockup__title, h2, h3, a[href*="/in/"]')].find(e => /^[A-Z][\p{L}'.-]*( [\p{L}'.-]+){1,3}$/u.test((e.innerText || '').trim()) && !/^new message$/i.test(e.innerText.trim()));
    const name = shared ? shared.name : (nameEl?.innerText || '').trim(), link = shared ? shared.profileUrl : (nameEl?.closest('a[href*="/in/"]') || win.querySelector('a[href*="/in/"]'))?.href || '';
    if (/\{\{FirstName\}\}/.test(t)) { if (!name) return {need: true}; t = t.replace(/\{\{FirstName\}\}/g, name.split(/\s+/)[0]); }
    const sub = subj && all('input[name="subject"], input[placeholder*="Subject" i]').find(vis);
    if (sub) { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(sub, subj); sub.dispatchEvent(new Event('input', {bubbles: true})); }
    box.focus();
    if (box.tagName === 'TEXTAREA') { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(box, t); box.dispatchEvent(new Event('input', {bubbles: true})); }
    else { const r = document.createRange(); r.selectNodeContents(box); const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r); document.execCommand('insertText', false, t); }
    return {kind: box.id === 'custom-message' ? 'note' : 'message', name, link, subject: !!sub};
  };
  // The page itself first; then every frame on it (a message window can sit in its own frame).
  let results = [], error = '';
  try { results = await chrome.scripting.executeScript({target: {tabId: tab.id}, args: [text, subject], func: fill}); } catch (e) { error = e.message; }
  if (!results.some(f => f?.result && !f.result.none)) try { results = await chrome.scripting.executeScript({target: {tabId: tab.id, allFrames: true}, args: [text, subject], func: fill}); } catch (e) { error ||= e.message; }
  const r = results.map(f => f?.result).find(x => x && !x.none);
  if (!r) { const seen = results.map(f => f?.result).filter(Boolean);
    $('tplmsg').textContent = error && !seen.length ? `Couldn't reach the page: ${error}` : `No message box found (looked in ${seen.length} frame${seen.length === 1 ? '' : 's'}: ${seen.reduce((n, x) => n + x.seen, 0)} text boxes, ${seen.reduce((n, x) => n + x.visible, 0)} visible${seen.flatMap(x => x.labels).length ? `; ${seen.flatMap(x => x.labels).slice(0, 4).join(', ')}` : ''}). Open the message first, then Fill message; if it's open, send me this line.`; return; }
  if (r.need) { $('tplmsg').textContent = "Couldn't read who the message is to: type their first name above."; return; }
  tplRecipient = {name: r.name || tplPerson.name, url: r.link || tplPerson.url};
  if (r.name && !$('tplfirst').value.trim()) $('tplfirst').value = r.name.split(/\s+/)[0];
  $('tplmsg').textContent = `Filled the ${r.kind === 'note' ? 'connection note' : 'message'}${r.subject ? ' and subject' : ''}${r.name ? ` to ${r.name}` : ''}. Check it and press Send on LinkedIn yourself, then I sent it.`;
}
async function sentTemplate() {
  const j = tplJobs.find(x => x.jobId === $('tpljob').value); if (!j) { $('tplmsg').textContent = 'Pick the job first.'; return; }
  const kind = $('tplkind').value;
  const who = tplRecipient.name ? tplRecipient : tplPerson;
  const name = who.name || prompt('Who did you send this to? Enter their first and last name.')?.trim();
  const text = $('tpltext').value.replace(/\{\{FirstName\}\}/g, name?.split(/\s+/)[0] || '').trim();
  if (!name || !text) { $('tplmsg').textContent = 'Enter the recipient and the text you sent.'; return; }
  const box = $('tpllen').value === 'note' ? 'note' : $('tplsubject').value ? 'inmail' : 'message';
  // The template as it was before your edits, so Studio can tell which wording gets answers.
  const t = j.templates?.find(x => x.kind === kind), draft = t?.[$('tpllen').value]?.replace(/\{\{FirstName\}\}/g, name.split(/\s+/)[0]);
  await api('/outreach/linkedin-sent', {jobId: j.jobId, name, profileUrl: who.url, kind, box, text, ...(draft ? {wording: t.fallback ? 'short' : 'template', draft} : {})});
  $('tplmsg').textContent = `Recorded in People. Check Auto-apply for the status of ${j.company}.`;
}
async function copyText(s) { try { await navigator.clipboard.writeText(s); return true; } catch { const t = document.createElement('textarea'); t.value = s; t.style.position = 'fixed'; t.style.opacity = '0'; document.body.appendChild(t); t.select(); const ok = document.execCommand('copy'); t.remove(); return ok; } }
// Is the Studio draft button running on this LinkedIn tab, and what does it see? Shown in the templates card.
async function linkedInCheck(tab) {
  let r = await chrome.tabs.sendMessage(tab.id, {studioPing: true}).catch(() => null);
  // Not running (the tab was open before the extension was reloaded): put it in now, no tab reload needed.
  if (!r) { await chrome.scripting.executeScript({target: {tabId: tab.id}, files: ['job-picker.js', 'linkedin.js']}).catch(() => {}); r = await chrome.tabs.sendMessage(tab.id, {studioPing: true}).catch(() => null); }
  if (tab.id !== tabId || tab.url !== pageUrl) return;
  $('libtn').hidden = false;
  $('libtn').textContent = !r ? 'The ✦ Studio draft button isn\'t running on this tab: reload the LinkedIn tab. If it still isn\'t, open chrome://extensions → JobSearch Studio → Details → Site access, and allow linkedin.com.'
    : r.matched ? `✦ Studio draft button: in ${r.matched} message box${r.matched === 1 ? '' : 'es'} on this page.`
    : `Studio couldn't detect an editable LinkedIn message box (${r.visible} visible text boxes; ${r.shadows} open shadow roots; ${r.frames || 0} visible frames). ` +
      'If your note is already open, this layout may be unsupported. You can copy a message template and paste it into the note yourself.';
}
const AMBIG = "An email with a code arrived from the job platform, but it doesn't say which application it's for, so it wasn't used. Check it's for this one, then enter it on the page yourself.";
const waitStep = async () => { for (let i = 0; i < 10 && waiting; i++) await new Promise(x => setTimeout(x, 500)); return waiting; };
const startWait = () => { waiting = true; $('stopwait').hidden = false; }, endWait = () => { waiting = false; $('stopwait').hidden = true; };
const norm = s => String(s || '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
const sha256 = async bytes => [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(x => x.toString(16).padStart(2, '0')).join('');
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'}[c]));
// During an Auto-apply run every message is also a step Studio shows live (job page, deck, Working now;).
let lastStep = '';
// What is kept outside this panel (a run's steps and reason, why a Fill stopped) never holds an email address, a code or
// a phone number, which a site's own message can repeat. What you see here is unchanged.
const noPrivate = t => String(t || '').replace(/\S+@\S+/g, '(email)').replace(/\+?\d[\d\s().-]{2,}\d/g, '(number)');
let fillProgress = null, fillProgressTimer;
function clearFillProgress() {
  clearInterval(fillProgressTimer); fillProgress = null; $('fill-progress').hidden = true;
}
function fillClock() {
  if (!fillProgress) return;
  const p = fillProgress, now = p.ended || Date.now();
  const time = ms => { const s = Math.floor(Math.max(0, ms) / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
  $('fill-progress-time').textContent = `Elapsed ${time(now - p.started)}${p.active ? ` · this step ${time(now - p.stepAt)}` : ''}`;
}
function fillStage(stage, state = 'working', detail = '') {
  if (!fillProgress?.active) return;
  if (stage !== fillProgress.stage) fillProgress.stepAt = Date.now();
  fillProgress.stage = stage;
  $('fill-progress').hidden = false; $('fill-progress').dataset.state = state;
  $('fill-progress-state').textContent = {working: 'Working', waiting: 'Needs you', done: 'Fill finished', stopped: 'Stopped'}[state];
  $('fill-progress-stage').textContent = stage;
  $('fill-progress-detail').textContent = detail;
  const s = fillProgress.summary;
  $('fill-progress-counts').textContent = s ? `${s.filled} fields filled · ${s.kept} kept · ${s.needsYou} need review` : '';
  fillClock();
}
function startFillProgress(j) {
  clearFillProgress();
  fillProgress = {active: true, jobId: j.id, started: Date.now(), stepAt: Date.now(), summary: null};
  $('fill-progress-job').textContent = `${j.company} — ${j.title}`;
  fillStage('Starting Fill', 'working', `${j.company} — ${j.title}`);
  fillProgressTimer = setInterval(fillClock, 1000);
}
function finishFillProgress() {
  if (!fillProgress?.active) return;
  if (fillProgress.jobId !== jobId) { clearFillProgress(); return; }
  const s = fillProgress.summary, needs = s && (s.needsYou || s.requiredOpen);
  fillStage(runCode ? 'Fill stopped' : s ? needs ? 'Fill finished — review needed' : 'Ready for your review' : 'Nothing was filled',
    runCode ? 'stopped' : needs || !s ? 'waiting' : 'done', $('msg').textContent);
  fillProgress.active = false; fillProgress.ended = Date.now();
  clearInterval(fillProgressTimer); fillClock();
}
const say = t => {
  $('posting-recovery').hidden = true; $('msg').textContent = t;
  if (fillProgress?.active) $('fill-progress-detail').textContent = t;
  if (typeof autoJob === 'string' && autoJob && t && t !== lastStep) {
    lastStep = t; api(`/auto/${autoJob}/step`, {text: noPrivate(t).slice(0, 300)}).catch(() => {});
  }
};
// Opening or importing the posting is still available when confirmation is declined or a match conflicts.
function postingRecovery(j, tab, code) {
  if (autoJob || j.id !== jobId || $('tools').hidden || !['identity_unknown', 'identity_conflict'].includes(code) || !/^https:\/\//.test(tab?.url || '')) return;
  const open = $('open-posting');
  open.hidden = !/^https:\/\//.test(j.url || '');
  if (!open.hidden) open.href = j.url;
  else open.removeAttribute('href');
  $('import-page').onclick = async () => {
    const now = await activeTab().catch(() => null);
    if (now?.id !== tab.id || now.url !== tab.url) { say('The page changed. Press Fill again to check this page.'); return; }
    await importJob();
  };
  $('posting-recovery').hidden = false;
}
// A Fill that stops with a message is kept with the job too, like one that throws: the UW sign-in refusal, a CAPTCHA, a
// closed job or a confirmation page stopped unseen, so "Fill didn't work" could not be traced afterwards.
// code: the run's main code for it (contract C4), used if this ends an automatic run.
// runDetail: what exactly it was, under that code (packages/contracts/src/run-codes.ts); the server drops one that doesn't fit.
let runCode = '', runDetail = '';
const reportStop = async (j, reason, code = 'other', detail = runDetail) => { runCode = code; runDetail = detail; if (!j?.id || !reason) return; const t = await activeTab().catch(() => null);
  api('/extension/fill-stop', {jobId: j.id, url: /^https:/.test(t?.url || '') ? t.url : undefined, reason: noPrivate(reason).slice(0, 500)}).catch(() => {}); };
const stopped = (code, why, detail = '') => Object.assign(new Error(why), {runCode: code, runDetail: detail});
// How far this run got (run-codes.ts STAGES), kept with its record.
const atStage = stage => { if (autoJob && autoRunId) api(`/auto/${autoJob}/step`, {stage, runId: autoRunId}).catch(() => {}); };
// Where a value came from, in the panel's words (plan 0.8). Approved: one you OK'd as it was offered, one your standing OK
// covers, and any sensitive saved answer that fills (it never does without your OK).
const sourceOf = r => !r?.value ? '' : r.approved === r.value || (r.source === 'answer' && r.status === 'fill' && (r.sensitive || r.eeo)) ? 'Approved'
  : {model: 'Model suggestion', answer: 'Your saved answer', kb: 'Your facts'}[r.source] || '';
// The server's note on a model's answer says "from your facts", but the model wrote it.
const noteOf = r => r.source === 'model' ? String(r.note || '').replace(/\bfrom your facts\b/gi, 'by the model') : r.note;
const MODEL_NOTE = 'Model suggestion: read it before you submit';
const GREENHOUSE = /(^|\.)greenhouse\.io$/;
// F13 auto-apply run: this page was opened by background.js for one job and one tab (?auto=<job>&tab=<id>&grant=…).
const AUTO = new URLSearchParams(location.search), autoJob = AUTO.get('auto') || '', autoTab = Number(AUTO.get('tab')) || 0, autoGrant = AUTO.get('grant') || '';
// The run this page is, and the contract its server speaks. Without both, nothing here may be armed or submitted.
const autoRunId = AUTO.get('run') || '', proven = AUTO.get('contract') === '2' && !!autoRunId;
// The tab the run is in: the one background.js opened, or one a press there opened. gone: this page is closing.
let runTab = autoTab, gone = false;
let manualFill = null, pageRefresh = 0;
let cancelManualConfirm = null;
async function confirmManualForm(j, tab, url) {
  say('Waiting for you to confirm the job and form address. Nothing has been filled.');
  fillStage('Waiting for your confirmation', 'waiting', $('msg').textContent);
  $('manual-match-job').textContent = `${j.company} — ${j.title}${j.location ? ` · ${j.location}` : ''}`;
  $('manual-match-url').textContent = url === tab.url ? url : `Page: ${tab.url}\nForm: ${url}`;
  $('manual-match').hidden = false;
  return new Promise(resolve => {
    const finish = yes => {
      $('manual-match').hidden = true; cancelManualConfirm = null;
      $('manual-match-yes').onclick = $('manual-match-no').onclick = null;
      if (yes) {
        say('Checking the job, approved resume and form again…');
        fillStage('Checking your confirmation', 'working', $('msg').textContent);
      }
      resolve(yes);
    };
    cancelManualConfirm = () => finish(false);
    $('manual-match-yes').onclick = () => finish(true);
    $('manual-match-no').onclick = () => finish(false);
  });
}
let lastRun = null, lastRecipe = null, recipeJob = null;
// The verified posting page this Fill left by pressing Apply or the navigator's choice: a sign-in page or form
// it leads to, on that site or an employer's ATS, is the same application (the server checks it, /extension/match via).
let cameFrom = null;
const via = j => cameFrom?.jobId === j.id && Date.now() - cameFrom.at < 15 * 60000 ? `&via=${encodeURIComponent(cameFrom.url)}` : '';
let fillAttempt = '';
// Has a run pressed anything (Apply, the navigator's choice, a sign-in) since its page last loaded? Then what the page
// shows may be another job's form, at this job's own address, and nothing on it is proof. Set before every such press,
// and cleared only once the page has truly loaded afresh (freshLoad), so its address alone decides what it shows.
let pressed = false;
// Is this page, or the document that would be filled (url), the job's? Every check names the job and the tab's title. ok:
// it may be read and looked around. form: for a run, only with the server's proof that this document is the posting's own
// form. A run never uses `via`; a Fill you press may (reached), and what it finds is good for that Fill only.
async function matched(j, tab, url = tab.url, reached = false) {
  const q = new URLSearchParams({url, jobId: j.id, title: tab.title || ''});
  if (autoJob) { q.set('auto', '1'); q.set('page', tab.url); q.set('fresh', pressed ? '0' : '1'); }
  const d = await api(`/extension/match?${q}${reached && !autoJob ? via(j) : ''}`), ok = d.match?.id === j.id;
  return {...d, ok, form: ok && (!autoJob || !proven || d.match.proof === 'id')};
}
// Before a run does anything on a page (and, with formUrl, before it fills that document). Stops with the server's own
// code and reason. Gives back the tab as it was checked.
async function provePage(j, tab, formUrl) {
  if (!autoJob || !proven) return tab;
  const now = await chrome.tabs.get(tab.id), m = await matched(j, now, formUrl || now.url);
  if (formUrl ? !m.form : !m.ok) throw stopped(m.code || 'identity_unknown', m.why || "Nothing proves this form is this job's own, so Studio stopped. Fill and submit it yourself.");
  return now;
}
// Load a run's page again after a press. Only a new document, finished loading, counts: no answer, or the same one, is no.
async function freshLoad(tab) {
  if (!autoJob || !proven) return;
  const doc = async () => (await chrome.scripting.executeScript({target: {tabId: tab.id}, func: () => document.readyState}).catch(() => []))[0];
  const was = (await doc())?.documentId;
  await chrome.tabs.reload(tab.id);
  for (let i = 0; was && i < 40; i++) {
    await new Promise(x => setTimeout(x, 500));
    const now = await doc();
    if (now?.documentId && now.documentId !== was && now.result === 'complete') { pressed = false; return; }
  }
  throw stopped('identity_unknown', "The page didn't load again after Studio's press, so nothing proves which job's form it shows. Fill and submit it yourself.");
}
// Addresses where a run already pressed to find the form. Loaded again, the form isn't there: it only opens in place.
const pressedAt = new Set();
function pressingOn(tab) {
  if (!autoJob || !proven) return;
  if (pressedAt.has(tab.url)) throw stopped('identity_unknown', "This page opens its form in place, so nothing proves which job it is for. Fill and submit it yourself.");
  pressedAt.add(tab.url); pressed = true;
}
// The one tab a press in this one opened, if it did. A run goes on there.
const openedBy = async id => (await chrome.tabs.query({}).catch(() => [])).filter(t => t.openerTabId === id);
// filler.js, and whether you pressed Fill (a run stops at any bot check it can see, filler.js).
async function inject(target) {
  await chrome.scripting.executeScript({target, world: 'MAIN', files: ['filler.js']});
  await chrome.scripting.executeScript({target, world: 'MAIN', func: pressed => { globalThis.__studioPressed = pressed; }, args: [!autoJob]});
}

// ---- The claim on a posting (contract C4): a Fill you press takes it before it does anything on the page, so it and a
// run (or a Fill in another tab) never work on one posting at once. It is renewed while any work here goes on and let go
// after, on every ending. A run already has its own. An older server has no claims (404): Fill goes on as before, since
// it never submits. No answer, or a no, means nothing is filled.
let claim = null, releasing = Promise.resolve();
async function askClaim(c, url) {
  let r;
  try { r = await api('/extension/claim', {jobId: c.jobId, url: url.length > 2000 ? url.split(/[?#]/)[0] : url, holder: c.holder}, 10000); }
  catch (e) { if (e.status === 404) return; throw e; }
  if (r.ok !== true) { c.lost = r.why || 'Another Fill has this posting.'; throw stopped('already_claimed', c.lost); }
  c.until = r.until; c.urls.add(url);
}
// Asked again at each step: refused, or not renewed in time, means someone else may have the posting now.
const claimHeld = (c = claim) => { if (c && (c.lost || c.until < Date.now())) throw stopped('already_claimed', c.lost || 'Studio lost touch with this posting while filling it. Press Fill again.'); };
// Takes it for this page, or adds this page to it. Gives back what lets it go: the last one to finish releases it. A
// release waits for what was already asked, and the next claim waits for that release, so neither undoes the other.
async function take(j, url) {
  if (autoJob) return () => {};
  if (!claim) await releasing;
  if (claim && claim.jobId !== j.id) throw stopped('already_claimed', 'Studio is still working on another job here. Try again when it finishes.');
  const c = claim ||= {jobId: j.id, holder: [...crypto.getRandomValues(new Uint8Array(16))].map(x => x.toString(16).padStart(2, '0')).join(''), users: 0, urls: new Set()};
  c.users++;
  const free = async () => {
    if (--c.users) return;
    clearInterval(c.timer); if (claim === c) claim = null;
    releasing = (async () => { await c.renewing; await api('/extension/claim/release', {holder: c.holder}, 10000).catch(() => {}); })();
    await releasing;
  };
  try { claimHeld(c); await askClaim(c, url); } catch (e) { await free(); throw e; }
  // Well within its 3 minutes, for every page it covers.
  c.timer ||= setInterval(() => { c.renewing = Promise.all([...c.urls].map(u => askClaim(c, u).catch(() => {}))); }, 60000);
  return free;
}
// Panel closed: let it go now rather than in 3 minutes. (A closing page can't wait for an answer.)
const lastWord = (to, body) => { fetch(API + to, {method: 'POST', keepalive: true, headers: {'x-studio-token': token, 'content-type': 'application/json'}, body: JSON.stringify(body)}).catch(() => {}); };
addEventListener('pagehide', () => { gone = true; if (claim) { lastWord('/extension/claim/release', {holder: claim.holder}); claim.lost = 'This panel closed.'; } });

// The account this Fill (or run) last asked a sign-in login for. A page can go blank and then show its sign-in again: the
// first looks like it worked, which also ends the server's own one-try limit, so it's kept here. Your next Fill clears it.
let signedInTo = '';
// emailGiven: the site this Fill gave your email to on an email-first page, once. signPending: a sign-in or sign-up that
// was pressed and shows no proof yet, recorded as signed in once the application form is found.
let emailGiven = '', signPending = null;

async function api(path, body, wait) {
  const headers = {'x-studio-token': token, ...(body === undefined ? {} : {'content-type': 'application/json'}), ...(path === '/imports' ? {'idempotency-key': `ext-${crypto.randomUUID()}`} : {})};
  const r = await fetch(API + path, {...(body === undefined ? {headers} : {method: 'POST', headers, body: JSON.stringify(body)}), ...(wait ? {signal: AbortSignal.timeout(wait)} : {})});
  if (path.endsWith('.pdf')) { if (!r.ok) throw new Error('Could not load the linked PDF.'); return r.arrayBuffer(); }
  // code: the server's name for why (account_unknown, intent refused …); the words stay the message.
  const d = await r.json().catch(() => ({})); if (!r.ok) throw Object.assign(new Error(d.error || d.message || `Dashboard error ${r.status}`), {code: d.code, status: r.status}); return d;
}
async function apiPut(path, body) {
  const r = await fetch(API + path, {method: 'PUT', headers: {'x-studio-token': token, 'content-type': 'application/json'}, body: JSON.stringify(body)});
  const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(d.error || d.message || `Dashboard error ${r.status}`); return d;
}
// Step 7e: after Fill, anything you changed by hand on the page can be remembered for next time.
async function rememberEdits() {
  const j = job(); if (!j || !rows.length || !fillTarget) return;
  try {
    const [{result}] = await chrome.scripting.executeScript({target: fillTarget, world: 'MAIN', func: () => globalThis.studioScan()});
    const known = new Map(rows.map(r => [r.id, r]));
    const changed = (result?.fields || []).filter(f => f.value && known.has(f.id) && f.value !== (known.get(f.id).value || '') && f.type !== 'file');
    if (!changed.length) { say('No hand edits to remember: the page matches your answers.'); return; }
    if (!confirm(`Remember ${changed.length} answer(s) you changed on the page?\n\n${changed.map(f => `• ${f.label.slice(0, 60)}: ${f.value}`).join('\n')}`)) return;
    if (sheetMode) await apiPut(`/jobs/${j.id}/answers`, {answers: changed.map(f => ({id: f.id, label: f.label, value: f.value}))});
    else for (const f of changed) await api('/extension/answers', {label: f.label, value: f.value});
    for (const f of changed) Object.assign(known.get(f.id), {value: f.value, source: 'answer', status: 'fill'});
    say(`Remembered ${changed.length} answer(s).`);
  } catch (e) { say(e.message); }
}
// Learn from your edits: after Fill, pressing the page's own Save and Continue / Next / Review / Submit hands the form
// as you left it to the panel (filler.js studioWatchEdits; a relay in the extension's own world passes it on). Fields
// you changed are sent to the dashboard, which refuses sensitive, demographic, per-job and written answers itself.
// Never files, never fields a recipe filled (your job entries). Undo is in the dashboard's Answers.
async function watchEdits() {
  if (!learnUntil || learnUntil < Date.now() || !fillTarget) return;
  await chrome.scripting.executeScript({target: fillTarget, world: 'ISOLATED', func: () => {
    if (globalThis.__studioRelay) return; globalThis.__studioRelay = true;
    document.addEventListener('studio-edits', e => { try { chrome.runtime.sendMessage({type: 'studio-edits', snap: JSON.parse(e.detail)}); } catch {} });
  }});
  await chrome.scripting.executeScript({target: fillTarget, world: 'MAIN', func: () => globalThis.studioWatchEdits?.()});
}
const bare = v => String(v).replace(/[\s()\-.+]/g, '');
// A dropdown's placeholder is not a question ("Select One Required"): never learned.
const PLACEHOLDER = /^\s*(select one|select|choose one|please select|search)( required)?\s*\*?\s*$/i;
async function learnEdits(snap) {
  const j = job(); if (!j || !learnUntil || learnUntil < Date.now() || !rows.length) return;
  const known = new Map(rows.map(r => [r.id, r])), edits = [];
  for (const f of snap?.fields || []) {
    if (!f.value) continue;
    const ask = recipeAsks.get(f.elId);
    // Your pick in the site's own list (long lists show only some options to the recipe, so any pick other than the asked value counts).
    if (ask) { if (bare(f.value) !== bare(ask.value)) edits.push({kind: 'list_choice', label: ask.value, value: f.value, elId: f.elId}); continue; }
    const r = known.get(f.id);
    // Only real changes: the site reformatting your value ((555) 010-0100 for 5550100100) is not an edit of yours.
    if (!r || PLACEHOLDER.test(r.label) || r.type === 'file' || f.type === 'file' || r.sensitive || r.eeo || recipeCovers.some(re => re.test(f.id)) || bare(f.value) === bare(r.value || '')) continue;
    edits.push({kind: 'answer', label: r.label, value: f.value, id: r.id, type: r.type || f.type});
  }
  if (!edits.length) return;
  try {
    const d = await api('/learn-edits', {jobId: j.id, url: snap.url, edits: edits.slice(0, 60).map(({elId, ...e}) => e)});
    for (const e of edits) {
      const label = e.kind === 'list_choice' ? `Site list choice for ${e.label}` : e.label; if (!d.saved.includes(label)) continue;
      if (e.kind === 'answer') Object.assign(known.get(e.id), {value: e.value, source: 'answer', status: 'fill'}); else recipeAsks.delete(e.elId);
    }
    if (d.saved.length) say(`Learned ${d.saved.length} edit(s) from this page: ${d.saved.join('; ').slice(0, 240)}. Undo any in the dashboard's Answers.`);
  } catch (e) { say(`Learn from edits: ${e.message}`); }
}
// Only from the page Fill ran on: same tab and same document (a page that navigated since is a new document, so a
// relay left on the old one, or another frame, is ignored). Page data is untrusted: learnEdits only compares it.
const fromFilledPage = sender => !!fillTarget && sender.tab?.id === fillTarget.tabId && (!sender.documentId || fillTarget.documentIds?.includes(sender.documentId));
chrome.runtime?.onMessage?.addListener((m, sender) => { if (m?.type === 'studio-edits' && fromFilledPage(sender)) void learnEdits(m.snap); });
function supportLine(url) {
  let host = ''; try { host = new URL(url).hostname; } catch {} if (!support || !/^https?:/.test(url)) return '';
  const p = support.platforms.find(x => new RegExp(x.host).test(host)), level = l => `<span class="${l === 'tested' ? 'filled' : l === 'partial' ? 'needs_you' : 'skipped'}">${esc(l)}</span>`;
  if (!p) return `<p class="muted">Support here: ${level('unsupported')}. ${esc(support.levels.unsupported)}</p>`;
  return `<details class="muted"><summary>Support on ${esc(p.platform)}: ${[...new Set(p.steps.map(s => s.level))].map(level).join(' / ')}</summary><ul>${p.steps.map(s => `<li>${level(s.level)} ${esc(s.step)}<small>${esc(s.evidence)}</small></li>`).join('')}</ul><small>${esc(support.levels.partial)}</small></details>`;
}
const selectedTab = async () => (await chrome.tabs.query({active: true, currentWindow: true}))[0];
const activeTab = async () => autoJob ? chrome.tabs.get(runTab) : manualFill?.tabId ? chrome.tabs.get(manualFill.tabId) : selectedTab();
const job = () => [state.match, ...state.ready, ...found].find(x => x?.id === jobId);
// A job found by searching (any of yours) but not ready to fill: no approved resume yet.
const notReady = j => !!j && !j.artifactSha && !state.ready.some(r => r.id === j.id) && state.match?.id !== j.id;
let cardStale = false, cardRequest = 0;
async function refreshJobCard() {
  if (manualFill || fillProgress?.active || !state.match?.id || !pageUrl) return;
  const id=state.match.id, url=pageUrl, revision=pageRefresh, request=++cardRequest;
  try {
    const tab=await activeTab(), next=await api(`/extension/match?url=${encodeURIComponent(url)}&title=${encodeURIComponent(tab?.title||'')}`);
    if(request!==cardRequest||revision!==pageRefresh||manualFill||fillProgress?.active||state.match?.id!==id||pageUrl!==url)return;
    state=next;if(jobId===id)jobId=next.match?.id||'';cardStale=false;render();
    if(next.match?.id!==id)void showTemplates(tab,next.match?.id).catch(()=>{});
  } catch {
    if(request===cardRequest&&revision===pageRefresh){cardStale=true;render();}
  }
}

// Studio's event stream: when this page's job gets its resume drafted, rebuilt or approved, the job card updates by
// itself. Only the card is redrawn (not the questions or the report below it).
async function listen() {
  for (;;) {
    try {
      const r = await fetch(API + '/events', {headers: {'x-studio-token': token}});
      if(!r.ok||!r.body)throw new Error('Event stream unavailable');
      const reader = r.body.getReader(), text = new TextDecoder();
      await refreshJobCard();
      let timer;
      const receive=studioEventFrames(c=>{
        if(!/^(resume_(drafted|edited|linked|unlinked|approved)|duplicates|merged)$/.test(c.kind))return;
        clearTimeout(timer);timer=setTimeout(()=>void refreshJobCard(),200);
      });
      for (;;) {
        const {done, value} = await reader.read(); if (done) break;
        receive(text.decode(value,{stream:true}));
      }
    } catch { /* Studio is restarting: try again below */ }
    if(state.match&&!manualFill&&!fillProgress?.active){cardStale=true;render();}
    await new Promise(r => setTimeout(r, 5000));
  }
}

// ---- Which job is this page? (step 6d: no picker when the page says it) ----
// Startups where you already are (docs/STARTUP-FLOW.md phase 4). On a startup's page (its site, job board, a
// person's profile, its LinkedIn company page), its next step; right after you apply to one of its jobs, who to tell.
// From the page's address only; Studio never presses Send.
async function startupCard(tab) {
  const box = $('startup'); box.hidden = true; box.innerHTML = '';
  if (!/^https:/.test(tab?.url || '')) return;
  const {startup: s} = await api(`/startups/for-page?url=${encodeURIComponent(tab.url)}`).catch(() => ({}));
  if (tab.id !== tabId) return;
  if (!s) return addStartupOffer(tab);
  const p = s.person, d = p?.draft;
  box.innerHTML = `<h3>${esc(s.company)} ${s.onToday ? '· on today\'s list' : '· a startup you\'re working'}</h3>
    <p><b>Next:</b> ${esc(s.next)}</p>${s.reasons?.length ? `<p class="muted">${esc(s.reasons.join(' · '))}</p>` : ''}
    <div class="row">${d && d.channel === 'linkedin' ? `<button class="primary" id="su-copy">Copy the note to ${esc(p.name)}</button>` : ''}
      ${d && d.channel === 'email' ? `<a class="primary" href="${DASH}/#startups/approve" target="_blank">Approve the email to ${esc(p.name)}</a>` : ''}
      <a href="${DASH}/#startups/${encodeURIComponent(s.key)}" target="_blank">Open in Studio</a></div>
    ${p && !d && p.profileUrl && bareLink(p.profileUrl) === bareLink(tab.url) ? '<p class="muted">Press ✦ Studio draft on this profile: the note is written for this person.</p>' : ''}`;
  box.hidden = false;
  $('su-copy')?.addEventListener('click', async () => { await navigator.clipboard.writeText(d.body); await api(`/messages/${encodeURIComponent(d.id)}/state`, {state: 'copied'}).catch(() => {});
    say(`Copied. Paste it in ${p.name}'s message box and send it; Studio asks when you're back.`); });
}
// Capture from anywhere (STARTUP-FLOW phase 10): any page can become a startup you're watching; Studio researches it
// overnight. The name is a guess from the page title (or its site) for you to correct; nothing else is read.
function addStartupOffer(tab) {
  const box = $('startup'), host = (() => { try { return new URL(tab.url).hostname.replace(/^www\./, ''); } catch { return ''; } })();
  if (!host || /^(127\.0\.0\.1|localhost)$/.test(host)) return;
  const parts = String(tab.title || '').split(/\s+[|–—-]\s+/).map(x => x.trim()).filter(Boolean);
  const guess = /linkedin|ycombinator|twitter|x\.com|bsky|wellfound|greenhouse|ashby|lever/.test(host) ? '' : (parts.length > 1 ? parts.at(-1) : host.split('.').slice(-2, -1)[0].replace(/^./, c => c.toUpperCase()));
  box.innerHTML = `<details><summary class="muted">＋ Add this company to my startups</summary>
    <div class="row"><input id="su-name" aria-label="Company name" placeholder="Company name" value="${esc(guess)}"><button class="primary" id="su-add">Add</button></div>
    <p class="muted">Studio keeps this page as where you found it and researches the company tonight.</p></details>`;
  box.hidden = false;
  $('su-add').addEventListener('click', async () => {
    const company = $('su-name').value.trim(); if (!company) return say('Type the company name first.');
    try { const r = await api('/startups/capture', {company, url: tab.url, title: tab.title || ''}); say(r.added ? `${company} added to your startups.` : `${company} is already one of your startups.`); void startupCard(tab); }
    catch (e) { say(e.message); } });
}
const bareLink = u => String(u || '').toLowerCase().replace(/^https?:\/\/(www\.)?/, '').replace(/[?#].*$/, '').replace(/\/+$/, '');
async function tellCard() {
  const box = $('tell'), {tell} = await chrome.storage.local.get('tell'); box.hidden = true;
  if (!tell || Date.now() - tell.at > 86400000) { if (tell) await chrome.storage.local.remove('tell'); chrome.action.setBadgeText({text: ''}).catch(() => {}); return; }
  const p = tell.person, d = tell.draft;
  box.innerHTML = `<h3>Applied ✓ · ${esc(tell.title)} at ${esc(tell.company)}</h3>
    <p>${p ? `Tell <b>${esc(p.name)}</b>${p.role ? ` (${esc(p.role)})` : ''} now, while it's fresh.` : `Find one person at ${esc(tell.company)} to tell: alumni first.`}</p>
    <div class="row">${d?.channel === 'email' ? `<a class="primary" href="${DASH}/#startups/approve" target="_blank">Read and approve the email</a>`
      : p?.profileUrl ? `<button class="primary" id="tell-open">Open ${esc(p.name)}'s LinkedIn</button>` : `<a class="primary" href="${DASH}/#startups/${encodeURIComponent(tell.key)}" target="_blank">Find someone in Studio</a>`}
      <button id="tell-later">Later</button></div>
    ${p?.profileUrl && d?.channel !== 'email' ? '<p class="muted">On their profile, press ✦ Studio draft: the note says you just applied.</p>' : ''}`;
  box.hidden = false;
  const done = async () => { await chrome.storage.local.remove('tell'); chrome.action.setBadgeText({text: ''}).catch(() => {}); box.hidden = true; };
  $('tell-open')?.addEventListener('click', async () => { await chrome.tabs.create({url: p.profileUrl}); await done(); });
  $('tell-later')?.addEventListener('click', done);
  box.querySelectorAll('a').forEach(a => a.addEventListener('click', () => void done()));
}
async function refresh() {
  if (manualFill || fillProgress?.active) return;
  clearFillProgress();
  const revision = ++pageRefresh;
  fillTarget = null; say(''); rows = []; $('review').innerHTML = ''; $('report').innerHTML = '';
  try {
    const tab = await activeTab(); tabId = tab?.id; pageUrl = tab?.url || '';
    $('libtn').hidden = true;
    if (isLinkedIn(pageUrl)) void linkedInCheck(tab);
    if (!BETA) { void startupCard(tab).catch(() => {}); void tellCard().catch(() => {}); }
    // Auto-apply runs unattended, so Chrome needs your OK once for job sites (a click here; it can't ask while you're away).
    if (!autoJob) chrome.permissions.contains({origins: ['https://*/*']}).then(ok => { $('allowall').hidden = ok; }).catch(() => {});
    support ||= await fetch('support.json').then(r => r.json()).catch(() => null);
    const next = autoJob ? await matched({id: autoJob}, tab) : await api(`/extension/match?url=${encodeURIComponent(tab?.url || '')}&title=${encodeURIComponent(tab?.title || '')}`);
    if (revision !== pageRefresh) return;
    state = next;
    cardStale = false;
    jobId = state.match?.id || (state.ready.some(r => r.id === jobId) ? jobId : '');
    render();
    if (!BETA) void showTemplates(tab, state.match?.id).catch(() => {});
    learnUntil = state.learnUntil || null; // sent with the match
    await autoReceipt(tab).catch(() => {});
  } catch (e) { say(e.message.includes('Failed to fetch') ? 'Studio is not running. Double-click Open Studio in the JobSearchStudio folder (or: npm run up).' : e.message); if (/not paired/i.test(e.message)) showPair(); }
}

// What kind of page the panel is beside: a job page (any site but LinkedIn and X), a LinkedIn profile, another LinkedIn
// page (messages), or a post search on LinkedIn or X.
function pageKind(url) {
  let u; try { u = new URL(url); } catch { return 'job'; }
  if (/(^|\.)linkedin\.com$/.test(u.hostname)) return /^\/in\//.test(u.pathname) ? 'profile' : /\/search\/results\/content|\/feed\/hashtag/.test(u.pathname) ? 'posts' : 'linkedin';
  if (/(^|\.)(x|twitter)\.com$/.test(u.hostname)) return 'posts';
  return 'job';
}
// One wording for "already applied", from the server's alreadyApplied (stage.ts).
function appliedText(a) {
  const when = a.since ? ` on ${new Date(a.since).toLocaleDateString()}` : '';
  return a.how === 'this job' ? `You already applied to this job${when} (${a.label})`
    : `You already applied to ${a.how === 'same posting' ? 'this same posting' : 'the same role'} as "${a.title}"${a.location ? ` (${a.location})` : ''}${when}`;
}
function render() {
  cancelManualConfirm?.();
  if (fillProgress && !fillProgress.active && fillProgress.jobId !== jobId) clearFillProgress();
  $('posting-recovery').hidden = true;
  const m = state.match, j = job();
  let html;
  if (m && m.id === jobId) {
    html = `<span class="muted">This is</span><b>${esc(m.company)} — ${esc(m.title)}</b><span class="muted">matched by ${esc(m.matchedBy)}</span> <a href="${DASH}/#application/${esc(m.id)}" target="_blank">Open this job in Studio ↗</a><br>` +
      (m.artifactSha ? `<span class="ok">Approved resume ✓</span> will be attached`
        : m.draftReady ? `<span class="warn">Resume not linked yet.</span> <a href="${DASH}/#review/${esc(m.id)}" target="_blank">Review &amp; use ↗</a>`
        : m.duplicates?.some(d=>d.approvedResumes) ? `<span class="warn">An approved resume is saved on a possible duplicate of this job.</span> <a href="${DASH}/#application/${esc(m.id)}/duplicates" target="_blank">Compare the records ↗</a>`
        : `<span class="warn">No resume for this job yet.</span> <a href="${DASH}/#application/${esc(m.id)}" target="_blank">Open this job ↗</a>`) +
      (cardStale ? '<p class="warn">Approval status may be out of date. Reconnecting to Studio; your last known status is shown.</p>' : '') +
      (m.applied ? `<p class="warn"><strong>${esc(appliedText(m.applied))}.</strong> ${m.applied.how === 'same role' ? 'It may be a different opening: Fill asks you first.' : "Don't submit again: Fill is off for this page."} <a href="${DASH}/#application/${esc(m.applied.id)}" target="_blank">Open that application ↗</a></p>` : '') +
      (m.dispatch ? `<p class="warn"><strong>${m.dispatch.state === 'confirmation_pending' ? 'Confirmation pending' : 'Submission outcome unknown'}</strong> · ${esc(m.dispatch.reason)}</p>` : '');
  } else {
    html = `<span class="muted">This page isn't one of your jobs.</span>
      <div class="row"><button id="import">Import this job</button></div>` +
      '<span class="muted">Or fill it for one of your jobs (search any of them):</span><div id="pick"></div>' +
      (notReady(job()) ? `<p class="warn">${esc(job().company)} — ${esc(job().title)} has no approved resume yet, so Fill can't attach one. <a href="${DASH}/#application/${esc(job().id)}/resume" target="_blank">Write and approve it in Studio ↗</a></p>` : '');
  }
  // An update on disk that Chrome hasn't loaded yet: the panel would run old code against the new dashboard.
  const loaded = chrome.runtime?.getManifest?.().version;
  // Reload now (not during an auto-apply run): the panel closes; reopen it and it runs the new version.
  if (state.extensionVersion && loaded && loaded !== state.extensionVersion && !autoJob) { $('job').innerHTML = `<p class="warn">Updating the extension from ${esc(loaded)} to ${esc(state.extensionVersion)}… reopen this panel in a moment.</p>`; setTimeout(() => chrome.runtime.reload(), 1500); return; }
  html += supportLine(pageUrl);
  $('job').innerHTML = html;
  // Only what fits this page (Calm Studio phase 8): Fill and its helpers on a job page, outreach on LinkedIn, Capture
  // hiring posts on a LinkedIn or X post search. The testing tools stay folded under "For testing".
  const page = pageKind(pageUrl), kind = BETA && page !== 'job' ? 'none' : page;
  $('job').hidden = kind !== 'job' && !(isLinkedIn(pageUrl) && /\/jobs\//.test(new URL(pageUrl).pathname));
  document.querySelectorAll('[data-for]').forEach(el => { el.hidden = !el.dataset.for.split(' ').includes(kind); });
  if (BETA) $('emailcode').hidden = true;
  if ($('pick')) {
    const picker = studioJobPicker({
      jobs: state.ready.map(x => ({...x, jobId: x.id, active: true,
        status: x.dispatch ? 'Submission needs verification' : x.artifactSha ? 'Approved resume' : 'Resume not linked'})),
      value: jobId,
      find: async q => { const d = await api(`/extension/jobs?q=${encodeURIComponent(q)}`); found = [...found.filter(f => !d.jobs.some(x => x.id === f.id)), ...d.jobs]; return d.jobs; },
    });
    picker.id = 'pick'; $('pick').replaceWith(picker);
    picker.onchange = () => { jobId = picker.value; render(); };
  }
  $('import')?.addEventListener('click', importJob);
  $('fill').disabled = !j || notReady(j) || !!j.dispatch || !!(m && m.id === jobId && m.applied && m.applied.how !== 'same role'); $('receipt').disabled = !j || j.submitted;
}

// "Save this form for testing": the frame with the most form fields (an embedded application is often an iframe),
// as Chrome shows it now. The server removes everything personal before it keeps it (form-samples.ts).
// The page with the most form fields in a tab, and its layout (every field's name or id, sorted).
async function captureForm(tabId) {
    const frames = await chrome.scripting.executeScript({target: {tabId, allFrames: true}, world: 'MAIN',
      func: () => {
        // Fields inside web components (SmartRecruiters, careers-page.com) live in shadow roots, which outerHTML drops;
        // getHTML writes them as <template shadowrootmode>, which the saved page rebuilds when opened.
        const roots = [], walk = r => { for (const el of r.querySelectorAll('*')) if (el.shadowRoot) { roots.push(el.shadowRoot); walk(el.shadowRoot); } };
        walk(document);
        const els = [document, ...roots].flatMap(r => [...r.querySelectorAll('input:not([type=hidden]), select, textarea')]);
        return {url: location.href, html: '<!doctype html>' + document.documentElement.getHTML({shadowRoots: roots}), fields: els.length,
          layout: els.map(e => `${e.tagName}:${e.type || ''}:${e.name || e.id || ''}`).sort().join('|').slice(0, 20000)};
      }});
    return frames.map(f => f.result).filter(r => r && /^https:/.test(r.url)).sort((a, b) => b.fields - a.fields)[0];
}
// Fill keeps a copy of each new form layout before filling it (reliability plan step 2), so a filler change is
// tested on real pages: the server removes your details, keeps one per layout and at most 10 per site.
async function autoSample(tabId) {
  const best = await captureForm(tabId).catch(() => null);
  if (best?.fields) api('/extension/form-sample', {url: best.url, html: best.html.slice(0, 6_000_000), layout: best.layout}).catch(() => {});
}
async function saveSample() {
  $('sample').disabled = true;
  try {
    const tab = await activeTab(); if (!(await sitePermission(tab.url))) return;
    const best = await captureForm(tab.id);
    if (!best?.fields) { say('No form fields on this page. Open the application form (its Apply or Application tab) and try again.'); return; }
    const r = await api('/extension/form-sample', {url: best.url, html: best.html.slice(0, 6_000_000)});
    say(`Saved ${r.platform} form as data/form-samples/${r.file}, with your details removed. Score saved forms: npm run form-samples`);
  } catch (e) { say(e.message); } finally { $('sample').disabled = false; }
}

// A posting that isn't in the dashboard yet: always send the page as you see it with its link. The server still takes a
// Greenhouse, Ashby or Lever job from its API (Fill needs it) and uses this text only when that fails.
async function importJob() {
  try {
    const tab = await activeTab(), host = new URL(tab.url).hostname;
    let body = {url: tab.url};
    // The posting is a job site's form embedded in the company page (Superhuman's Ashby iframe): import that posting,
    // which the server reads from the job site's API, not the careers page around it.
    const embedded = await embeddedPosting(tab);
    if (embedded) { void followImport(await api('/imports', {url: embedded})); return; }
    // Without the site's permission a Greenhouse link (or ?gh_jid=) still imports from its link alone; others need the text.
    const allowed = await sitePermission(tab.url);
    if (!allowed && !GREENHOUSE.test(host) && !/gh_jid=/.test(tab.url)) return;
    if (allowed) {
      // The page as you see it (signed in, JavaScript run): its JobPosting data first, else heading, site name and text.
      const [{result}] = await chrome.scripting.executeScript({target: {tabId: tab.id}, func: () => {
        for (const s of document.querySelectorAll('script[type="application/ld+json"]')) {
          try {
            const d = JSON.parse(s.textContent), all = (Array.isArray(d) ? d : d['@graph'] || [d]).flat();
            const p = all.find(x => x && [].concat(x['@type']).includes('JobPosting'));
            if (p?.title && p.description) {
              const loc = [].concat(p.jobLocation || []).map(l => [l?.address?.addressLocality, l?.address?.addressRegion].filter(Boolean).join(', ')).filter(Boolean).join(' / ');
              const tmp = document.createElement('div'); tmp.innerHTML = p.description;
              return {title: p.title, company: typeof p.hiringOrganization === 'string' ? p.hiringOrganization : p.hiringOrganization?.name || '', location: loc, text: tmp.innerText};
            }
          } catch {}
        }
        return {title: document.querySelector('h1')?.innerText || document.title, company: document.querySelector('meta[property="og:site_name"]')?.content || '', location: '', text: (document.querySelector('main, article') || document.body).innerText};
      }});
      body = {url: tab.url, title: result.title.split(/\s+[|–—-]\s+/)[0].slice(0, 300), company: (result.company || host.replace(/^www\.|^jobs\.|^careers\./, '').split('.')[0]).slice(0, 300), ...(result.location ? {location: result.location.slice(0, 500)} : {}), text: result.text.slice(0, 200000)};
    }
    void followImport(await api('/imports', body));
  } catch (e) { say(e.message); }
}
// Where the import went, with a link to it (the panel only said "review it in the dashboard"). Read for up to
// 30 seconds; Today → Your imports keeps showing it after that. textContent and a fixed host: the title is the page's.
async function followImport({taskId}) {
  let mine = null; // stops once the panel says something newer (a Fill you started meanwhile)
  const show = (text, href, link) => { if (mine !== null && $('msg').textContent !== mine) return; say(text + ' '); const a = document.createElement('a'); a.href = `${DASH}/${href}`; a.target = '_blank'; a.textContent = link; $('msg').append(a); mine = $('msg').textContent; };
  const list = () => show('Importing. Studio is still reading this job.', '#today', 'Your imports ↗');
  list();
  for (let i = 0; i < 15; i++) {
    await new Promise(r => setTimeout(r, 2000));
    if (!taskId || $('msg').textContent !== mine) return;
    const one = await api(`/imports/yours/${encodeURIComponent(taskId)}`).catch(() => null);
    if (!one || one.state === 'waiting') continue;
    if (one.state === 'failed') return show(`Import failed: ${one.note || 'Studio could not read this page'}.`, one.href, 'Open it in Studio ↗');
    return show(`Imported: ${one.company ? `${one.company}, ` : ''}${one.title}. Now: ${one.stage}. The fit check and a resume draft take about a minute more.`, one.href, 'Open this job ↗');
  }
  list();
}

// A job site's posting embedded in this page, as its own link (application page and embed flags dropped).
async function embeddedPosting(tab) {
  const [{result: srcs}] = await chrome.scripting.executeScript({target: {tabId: tab.id}, func: () => [...document.querySelectorAll('iframe')]
    .filter(f => f.offsetWidth >= 300 && f.offsetHeight >= 200).map(f => f.src)}).catch(() => [{result: []}]);
  for (const src of srcs || []) {
    try { const u = new URL(src);
      if (u.hostname === 'jobs.ashbyhq.com' && u.pathname.split('/').length >= 3) return `${u.origin}${u.pathname.replace(/\/application\/?$/, '')}`;
      if (u.hostname === 'jobs.lever.co') return `${u.origin}${u.pathname.replace(/\/apply\/?$/, '')}`;
    } catch {}
  }
  return null;
}

// Form-sized frames from sites the extension may not read (ads and trackers are small or hidden).
let frameNeed = [];
async function frameSites(tab) {
  const [{result: srcs}] = await chrome.scripting.executeScript({target: {tabId: tab.id}, func: () => [...document.querySelectorAll('iframe')]
    .filter(f => /^https:/.test(f.src) && f.offsetWidth >= 300 && f.offsetHeight >= 200).map(f => f.src)}).catch(() => [{result: []}]);
  const out = [];
  for (const o of new Set((srcs || []).map(u => `${new URL(u).origin}/*`))) if (!(await chrome.permissions.contains({origins: [o]}))) out.push(o);
  return out;
}

// Company career sites need a one-time permission per site. Greenhouse, Ashby, Lever and the other job sites in the
// manifest are always allowed, so their forms embedded in a company page (Superhuman's Ashby iframe) can be read too.
async function sitePermission(url) {
  const u = new URL(url); if (GREENHOUSE.test(u.hostname)) return true;
  const origins = [`${u.protocol}//${u.hostname}/*`];
  if (await chrome.permissions.contains({origins})) return true;
  if (autoJob) { say(`Allow the extension on ${u.hostname} once (press Fill there yourself), then retry auto-apply.`); return false; }
  // Chrome shows its own question only right after a press; by now the press can be too old, and it refuses to ask.
  const ok = await chrome.permissions.request({origins}).catch(e => { throw /user gesture/i.test(e.message) ? new Error(`Chrome needs a fresh press to allow ${u.hostname}: press Fill again.`) : e; });
  if (!ok) say(`Allow this site so the extension can read its application form (${u.hostname}).`);
  return ok;
}

function b64(buf) { let s = ''; const u = new Uint8Array(buf); for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000)); return btoa(s); }

// Greenhouse answers a posting it no longer shows with its board and ?error=true (Cohere Health).
const goneFrom = url => { try { const u = new URL(url); return /^(boards|job-boards)(\.eu)?\.greenhouse\.io$/.test(u.hostname) && u.searchParams.get('error') === 'true' && !/\/jobs\/\d/.test(u.pathname); } catch { return false; } };
// What the navigator was asked in this Fill: 3 times at most, and never the same press on the same page twice.
let navigated = {count: 0, seen: new Set()};
// ---- Fill: scan the form, answer it from the KB, fill what's known, ask the rest here (step 6b/6c) ----
async function fill(step = 0) { // step: automatic follow-ups so far (Apply Manually, then sign-in), at most 3
  let j = manualFill?.job || job(); if (!j) return;
  if (j.dispatch) { runCode = 'already_applied'; say('Check the employer page or confirmation email for this attempt before filling it again.'); return; }
  // Already applied (one posting was applied to 3 times from old filled tabs): the same application is never filled again.
  const done = state.match?.id === j.id ? state.match.applied : null;
  if (done && done.how !== 'same role') { runCode = 'already_applied'; say(`Not filled: ${appliedText(done)}. Submitting again would send a second application.`); return; }
  if (done && !step && !autoJob && !confirm(`${appliedText(done)}.\n\nFill this one anyway? Only if it's a different opening.`)) return;
  $('fill').disabled = true; runCode = runDetail = ''; say('Reading the form…'); atStage('opened'); $('review').innerHTML = ''; $('report').innerHTML = '';
  fillStage('Reading the form', 'working', 'Looking for application fields on this page and its embedded forms.');
  if (!step) { navigated = {count: 0, seen: new Set()}; }
  let free = null, found = false;
  try {
    let tab = await activeTab();
    if (!(await sitePermission(tab.url))) { runCode = 'other'; runDetail = 'frame_permission'; return; }
    free = await take(j, tab.url);
    if (goneFrom(tab.url)) throw stopped('other', 'Greenhouse sent this posting back to the company’s job list: it was taken down.', 'posting_closed');
    tab = await provePage(j, tab);
    const children = new Set((await openedBy(tab.id)).map(t => t.id));
    await inject({tabId: tab.id, allFrames: true});
    // A page with a recipe (Workday's My Experience …): add your entries first, so the fill below sees them as filled.
    const covered = await recipeOffer(tab, j).catch(e => { $('recipe').innerHTML = `<p class="muted">Recipe: ${esc(e.message)}</p>`; return false; });
    recipeCovers = covered?.covers?.map(c => new RegExp(c)) || [];
    const scanAll = () => chrome.scripting.executeScript({target: {tabId: tab.id, allFrames: true}, world: 'MAIN', func: () => globalThis.studioScan ? globalThis.studioScan() : null});
    const stateAll = async () => (await chrome.scripting.executeScript({target: {tabId: tab.id, allFrames: true}, world: 'MAIN', func: () => globalThis.studioState?.()})).map(x => x.result).filter(Boolean);
    let scans = await scanAll();
    // What the page is (filler.js studioState, every frame): a CAPTCHA is yours; a closed job has nothing to fill.
    let states = await stateAll();
    // A form the page draws after it loads (a run read Tenex's Ashby page 2 s after it opened, before the form
    // was drawn, and stopped on "no form"): when nothing on the page is known yet, look again for up to 8 seconds.
    const known = ['captcha', 'code_step', 'sign_in_wall', 'confirmation', 'closed', 'refused', 'error_page', 'job_page', 'application_form'];
    // A page still loading gets up to 20 seconds (Lilly's Workday). One with an Apply button gets 2 more: its own
    // form, or the frame holding it, can come after the button, and then Apply isn't pressed at all.
    for (let i = 0; i < 40 && !scans.some(x => x.result?.ok && x.result.fields.length); i++) {
      const sure = states.some(x => known.includes(x.state) && x.state !== 'job_page');
      if (sure || (states.some(x => x.state === 'job_page') ? i >= 4 : i >= 16 && !states.some(x => x.state === 'loading'))) break;
      if (i === 2) say('Waiting for the page to finish drawing its form…');
      await new Promise(x => setTimeout(x, 500));
      await inject({tabId: tab.id, allFrames: true}).catch(() => {});
      scans = await scanAll(); states = await stateAll();
    }
    // It may have moved by itself while it was read: that page is checked too, before anything is pressed or typed there.
    const seen = tab.url; tab = await provePage(j, tab);
    if (tab.url.split('#')[0] !== seen.split('#')[0]) { if (step < 4) return fill(step + 1); throw stopped('form_not_found', 'This page keeps moving. Press Fill when it stops.'); }
    if (states.some(x => x.state === 'captcha')) { say('Solve the CAPTCHA on the page, then press Fill again.'); void reportStop(j, 'a CAPTCHA is showing', 'wall', 'captcha'); return; }
    if (states.some(x => x.state === 'confirmation') && !states.some(x => x.state === 'application_form')) { say('This page is a confirmation: the application looks submitted. Nothing to fill.'); void reportStop(j, 'the page is a confirmation', 'already_applied'); return; }
    if (states[0]?.state === 'closed' && !states.some(x => x.state === 'application_form')) { say(`This job looks closed (${states[0].why}). Nothing to fill.`); void reportStop(j, `the job looks closed (${states[0].why})`, 'other', 'posting_closed'); return; }
    const top = states[0], formHere = states.some(x => x.state === 'application_form') || scans.some(x => x.result?.ok && x.result.fields.length);
    // Refused is refused: no reload, no other address, no other browser.
    if (!formHere && top?.state === 'refused') { const say1 = `This site refused the page (${top.why}). Studio leaves it alone.`; say(say1); void reportStop(j, say1, 'wall', 'site_refused'); return; }
    if (!formHere && top?.state === 'error_page') throw stopped('form_not_found', `Workday shows an error instead of the posting: ${top.why}.`, 'error_page');
    if (!formHere && top?.state === 'loading') throw stopped('form_not_found', `The page was still loading after 20 seconds (${top.why}).`, 'still_loading');
    if (!formHere && top?.state === 'apply_by_email') throw stopped('form_not_found', 'This job takes applications by email only. Studio doesn’t send them: write to the address on the page yourself.', 'apply_by_email');
    // A code box on the page (Greenhouse asks for an emailed security code after Submit): get the code, don't re-fill.
    // Workday's code step is part of its sign-up wall, handled by accountWall below.
    if (emailGiven === new URL(tab.url).hostname && !signedInTo && states.some(x => x.state === 'code_step')) {
      const only = `${emailGiven} signs you in with an emailed code instead of a password, which Studio doesn't do yet. Finish on the page, then press Fill.`;
      say(only); void reportStop(j, only, 'wall', 'email_only'); return; }
    const code = !/myworkday(jobs|site)?\.com$/.test(new URL(tab.url).hostname) && await emailCode(tab, {auto: true});
    if (code) { runCode = 'wall'; runDetail = code.notEmail ? 'sms_or_authenticator' : 'email_wait'; if (code.notEmail) void reportStop(j, code.notEmail, 'wall'); return; }
    // Every frame answers; the one with the strongest application form wins (Stripe: the Greenhouse iframe, not the page).
    // With two forms in two frames, the one proven to be this job's comes first.
    const hits = scans.filter(x => x.result?.ok && x.result.fields.length).sort((a, b) => b.result.score - a.result.score);
    let hit = hits[0];
    if (hits.length > 1) for (const h of hits) if ((await matched(j, tab, h.frameId ? h.result.url : tab.url)).ok) { hit = h; break; }
    // Step 10: no form yet because the site wants an account first (Workday): sign in or create it, then fill.
    const workday = /myworkday(jobs|site)?\.com$/.test(new URL(tab.url).hostname), next = async () => {
      await new Promise(r => setTimeout(r, 2500));
      const opened = (await openedBy(tab.id)).filter(t => !children.has(t.id)), to = opened.length === 1 ? opened[0] : tab;
      if (autoJob) { runTab = to.id; await freshLoad(to); }
      else if (manualFill) manualFill.tabId = to.id;
      return fill(step + 1);
    };
    // Pressing Apply only opens the next page. Your own Fill presses it on a page Studio can't tie to the job too (
    // CVS Health's Workday stopped on "no form" since its page wasn't verified); another job's page never, and a run
    // only on the verified job.
    const mayPress = m => m.ok || (!autoJob && m.code !== 'identity_conflict' && !m.match);
    // Workday's job page: choose Apply → Apply Manually for you (only opens the next page).
    if (!hit && workday && step < 3 && mayPress(await matched(j, tab)) && !states.some(x => x.state === 'sign_in_wall')) {
      pressingOn(tab);
      // Where Studio pressed Apply, so the sign-in page it leads to can be tied to this job on a Fill you pressed (`via`),
      // as the other Apply does (CHG and CRH: a LinkedIn ad's Workday sign-in "could not be verified"). A run never
      // uses it as proof.
      if (!autoJob) cameFrom = {jobId: j.id, url: tab.url, at: Date.now()};
      const [s] = await chrome.scripting.executeScript({target: {tabId: tab.id}, world: 'MAIN', func: () => globalThis.studioWorkdayStart?.()}).catch(() => [{result: {lost: true}}]); // a page load ends the script
      if (!s?.result || s.result.lost) { say('Opening the application…'); return next(); }
      if (s?.result?.refused) { say(s.result.note); void reportStop(j, s.result.note); return; }
      if (s?.result?.clicked) { say('Chose Apply Manually. Opening the application…'); return next(); }
    }
    // Any other posting page whose form is one Apply away (SmartRecruiters' "I'm interested", Eightfold, a company
    // page): open it for the verified job, then fill.
    if (!hit && !workday && step < 4 && states.some(x => x.state === 'job_page') && mayPress(await matched(j, tab))) {
      pressingOn(tab);
      const [s] = await chrome.scripting.executeScript({target: {tabId: tab.id}, world: 'MAIN', func: () => globalThis.studioOpenApplication?.(0)}).catch(() => []);
      if (s?.result?.refused) { say(s.result.note); void reportStop(j, s.result.note); return; }
      if (s?.result?.clicked) { cameFrom = {jobId: j.id, url: tab.url, at: Date.now()}; say('Opened the application. Reading the form…');
        // A form drawn on this same page can take a while: wait for it here, or Apply would be pressed again.
        // A small menu instead of a form: its "apply manually", once.
        for (let i = 0, menu = true; i < 16; i++) { await new Promise(x => setTimeout(x, 500));
          const [x] = await chrome.scripting.executeScript({target: {tabId: tab.id}, world: 'MAIN', func: menu => menu && globalThis.studioOpenByHand?.() ? 'menu' : globalThis.studioHasForm?.(), args: [menu]}).catch(() => []);
          if (x?.result === 'menu') { menu = false; continue; }
          if (x?.result !== false) break; }
        return next(); }
      if (!s?.result) { cameFrom = {jobId: j.id, url: tab.url, at: Date.now()}; say('Reading the page…'); return next(); }
    }
    // Any site's sign-in or sign-up page (a password box and no application form) comes first, even when its name and
    // email boxes look like a form to fill.
    const wall = !workday && states.some(x => x.state === 'sign_in_wall');
    if (!hit || wall) { const before = pressed; if (autoJob) pressed = true; const w = await accountWall(tab, j); if (w === false && autoJob) pressed = before; // no wall here: back to what it was, never cleared
       if (w === 'continue' && step < 4) return next(); if (w) { void reportStop(j, $('msg').textContent, 'wall'); return; } }
    if (!hit && workday) throw stopped('form_not_found', 'Workday: no form or sign-in on this page yet. If an Apply button is showing, click Apply, then Apply Manually, and press Fill again.');
    // A form embedded from another site (Superhuman's Ashby iframe) is invisible until Chrome lets the extension into
    // that site; when your site access is per site, Chrome holds back even the manifest's job sites. Ask with a button
    // (a fresh click, which Chrome requires), then Fill again.
    if (!hit) { const need = await frameSites(tab); if (need.length) { frameNeed = need; $('allowframe').textContent = `Allow ${need.map(o => new URL(o.slice(0, -2)).hostname).join(', ')}`; $('allowframe').hidden = false;
      throw stopped('other', 'The form is embedded from another site the extension may not read yet. Press the Allow button, then Fill runs again.', 'frame_permission'); } }
    // Phase 5: no form and no Apply button Studio knows: the navigator picks the way to this job's application (only on a
    // page verified as this job; the press is checked on the page). Then Fill reads the page it leads to.
    if (!hit && !workday && step < 4 && navigated.count < 3 && (await matched(j, tab, tab.url, true)).ok) {
      const from = tab.url; pressingOn(tab); if (await navigateTo(tab, j)) { if (!cameFrom || cameFrom.jobId !== j.id) cameFrom = {jobId: j.id, url: from, at: Date.now()}; return next(); } }
    if (!hit) throw stopped('form_not_found', 'No supported application form found on this page (Greenhouse forms, including ones embedded on company sites, and Ashby: open the Application tab first).');
    if (signPending) { void signPending(); signPending = null; }
    found = true; // from here a page that changes stops the Fill: what was checked or confirmed was the page before
    const destination = hit.frameId ? hit.result.url : tab.url;
    tab = await provePage(j, tab, hit.result.url);
    fillStage('Checking the job match', 'working', `Found ${hit.result.fields.length} form fields. Checking the selected job before filling.`);
    let match = await matched(j, tab, destination, true); // an ad's job meets its employer form; via: reached from its posting
    // The owner's choice: uncertainty can be confirmed for this manual Fill, never a known mismatch or a run.
    const candidate = d => !d.match && d.code === 'identity_unknown' && d.ready?.find(x => x.id === j.id && !x.dispatch);
    const chosen = candidate(match);
    if (!match.form && !autoJob && manualFill && chosen && hit.documentId && /^https:\/\//.test(destination)) {
      const parent = destination === tab.url ? match : await matched(j, tab, tab.url, true);
      if (parent.code === 'identity_conflict' || (parent.match && parent.match.id !== j.id)) {
        throw stopped('identity_conflict', parent.why || 'The page around this form is for another job.');
      }
      if (await confirmManualForm(chosen, tab, destination)) {
        const active = await selectedTab(), now = await chrome.tabs.get(tab.id);
        if (active?.id !== tab.id || now.url !== tab.url || jobId !== j.id) {
          throw stopped('identity_unknown', 'The page or selected job changed. Press Fill again to check it.');
        }
        const again = await matched(j, now, destination, true), current = candidate(again);
        const around = destination === now.url ? again : await matched(j, now, now.url, true);
        if (around.code === 'identity_conflict' || (around.match && around.match.id !== j.id)) {
          throw stopped('identity_conflict', around.why || 'The page around this form is for another job.');
        }
        if (!current || current.jobVersionId !== chosen.jobVersionId || current.artifactSha !== chosen.artifactSha) {
          throw stopped(again.code || 'identity_unknown', again.why || 'The job or its approved resume changed. Press Fill again.');
        }
        const checkedTab = await selectedTab();
        if (jobId !== j.id || checkedTab?.id !== tab.id || checkedTab.url !== tab.url) {
          throw stopped('identity_unknown', 'The page or selected job changed. Press Fill again to check it.');
        }
        const [{result: same} = {}] = await chrome.scripting.executeScript({
          target: {tabId: tab.id, documentIds: [hit.documentId]}, world: 'MAIN',
          func: url => location.href === url, args: [destination],
        });
        if (!same) throw stopped('identity_unknown', 'The form changed. Press Fill again to check it.');
        j = current;
        match = {...again, match: {...current, proof: null}, form: true};
        manualFill.confirmedDocument = hit.documentId;
      }
    }
    // Your own Fill: a page Studio can't verify fills for the job you chose, with a warning, since you read
    // the page before you press Submit. A known mismatch (another posting or job) still stops, and an Auto-apply run
    // still needs its proof. Nothing is saved as the job's link and no Auto-apply proof comes of it.
    let unverified = false;
    if (!autoJob && !chosen && !match.form && hit.documentId && match.code !== 'identity_conflict' && !match.match) { // never after you said No to the confirm
      match = {...match, match: {...(match.ready?.find(x => x.id === j.id) || j), proof: null}, form: true}; unverified = true;
    }
    if (!match.form || !hit.documentId) throw stopped(match.code || 'identity_unknown', match.why || 'This form could not be verified for the selected job.');
    (await take(j, destination))(); // the form's own posting too, when the page around it names another
    scannedUrl = hit.result.url; scannedJob = j.id;
    fillStage('Preparing the form', 'working', 'Checking the fields before loading your answers.');
    fillTarget = {tabId: tab.id, documentIds: [hit.documentId]};
    frameId = hit.frameId; atStage('form');
    const [{result: prepared}] = await chrome.scripting.executeScript({target:fillTarget, world:'MAIN',
      func: url => location.href === url ? globalThis.studioPrepareProfile() : null, args:[scannedUrl]});
    if (!prepared?.ok) throw new Error('The form changed. Refresh and try again.');
    scanned = prepared.fields.filter(f => !recipeCovers.some(re => re.test(f.id)));

    // Step 7: a Greenhouse job has an answer sheet you reviewed in the studio; apply it by field id. Otherwise
    // answer the fields the page shows (step 6).
    say('Loading your answers…');
    fillStage('Loading your answers', 'working', 'Reading saved answers and questions that need your OK.');
    // The live scan already has the fields; an unavailable remote form API must not hold up manual Fill.
    const sheet = await api(`/jobs/${j.id}/application${autoJob ? '' : '?cached=1'}`).catch(() => null);
    // Greenhouse's sheet is applied by field id; on Ashby the page is read as before (answers saved for the job still
    // come back from the server by id or wording).
    sheetMode = !!sheet?.rows && (sheet.source || 'greenhouse') === 'greenhouse';
    rows = sheetMode ? sheet.rows : (await api('/extension/resolve', {jobId: j.id, url: /^https:/.test(tab.url) ? tab.url : undefined, fields: scanned.filter(f => !f.pageOnly)})).fields;
    // The sheet comes from Greenhouse's question list, which leaves out some fields the page shows (the phone's Country,
    // education start/end month): answer those from the KB too.
    if (sheetMode) { const have = new Set(rows.map(r => r.id)), extra = scanned.filter(f => !f.pageOnly && f.type !== 'file' && !have.has(f.id));
      if (extra.length) rows = rows.concat((await api('/extension/resolve', {jobId: j.id, fields: extra})).fields); }
    // Auto-apply run: sensitive questions use the answers you pre-approved for auto-apply (exact wording only).
    const pending = autoJob ? rows.filter(r => r.status === 'confirm' && r.sensitive) : [];
    if (pending.length) for (const x of (await api('/extension/resolve', {jobId: j.id, auto: true, fields: pending.map(r => ({id: r.id, label: r.label, type: r.type || 'text', ...(r.options?.length ? {options: r.options} : {})}))})).fields)
      if (x.status === 'fill') Object.assign(rows.find(r => r.id === x.id), {value: x.value, status: 'fill', source: 'answer', approved: x.value});
    // Your Fill: written answers Studio drafted go on the page too, for you to read before you press
    // Submit. An Auto-apply run never places one you haven't OK'd, since nobody reads the page before it submits.
    if (!autoJob) for (const r of rows) if (r.source === 'model' && r.status === 'confirm' && r.value && written(r))
      Object.assign(r, {status: 'fill', note: MODEL_NOTE});
    const filling = rows.filter(r => r.status === 'fill' && r.type !== 'file' && r.value);
    const values = Object.fromEntries(filling.map(r => [r.id, r.value]));
    const answers = Object.fromEntries(filling.map(r => [norm(r.label), r.value])); // fallback when a page id differs
    await runFill({...j, jobVersionId: match.match.jobVersionId}, values, true, answers);
    await fillRevealed(j);
    await fillProfile(j);
    if (!autoJob) await fillWritten(j);
    await watchEdits().catch(() => {});
    if (unverified) say(`Filled for ${j.company} — ${j.title}, but Studio couldn't confirm this page is that job's form. Check the company and role on the page before you press Submit.`);
    else if (/myworkday(jobs|site)?\.com$/.test(new URL(tab.url).hostname)) say('Workday: this page is filled. Review it, press Save and Continue on the page, then Fill again for the next page. You submit on the Review page yourself.');
    renderReview();
  } catch (e) {
    // The page moved on while Studio looked for the form: read the new one. Every check starts over.
    if (!found && !e.runCode && step < 4 && /frame with id \d+ was removed|no frame with id|document was replaced/i.test(e.message)) { await new Promise(x => setTimeout(x, 1500)); return fill(step + 1); }
    // Chrome's own error page. Never reloaded: an empty 429 or 403 looks the same as a lost connection from here, and a
    // refusal is never tried again.
    if (!found && !e.runCode && /showing error page/i.test(e.message)) e = stopped('interrupted', 'The page did not load: the site did not answer, or your connection dropped.', 'network_error');
    const why = /timed out|timeout/i.test(e.message) ? `${fillProgress?.stage || 'Fill'} timed out. Check the page, then press Fill to try again.` : e.message;
    say(why);
    runCode = e.runCode || 'other';
    // Kept with the job so a Fill that stops shows up, not only the ones that filled (Superhuman stopped unseen).
    const t = await activeTab().catch(() => null);
    runDetail = e.runDetail || (e.runCode ? '' : t ? 'internal_error' : 'tab_lost');
    postingRecovery(j, t, runCode);
    if (j?.id) api('/extension/fill-stop', {jobId: j.id, url: /^https:/.test(t?.url || '') ? t.url : undefined, reason: noPrivate(why).slice(0, 500)}).catch(() => {});
  } finally { await free?.(); if (!manualFill) $('fill').disabled = false; }
}

// That emailed code was entered, or may have been (the page went before it answered), or its link was opened: the
// server never gives it out again. An older server counts it as used once given, and has no such route.
const codeUsed = mail => mail.id ? api('/extension/account/code/used', {id: mail.id}).catch(() => {}) : null;
// An emailed code: find the box (in any frame), wait up to 2 minutes for the site's email (only its own or its ATS's
// senders; mail from the last 10 minutes counts, since it may already have arrived), type it in, and stop: the
// button after it (Submit, Verify) is yours to press. Returns false when the page has no code box.
// form: after a run's Submit, the one document the code may go in ({target, frameId}), and `still`, which says whether
// everything is as it was. Asked again once the email is here, and the code goes to that document or nowhere.
async function emailCode(tab, {auto = false, form} = {}) {
  await inject({tabId: tab.id, allFrames: true});
  const looks = await chrome.scripting.executeScript({target: {tabId: tab.id, allFrames: true}, world: 'MAIN', func: () => globalThis.studioCode ? globalThis.studioCode().then(r => ({...r, url: location.href, form: globalThis.studioHasForm()})) : null});
  // A text message's or an authenticator app's code: stop before any email is read.
  const phone = looks.find(x => x.result?.notEmail)?.result.notEmail;
  if (phone) { say(phone); return {notEmail: phone}; }
  const box = looks.find(x => x.result?.found && (!form || x.frameId === form.frameId));
  if (!box) { if (!auto) say('No code box on this page. When the site shows one, press this again.'); return false; }
  const host = new URL(tab.url).hostname, frameHost = new URL(box.result.url).hostname;
  const info = await api(`/extension/account?host=${encodeURIComponent(host)}&url=${encodeURIComponent(tab.url)}`);
  if (info.off) { say('This page wants an emailed code. Copy it from your inbox, then go on.'); return true; }
  if (!info.gmail) { say('This page wants an emailed code. Connect Gmail once (npm run gmail:connect) and the code is typed for you; for now copy it from your inbox.'); return true; }
  // An account's code was sent after its create, whenever that was. An application's (Greenhouse's) has nothing to do
  // with the account, and neither has a code with no create saved.
  const since = !box.result.form && info.requestedAt || Date.now() - 10 * 60000;
  say(`Waiting for the code email (up to 2 minutes)${box.result.length ? `, ${box.result.length} characters` : ''}…`);
  let mail = null; startWait();
  try {
    for (let t = 0; t < 24 && !mail; t++) {
      const c = await api('/extension/account/code', {host, url: tab.url, frameHost, since, want: 'code', jobId: job()?.id, ...(box.result.length ? {length: box.result.length} : {})}).catch(e => ({error: e.message}));
      if (c.error) { say(`${c.error} Copy the code from your inbox for now.`); return true; }
      if (c.ambiguous) { say(AMBIG); return true; }
      if (!c.none) mail = c; else if (!(await waitStep())) { say('Stopped waiting. Type the code on the page, or press "Get code from email" again.'); return true; }
    }
  } finally { endWait(); }
  if (!mail) { say('No code email arrived in 2 minutes. Check your inbox (and spam), then press "Get code from email" again or type it on the page.'); return true; }
  if (!mail.code) { say(`The email from ${host} has a verification link, not a code. Open it from your inbox (it was checked to point at ${host}).`); return true; }
  if (form && !(await form.still())) { say('The page changed while its email was looked for, so the code was not typed.'); return true; }
  const [{result} = {}] = await chrome.scripting.executeScript({target: form?.target || {tabId: tab.id, frameIds: [box.frameId]}, world: 'MAIN',
    func: (c, h) => location.hostname === h ? globalThis.studioCode({code: c}) : {status: 'error', entered: false, note: 'the page moved to another site, so it was not typed.'},
    args: [mail.code, frameHost]}).catch(() => []);
  if (result?.entered !== false) await codeUsed(mail);
  const r = result || {status: 'error', note: 'the page changed while it was typed. Check the page.'};
  say(r.status === 'filled' ? `Typed the ${r.length}-character code${autoJob ? '' : ` from “${mail.subject}”`}. Check it, then press Submit on the page yourself.` : `Found the code${autoJob ? '' : ` in “${mail.subject}”`}, but: ${r.note}`);
  return {typed: r.status === 'filled', frameId: box.frameId};
}

// Step 10: a sign-up wall. Uses the shared login from Keychain (sent by the dashboard only to this extension, kept
// only in this call), the site's record of an existing account, and the emailed code or link (Gmail, read-only).
// The navigator (apps/server/src/navigate.ts): the page's links and buttons go to Studio, which answers from what you
// approved for this site or asks the model which one opens the application; the choice is pressed through the guard.
async function navigateTo(tab, j) {
  const [{result: page} = {}] = await chrome.scripting.executeScript({target: {tabId: tab.id}, world: 'MAIN', func: () => globalThis.studioNavCandidates?.()}).catch(() => [{}]);
  if (!page?.candidates?.length) return false;
  navigated.count++;
  say('No form here yet: looking for the way to the application…');
  const d = await api('/navigate', {jobId: j.id, url: tab.url, title: page.title || undefined, heading: page.heading || undefined, candidates: page.candidates}).catch(e => ({choice: null, why: e.message}));
  if (d.choice === null || d.choice === undefined) { say(`No way to the application found on this page${d.why ? ` (${d.why})` : ''}.`); return false; }
  const c = page.candidates[d.choice], once = `${tab.url.split('#')[0]} ${c.text}`;
  if (navigated.seen.has(once)) { say('The same choice led back to this page, so Studio stopped looking.'); return false; }
  navigated.seen.add(once);
  say(`${d.source === 'memory' ? 'Using the way you approved for this site' : 'The navigator chose'}: "${c.text}"${c.href ? ` (${new URL(c.href).hostname})` : ''}…`);
  // A link that loads another page can end this script before it answers: then nothing says it was pressed.
  const [{result: r} = {}] = await chrome.scripting.executeScript({target: {tabId: tab.id}, world: 'MAIN', func: (i, text) => globalThis.studioNavPress(i, text), args: [d.choice, c.text]}).catch(() => []);
  if (!r) return true; // the page moved as it was pressed, perhaps: it's loaded afresh and checked either way
  if (r?.refused) { say(`Didn't press it: ${r.note}`); return false; }
  return true;
}

async function accountWall(tab, j) {
  const target = {tabId: tab.id}; let page = tab.url;
  // The sign-in can be in a frame (iCIMS): that frame, when the page itself has none, there is only one, and its address is
  // this job's or on the page's own site. Two are never chosen between.
  const looks = await chrome.scripting.executeScript({target: {tabId: tab.id, allFrames: true}, world: 'MAIN', func: async () => globalThis.studioAccount ? {url: location.href, w: await globalThis.studioAccount({})} : null}).catch(() => []);
  const walls = looks.filter(x => x.result?.w && x.result.w.status !== 'none');
  if (walls.length && !walls.some(x => !x.frameId)) {
    const one = walls.length === 1 ? walls[0] : null, at = one?.result.url || '';
    if (!one || !/^https:/.test(at) || (new URL(at).hostname !== new URL(tab.url).hostname && !(await matched(j, tab, at, true)).ok)) {
      runDetail = 'account_help'; say('The sign-in is in a frame Studio can’t tie to this job, so nothing was typed. Sign in on the page yourself, then press Fill.'); return 'stop'; }
    target.frameIds = [one.frameId]; page = at;
  }
  const host = new URL(page).hostname, where = {host, url: page};
  const inPage = async (func, ...args) => (await chrome.scripting.executeScript({target, world: 'MAIN', func, args}).catch(() => []))[0]?.result || null;
  // A login is typed only on the site it was asked for, never one the page moved on to.
  const act = args => inPage((a, h) => !globalThis.studioAccount ? null : a.login && location.hostname !== h ? {status: 'error', note: 'it moved to another site, so nothing was typed'} : globalThis.studioAccount(a), args, host);
  // A press that reloads the page ends the script before it answers (Lowe's Workday: the panel crashed reading
  // "did" of nothing). Then read the page again: its message says what happened, never whether its button was pressed.
  const settled = async r => {
    if (r) return r;
    await new Promise(x => setTimeout(x, 3000));
    await inject(target).catch(() => {});
    const now = await act({}), p = now?.problem || '';
    if (!now) return {status: 'error', note: "the page couldn't be read after the press"};
    const says = p && await inPage(p => globalThis.studioAccountSays?.(p), p); if (says) return {status: says};
    if (now.status === 'captcha') return now;
    if (now.view === 'code') return now.notEmail ? {status: 'phone_code', note: now.notEmail} : {status: 'code'};
    if (now.status === 'none') return now.checkEmail ? {status: 'verify_email'} : {status: 'done'};
    if (!p && did === 'create' && ['signIn', 'chooser', 'email'].includes(now.view)) return {status: 'signin_shown'};
    return {status: 'error', note: p || 'the page reloaded and still shows its sign-in'};
  };
  const w = await act({}); if (!w || w.status === 'none') return false;
  if (w.status === 'captcha') { runDetail = 'captcha'; say('Solve the CAPTCHA on the page, then press Fill again.'); return 'stop'; }
  if (w.notEmail) { runDetail = 'sms_or_authenticator'; say(w.notEmail); return 'stop'; }
  if (w.view === 'sso') { runDetail = 'sso_only'; say(`${host} only offers signing in with Google, LinkedIn or the like, which is yours. Sign in on the page, then press Fill.`); return 'stop'; }
  if (w.view === 'other') { say(`${host} wants you to sign in, and this site isn't supported for sign-up yet. Sign in on the page, then press Fill.`); return 'stop'; }
  // Your own Fill: a sign-in page Studio can't tie to the job goes ahead, as an unverified form does
  //, since you're watching; another job's page still stops, and an Auto-apply run still needs its proof.
  const wallMatch = await matched(j, tab, page, true);
  if (!wallMatch.ok && (autoJob || wallMatch.code === 'identity_conflict' || wallMatch.match)) { say('This sign-in page could not be verified for the selected job, so no account is created. Open the job from its link, then Fill.'); return 'stop'; }
  const info = await api(`/extension/account?host=${encodeURIComponent(host)}&url=${encodeURIComponent(page)}`);
  if (info.off) { runDetail = 'account_help'; say(`${host} wants you to sign in. Sign in or create the account on the page yourself, then press Fill.`); return 'stop'; }
  // An older server sends a record or null here, and its login can delete and replace the site's password: never asked.
  if (typeof info.account !== 'boolean') { say('Studio is older than this extension, so no login is used. Restart Studio, then press Fill.'); return 'stop'; }
  if (!info.key) { say(`Several employers share ${host}, and this page doesn't show which employer it is for, so no account is used. Sign in on the page yourself, then press Fill.`); return 'stop'; }
  // An unattended run never tries a login the site already refused: another wrong try can lock the account.
  if (autoJob && info.refused) { runDetail = 'login_rejected'; say(`${host} refused the saved login before, so this run doesn't try again (another wrong try can lock the account). Sign in on the page yourself, then press Fill.`); return 'stop'; }
  if (!info.configured) { say('No login saved yet. In Terminal run: security add-generic-password -U -s jobsearch-studio-app.ats -a <your email> -w   (it asks for the password).'); return 'stop'; }

  if (w.view !== 'code' && signedInTo === info.key) { say(`Studio already signed in to ${host} once, and the page shows its sign-in again, so it doesn't try again (another wrong try can lock the account). Sign in on the page yourself, then press Fill.`); return 'stop'; }

  // Email first (5.3): your email and Next, once in a Fill. The page after it is read, and proven to be this job's, afresh.
  if (w.view === 'email') {
    if (w.passwordless) { runDetail = 'email_only'; say(`${host} signs you in with an emailed link or code instead of a password, which Studio doesn't do yet. Sign in on the page, then press Fill.`); return 'stop'; }
    if (w.implied && !info.account) { runDetail = 'terms_required'; say(`Going on here means agreeing: "${w.implied}". Read it, go on yourself if you agree, then press Fill.`); return 'stop'; }
    if (emailGiven === host) { runDetail = 'account_help'; say(`${host} asks for the email again after Studio gave it once. Sign in on the page yourself, then press Fill.`); return 'stop'; }
    emailGiven = host;
    say(`Giving ${host} your email…`);
    const r = await inPage((email, h) => location.hostname === h ? globalThis.studioAccount({email}) : {status: 'error', note: 'it moved to another site, so nothing was typed'}, info.record?.email || info.email, host);
    if (r?.status === 'captcha') { runDetail = 'captcha'; say('Solve the CAPTCHA on the page, then press Fill again.'); return 'stop'; }
    if (r?.status === 'error') { runDetail = 'account_help'; say(`Sign-in stopped: ${r.note}`); return 'stop'; }
    return 'continue'; // no answer: the press loaded the next page
  }
  // at: the latest create or sign-in, which its event names. untouched: the page answered, before pressing anything.
  let at = null, untouched = false, did = '', r = null, since = info.requestedAt || Date.now() - 10 * 60000;
  const post = (step, body) => api(`/extension/account/${step}`, {...where, ...body});
  const record = (state, note, more) => post('event', {state, ...(note ? {note: note.slice(0, 300)} : {}), ...(at ? {requestedAt: at, ...(untouched ? {pressed: false} : {})} : {}), ...more}).catch(() => {});
  const go = async (login, want) => { did = want; const got = await act({login, want}); untouched = !!got && !got.did; r = await settled(got); return r; };
  // Signed in is recorded on proof only: the application form, or a control like Sign Out. Until then it's a press, and
  // Fill goes on reading; the form it finds is the proof.
  const proven = async note => {
    if (await inPage(() => globalThis.studioSignedIn?.())) return record('signed_in', note);
    await record('needs_you', 'the sign-in was pressed; no form or signed-in page seen yet');
    signPending = () => record('signed_in', note);
  };
  const signIn = async (more = {}) => { signedInTo = info.key; const login = await post('login', {want: 'signIn', ...more}); at = login.requestedAt; return go(login, 'signIn'); };

  if (w.view === 'code') r = {status: 'code'};
  else {
    const want = info.account ? 'signIn' : 'create';
    // First only open the right page and find its button: no password is made, asked for or typed when there's none.
    const found = await act({want, find: true});
    // Its link loaded another page (nothing was typed): Fill checks that page, and the job, from the start.
    if (!found) { say(`Opening the ${want === 'create' ? 'Create Account' : 'Sign In'} page on ${host}…`); return 'continue'; }
    if (found.status !== 'ready') r = found;
    else if (want === 'signIn') { say(`Signing in to ${host}…`); r = await signIn(); since = info.requestedAt || at; }
    else {
      say(`Creating your account on ${host} (${info.email})…`);
      const {unclear, ...rules} = found.rules || {};
      if (unclear) { runDetail = 'account_help'; say(`The password rules on ${host} aren't clear to Studio, so no password was made. Create the account on the page yourself, then press Fill.`); return 'stop'; }
      const login = await post('login', {want, ...(Object.keys(rules).length ? {rules} : {})});
      // "Create started" is saved before anything is typed or pressed. Not saved, not pressed.
      const started = await post('intent', {jobId: j.id});
      if (!started.requestedAt) { say(`The start of the new account on ${host} couldn't be saved, so Create wasn't pressed. Press Fill again.`); return 'stop'; }
      since = at = started.requestedAt;
      r = await go(login, want);
      // The site says you have an account. One sign-in, only with a login the server says is for it (else it stops here),
      // and no login is asked for again in this run. Before any event: it needs to know which create was refused.
      if (r.status === 'exists') { say(`An account already exists on ${host}; signing in…`); r = await signIn({existing: true, requestedAt: at}); since = info.requestedAt || at; did = 'existing'; }
      // The new account is there: the site says it's activated, or Create went through to its Sign In. Its create stays on
      // record, so its own password is used, once.
      else if (r.status === 'activated' || r.status === 'signin_shown') {
        await record(...(r.status === 'activated' ? ['created', 'the site says the account is activated'] : ['needs_you', 'Create was pressed and the site shows its Sign In']));
        say(`Signing in to the new account on ${host}…`); r = await signIn(); }
    }
  }
  if (r.status === 'captcha') { runDetail = 'captcha'; await record('needs_you', 'CAPTCHA on the page'); say('Solve the CAPTCHA on the page, then press Fill again.'); return 'stop'; }
  if (r.status === 'phone_code') { runDetail = 'sms_or_authenticator'; await record('needs_you', r.note); say(r.note); return 'stop'; }
  if (r.status === 'bad_login') runDetail = 'login_rejected';
  if (r.status === 'terms') { runDetail = 'terms_required'; await record('needs_you', r.note); say(r.note); return 'stop'; }
  if (r.status === 'bad_login' && did === 'create') {
    await record('needs_you', "The site didn't accept the new account's email or password");
    say(`${host} didn't accept the new account's email or password. Create the account on the page yourself, then press Fill.`); return 'stop'; }
  if (r.status === 'bad_login') {
    await record('needs_you', 'The site refused the login', {refused: true});
    say(`${host} refused the login, so Studio doesn't try again (another wrong try can lock the account). Use "Forgot your password?" on the page or sign in there yourself, then press Fill.`); return 'stop'; }
  if (r.status === 'code' || r.status === 'verify_email') {
    runDetail = 'email_wait'; // cleared once you're signed in
    await record('waiting_email', did === 'create' ? 'account created; waiting for the verification email' : 'waiting for the verification email');
    if (!info.gmail) { say('The site emailed you a code or link. Enter the code or open the link, then press Fill. (Connect Gmail once with npm run gmail:connect and this is done for you.)'); return 'stop'; }
    say('Waiting for the verification email (up to 2 minutes)…');
    let mail = null; startWait();
    try {
      for (let t = 0; t < 24 && !mail; t++) {
        if (t && t % 6 === 0) say(`Waiting for the verification email from ${host} (${t * 5} s of 2 min)…`);
        if (!(await waitStep())) { await record('needs_you', 'you stopped waiting for the email'); say('Stopped waiting. Finish on the page, then press Fill.'); return 'stop'; }
        const c = await post('code', {since, want: r.status === 'code' ? 'code' : 'link', jobId: j.id}).catch(e => ({error: e.message}));
        if (c.error) { say(`${c.error} Meanwhile, enter the code from your inbox on the page, then press Fill.`); return 'stop'; }
        if (c.ambiguous) { await record('needs_you', 'the email does not say which application it is for'); say(AMBIG); return 'stop'; }
        if (!c.none) mail = c;
      }
    } finally { endWait(); }
    if (!mail) { await record('needs_you', 'no verification email in 2 minutes'); say('No verification email arrived in 2 minutes. Check your inbox (and spam), finish on the page, then press Fill.'); return 'stop'; }
    if (mail.code) {
      // Typed first and marked used at once, then Verify is pressed: a crash in between never uses it twice.
      const typed = await inPage((code, h) => location.hostname === h ? globalThis.studioCode({code})
        : {status: 'error', entered: false, note: 'it moved to another site, so the code was not typed'}, mail.code, host);
      if (typed?.entered !== false) await codeUsed(mail);
      r = typed && typed.status !== 'filled' ? typed : await settled(typed ? await act({entered: true}) : null);

      // Activated, or the code taken and its Sign In showing: one sign-in, unless this Fill already used it.
      if (r.status === 'activated' && signedInTo !== info.key) { await record('created', 'the site says the account is activated'); r = await signIn(); }
      if (r.status !== 'done') { await record('needs_you', `code not accepted: ${r.note || r.status}`); say(`Tried the emailed code, but the page says: ${r.note || r.status}. If it expired, ask the page to send a new one, then press Fill.`); return 'stop'; }
    } else {
      // A link from the same site (checked on the server): open it in a background tab, then sign in here.
      // Then check where it ended up (still this site, over HTTPS) and what it says: an expired or invalid link is yours.
      const t = await chrome.tabs.create({url: mail.link, active: false}).finally(() => codeUsed(mail));
      await new Promise(x => { const f = (id, i) => { if (id === t.id && i.status === 'complete') { chrome.tabs.onUpdated.removeListener(f); x(); } }; chrome.tabs.onUpdated.addListener(f); setTimeout(x, 20000); });
      const landed = (await chrome.tabs.get(t.id).catch(() => null))?.url || '';
      const text = (await chrome.scripting.executeScript({target: {tabId: t.id}, func: () => document.body?.innerText.slice(0, 3000) || ''}).catch(() => [{result: ''}]))[0]?.result || '';
      await chrome.tabs.remove(t.id).catch(() => {});
      if (!(await post('link-check', {url: landed, siteUrl: tab.url}).catch(() => ({ok: false}))).ok) { await record('needs_you', 'the verification link went to another site'); say('The verification link ended up on another site, so Studio stopped. Open the email yourself and check it.'); return 'stop'; }
      if (/\b(expired|no longer valid|invalid (link|token|request)|link is invalid|could not be verified)\b/i.test(text)) { await record('needs_you', 'the verification link has expired'); say('The site says the verification link has expired or is invalid. Ask it to send a new one, then press Fill.'); return 'stop'; }
      await record('waiting_email', 'verification link opened');
      if (did === 'existing') { say(`Opened the verification link. Studio signs in to ${host} only once here, so press Fill to sign in.`); return 'stop'; }
      await chrome.tabs.reload(tab.id); await new Promise(x => setTimeout(x, 4000));
      await inject(target);
      tab = await provePage(j, tab);
      r = await signIn();
      if (r.status !== 'done') { await record('needs_you', `link opened, sign-in stopped: ${r.note || r.status}`, r.status === 'bad_login' ? {refused: true} : {}); say(`Opened the verification link, but signing in stopped: ${r.note || r.status}. Sign in on the page, then press Fill.`); return 'stop'; }
    }
    // Verified only now: the site accepted the code or link and you are signed in (not just "the page loaded").
    await proven('verified by email');
  // Signed in straight away (some sites ask for no email verification after creating the account).
  } else if (r.status === 'done') await proven(did === 'create' ? 'account created; the site asked for no email verification' : null);
  // Anything else isn't a sign-in: the page's own reason, or it changed before its button was pressed.
  else { runDetail ||= 'account_help'; const note = r.note || `the page isn't what Studio expected (${r.status}). Check it, then press Fill.`; await record('needs_you', note); say(`Sign-in stopped: ${note}`); return 'stop'; }
  runDetail = '';
  say(`Signed in to ${host}. Reading the application form…`);
  return 'continue';
}

// Step 9: Education and Experience entries from your facts (Kula; Ashby's Education History), each entry reported on its own.
async function fillProfile(j) {
  const target = fillTarget; if (!target) return;
  fillStage('Checking work and education entries', 'working', 'Checking which profile entries this form supports.');
  const profile = await api(`/jobs/${j.id}/profile`).catch(() => null); if (!profile) return;
  const [{result: p}] = await chrome.scripting.executeScript({target, world: 'MAIN',
    func: (url, profile) => location.href === url && globalThis.studioFillProfile ? globalThis.studioFillProfile({profile}) : null, args: [scannedUrl, profile]});
  if (p?.refused) { say(p.note); return; }
  if (!p?.ok || !p.sections.length) return;
  const cls = {filled: 'filled', kept: 'kept', partial: 'needs_you', needs_you: 'needs_you'};
  $('report').insertAdjacentHTML('beforeend', `<h2>Profile entries · from your facts${profile.source === 'linked resume' ? ', summaries from the linked resume' : ''}</h2><ul>${p.sections.flatMap(s => s.entries.map(e => `<li><span class="${cls[e.status] || 'needs_you'}">${esc(e.status === 'partial' ? 'needs you' : e.status.replace('_', ' '))}</span> ${esc(s.section)}: ${esc(e.label)}${e.open?.length ? `<small>${esc(e.open.join(' · '))}</small>` : ''}${e.note ? `<small>${esc(e.note)}</small>` : ''}${(e.choose || []).map(c => `<div class="row"><input data-choice="${esc(c.value)}" placeholder="${esc(c.field)}: instead of ${esc(c.value)}, pick…"><button class="small" data-choose="${esc(c.value)}">Remember</button></div>`).join('')}</li>`)).join('')}</ul>`);
  const entries = p.sections.flatMap(s => s.entries.map(e => ({...e, section: s.section}))), all = entries.flatMap(e => Object.values(e.fields || {}).filter(f => f.status !== 'skipped'));
  await api('/extension/profile-log', {jobId: j.id, entries: entries.length, fields: all.length, done: all.filter(f => f.status === 'filled' || f.status === 'kept').length,
    open: entries.flatMap(e => (e.open || []).map(o => `${e.section}: ${e.label}: ${o}`)).slice(0, 100).map(o => o.slice(0, 300))}).catch(() => {});
  // The site's list lacks your value: what you type is searched instead on this and every later form.
  for (const b of $('report').querySelectorAll('[data-choose]')) b.onclick = async () => {
    const input = [...$('report').querySelectorAll('[data-choice]')].find(i => i.dataset.choice === b.dataset.choose), v = input.value.trim(); if (!v) return input.focus();
    await api('/extension/answers', {label: `Site list choice for ${b.dataset.choose}`, value: v});
    say(`Saved: "${v}" will be picked instead of "${b.dataset.choose}". Press Fill to use it.`); b.disabled = true;
  };
}

// Answers can make the page show more fields ("Yes" → "Which visa?", a country → State, "Other" → "Please specify").
// Look again and fill only the new ones, up to 3 rounds (one answer can reveal a field that reveals another).
// Fields already filled are kept; new questions follow the same rules (sensitive ones wait for your OK).
async function fillRevealed(j) {
  for (let round = 0; round < 3; round++) {
    const [{result: s} = {}] = await chrome.scripting.executeScript({target: fillTarget, world: 'MAIN',
      func: url => location.href === url && globalThis.studioScan ? globalThis.studioScan() : null, args: [scannedUrl]}).catch(() => []);
    // New means not on the page when Fill read it. Greenhouse's answer sheet already holds a question the page shows only
    // after another answer (race, after "Are you Hispanic/Latino?" No; one employer): its answer is used, not skipped.
    const onPage = new Set(scanned.map(f => f.id)), fresh = (s?.ok ? s.fields : []).filter(f => !onPage.has(f.id) && !f.pageOnly && f.type !== 'file' && !recipeCovers.some(re => re.test(f.id)));
    if (!fresh.length) return;
    fillStage('Reading newly revealed questions', 'working', `${fresh.length} more fields appeared after your answers.`);
    say(`${fresh.length} more field${fresh.length === 1 ? '' : 's'} appeared after your answers: filling ${fresh.length === 1 ? 'it' : 'them'}…`);
    scanned = scanned.concat(fresh);
    const have = new Set(rows.map(r => r.id)), ask = fresh.filter(f => !have.has(f.id));
    if (ask.length) rows = rows.concat((await api('/extension/resolve', {jobId: j.id, fields: ask})).fields);
    const filling = rows.filter(r => r.status === 'fill' && r.type !== 'file' && r.value);
    await runFill(j, Object.fromEntries(filling.map(r => [r.id, r.value])), false, Object.fromEntries(filling.map(r => [norm(r.label), r.value])), true);
  }
}

// What stops an unattended run (the rules Needs you asks by, openRows in forms.ts). An optional question with no
// answer, an unapproved draft or a demographic question left blank doesn't: nothing is sent for it. A required one
// does, and so do an upload, a value the page changed, an answer Fill had but couldn't place, an optional sensitive
// answer waiting for your OK, and a field with no row to tell by. 12 of 26 runs had stopped on optional blanks alone.
const holdsRun = f => {
  if (f.status !== 'needs_you') return f.status === 'failed' || f.status === 'changed';
  const row = rows.find(r => r.id === f.id) || rows.find(r => norm(r.label) === norm(f.label));
  return f.required || f.file || !row || row.required || row.status === 'fill' || (row.status === 'confirm' && row.sensitive && !row.eeo);
};
// What this Fill put on the page itself where the page's words aren't the answer's: a consent box it ticked, and the
// listed name of the same place ("Boston, Massachusetts, United States" for "Boston, MA"). Kept over repeat passes.
let placed = new Map();
// A run's Fill can take several passes, and each is logged as its own attempt. The last one is the one checked before
// Submit, so it keeps the first pass's job version and files, and the form's fields as they are after it.
let firstPass = {};
let fileRows = [], lastStatus = new Map(); // the resume line from the first pass, kept in the report of repeat passes
async function runFill(j, values, withResume, answers = {}, reveal = false) {
  const target = fillTarget;
  if (!target || j.id !== scannedJob) throw new Error('The form was read for another job, or the panel reloaded: open the form and press Fill again (your answers are saved).');
  // You switched tabs (to get an emailed link, UW): go back to the form's own tab, already verified for this
  // job, instead of refusing. Only a closed tab stops it.
  if (!manualFill && (await activeTab()).id !== target.tabId) {
    const t = await chrome.tabs.update(target.tabId, {active: true}).catch(() => null);
    if (!t) throw new Error("The form's tab was closed: open the form and press Fill again (your answers are saved).");
    await chrome.windows.update(t.windowId, {focused: true}).catch(() => {});
  }
  claimHeld();
  let resume = null, pdfError = '';
  if (withResume && j.artifactSha) {
    fillStage('Loading the approved resume', 'working', 'Downloading the approved PDF and verifying its contents.');
    // Same file name as the copy in data/applications/.
    try {
      const bytes = await api(`/jobs/${j.id}/linked/${j.artifactSha}/resume.pdf`);
      const hash = await sha256(bytes);
      if (hash !== j.artifactSha) throw new Error('The PDF differs from the linked version.');
      resume = {name:`${state.resumeName || 'Resume'}_Resume.pdf`,base64:b64(bytes),sha:hash}; } catch (error) { pdfError = error.message; }
  }
  // A letter from your approved letter bank, if this job has none yet and its form takes one (phase 4; the server
  // decides and says why not), so the next line can attach it.
  if (!reveal) {
    fillStage('Loading application documents', 'working', 'Checking the approved cover letter and other available documents.');
    await api(`/jobs/${j.id}/cover/bank`, {}).catch(() => null);
  }
  // Transcripts and other PDFs from data/documents/, plus this job's approved cover letter, for upload fields named for them.
  const docs = reveal ? [] : (await api(`/documents?jobId=${encodeURIComponent(j.id)}`).catch(() => ({documents: []}))).documents
    .map(d => ({...d, file: `${state.resumeName || 'My'}_${d.name.split('-').map(w => w[0].toUpperCase() + w.slice(1)).join('_')}.pdf`}));
  if (target !== fillTarget) throw new Error('Page changed. Scan the form again.');
  claimHeld(); // reading the files above takes a while
  // Sensitive and demographic answers are chosen only as that exact option (filler.js); the server says which they are.
  const exact = rows.filter(x => x.sensitive || x.eeo).flatMap(x => [x.id, norm(x.label)]).filter(Boolean);
  if (!reveal) await autoSample(target.tabId); // before Fill, so the page holds nothing typed
  fillStage('Filling and checking the form', 'working', `Working through ${scanned.length} fields, then reading back the results. This can take a moment for uploads and dropdowns.`);
  const [{result: r}] = await chrome.scripting.executeScript({target, world: 'MAIN',
    func: (url, a) => location.href === url ? globalThis.studioFill(a) : {ok:false,error:'The form changed. Scan it again.'}, args: [scannedUrl, {values, resume, answers, exact, skipFiles: reveal, docs, place: state.place || ''}]});
  if (!r?.ok) throw new Error(r?.error || 'The form could not be filled.');
  if (reveal) {
    // A repeat pass sees its earlier work as "kept": show it as filled, and count the whole Fill.
    for (const f of r.fields) if (f.status === 'kept' && lastStatus.get(f.id) === 'filled') f.status = 'filled';
    r.fields.push(...fileRows);
    const n = st => r.fields.filter(f => st.includes(f.status)).length;
    r.summary = {filled: n(['filled']), kept: n(['kept']), needsYou: n(['needs_you', 'failed', 'changed']), requiredOpen: r.fields.filter(f => f.required && !['filled', 'kept'].includes(f.status)).length};
  } else { fileRows = r.fields.filter(f => f.file); placed = new Map(); }
  if (fillProgress?.active) fillProgress.summary = r.summary;
  fillStage('Checking the filled answers', 'working', 'Reviewing which fields were filled, kept or left for you.');
  for (const f of r.fields) if (f.status === 'filled' && (f.consent || f.samePlace)) placed.set(f.id, f.consent ? 'Ticked' : f.value);
  lastStatus = new Map(r.fields.map(f => [f.id, f.status]));
  lastRun = r; // the auto-apply run reads this Fill's result
  const src = Object.fromEntries(rows.map(x => [x.id, x.source])), byId = new Map(rows.map(x => [x.id, x]));
  // Only what this Fill put there: a value already on the page isn't from any of these. The resume is always
  // the approved one; a letter only with its pdfSha (one in data/documents has none).
  const from = f => !['filled', 'changed'].includes(f.status) ? '' : f.file ? (f.label === 'Resume' || docs.find(d => d.file === f.value)?.pdfSha ? 'Approved' : '') : sourceOf(byId.get(f.id));
  // Optional questions the sheet skips on purpose are "skipped (optional)", not "needs you".
  const skip = new Set(rows.filter(x => x.status === 'skip').map(x => x.id));
  for (const f of r.fields) if (skip.has(f.id) && f.status === 'needs_you') Object.assign(f, {status: 'skipped', note: 'Optional; left blank on purpose'});
  // Questions waiting for your OK aren't unanswered: say what's offered, from where, and where to OK it. The server's
  // form help (fill-help.ts) reads "OK it under Needs you".
  const waiting = new Map(rows.filter(x => x.status === 'confirm' || x.status === 'ask').map(x => [x.id, x]));
  for (const f of r.fields) { const w = waiting.get(f.id); if (w && f.status === 'needs_you') f.note = w.value ? `${sourceOf(w) || 'Suggestion'}: "${w.value}". OK it under Needs you above, then press Fill these.` : 'Answer it under Needs you above.'; }
  const order = {failed: 0, changed: 1, needs_you: 2, filled: 3, kept: 4, skipped: 5};
  const fields = r.fields.sort((a, b) => (b.required - a.required) || order[a.status] - order[b.status]);
  $('report').innerHTML = `<h2>${r.summary.filled} filled · ${r.summary.kept} kept · ${r.summary.needsYou} open${r.summary.requiredOpen ? ` · <span class="needs_you">${r.summary.requiredOpen} required still open</span>` : ''}</h2>
    <ul>${fields.map(f => `<li><span class="${f.status}">${esc(f.status.replace('_', ' '))}</span> ${esc(f.label)}${f.required ? ' *' : ''}${f.value ? `: ${esc(f.value)}` : ''}${from(f) ? `<span class="src">${from(f)}</span>` : ''}${f.note ? `<small>${esc(f.note)}</small>` : ''}</li>`).join('')}</ul>`;
  const cover = fields.find(f => f.status === 'filled' && f.file && /cover/i.test(f.label));
  const attachedResume = resume && fields.find(f => f.status === 'filled' && f.file && f.label === 'Resume');
  // What is kept never holds a sensitive or demographic answer, so their notes are said again without it. The server's
  // form help (fill-help.ts) reads these words.
  const open = fields.filter(f => f.required && !['filled', 'kept'].includes(f.status)).map(f => {
    const row = byId.get(f.id) || rows.find(x => norm(x.label) === norm(f.label));
    const note = !(row?.sensitive || row?.eeo) ? f.note : row.status === 'ask' ? 'Answer it under Needs you above.' : row.status === 'confirm' ? 'OK it under Needs you above, then press Fill these.'
      : f.status === 'changed' ? 'The page shows another answer.' : row.value ? 'Your answer is not an option here.' : 'No answer yet';
    return (note ? `${f.label}: ${note}` : f.label).slice(0, 300);
  });
  // The approved file attached on an earlier step counts on this one only while the page still shows it (6.3).
  if (attachedResume) heldFile = {jobId: j.id, sha: resume.sha, file: attachedResume.value, step: stepNo};
  const carried = !attachedResume && resume?.sha === heldFile?.sha && await showsHeld(target) ? heldFile : null;
  if (withResume) firstPass = {jobVersionId: j.jobVersionId, uploadedSha: attachedResume ? resume.sha : carried?.sha, coverPdfSha256: cover && docs.find(d => d.file === cover.value)?.pdfSha,
    coverAttached: !!cover, resumeFile: attachedResume?.value || carried?.file, coverFile: cover?.value};
  const pass = autoJob ? firstPass : {};
  // The same read /ready's fields come from, names only. No list (the read failed, or the form moved) means the server
  // never clears it; a list that differs later is refused.
  const [{result: seen} = {}] = !autoJob ? [] : await chrome.scripting.executeScript({target, world: 'MAIN',
    func: async url => { const x = await globalThis.studioScan(); return location.href === url && x.ok ? x.fields.map(({id, label}) => ({id, label})) : null; }, args: [scannedUrl]}).catch(() => []);
  const log = await api('/extension/fill-log', {jobId: j.id, url: r.url, jobVersionId: pass.jobVersionId || j.jobVersionId,
    uploadedSha: pass.uploadedSha || (attachedResume ? resume.sha : carried?.sha),
    coverPdfSha256: pass.coverPdfSha256 || (cover && docs.find(d => d.file === cover.value)?.pdfSha),
    // Where each filled field's value came from, for pilot-report: KB rules, your saved answers, model suggestions, files.
    // coverAttached: the cover letter field took the approved file on this page (the page's own check; look before you submit).
    summary: {...r.summary, ...(!autoJob && manualFill?.confirmedDocument && manualFill.confirmedDocument === target.documentIds?.[0] ? {manualIdentityConfirmed: true} : {}),
      coverAttached: pass.coverAttached ?? !!cover, resumeFile: pass.resumeFile || attachedResume?.value || carried?.file, step: stepNo, ...(carried ? {resumeStep: carried.step} : {}), coverFile: pass.coverFile || cover?.value, ...(seen ? {scan: seen} : {}),
      // What each control did, never what it holds (the server keeps only these).
      fields: fields.map(({id, label, required, kind, status, attempts, read, state, rule, error}) => ({id, label, required, kind, status, attempts, read, state, rule, error})),
      sources: fields.filter(f => f.status === 'filled').reduce((c, f) => { const k = f.file ? 'file' : src[f.id] || 'page'; c[k] = (c[k] || 0) + 1; return c; }, {})}, open});
  // The tracker (background.js) watches this tab from now on: a confirmation page here records the application, whether
  // you press Submit with this panel open or not (submissions went unrecorded and sat in Needs you).
  await chrome.storage.local.set({[`watch-${target.tabId}`]: {jobId: j.id, attempt: log.attempt, at: Date.now()}}).catch(() => {});
  if (!autoJob) watchForSubmit(target.tabId, j, log.attempt);
  atStage('filled');
  if (withResume || autoJob) {
    fillAttempt = log.attempt;
    await chrome.storage.session.set({[`attempt-${target.tabId}-${j.id}`]: log.attempt});
  }
  say(pdfError ? pdfError + ' Other fields have been checked. Review the resume field.' : r.summary.requiredOpen ? 'Answer the questions below, then Fill these. Review every field before you submit.' : 'Review every field, then submit on the page yourself.');
}

// Questions the KB couldn't settle: sensitive ones (confirm once), model suggestions (OK), and unknowns (answer once).
function renderReview() {
  // Skipped optional questions aren't yours to answer, except written ones, which Studio can draft for you.
  const open = rows.filter(r => r.status === 'ask' || r.status === 'confirm' || (r.status === 'skip' && written(r)));
  if (!open.length) { $('review').innerHTML = ''; return; }
  const picked = r => String(r.value || '').split(/\s*;\s*/);
  const input = r => r.slot === 'signature' ? '' : r.type === 'multiselect' && r.options?.length
    ? `<div data-id="${esc(r.id)}" data-multi>${r.options.map(o => `<label class="opt"><input type="checkbox" value="${esc(o)}" ${picked(r).includes(o) ? 'checked' : ''}> ${esc(o)}</label>`).join('')}</div>`
    : r.options?.length
    ? `<select data-id="${esc(r.id)}"><option value="">Choose…</option>${r.options.map(o => `<option ${o === r.value ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select>`
    : /textarea/.test(scanned.find(f => f.id === r.id)?.type || '') ? `<textarea data-id="${esc(r.id)}">${esc(r.value || '')}</textarea>` : `<input data-id="${esc(r.id)}" value="${esc(r.value || '')}">`;
  $('review').innerHTML = `<h2>Needs you (${open.length})${open.some(r => r.slot === 'signature') ? ' · signatures completed on the page' : ' · answered once, remembered next time'}</h2><ul>${open.map(r => `<li>
      <span class="q">${esc(r.label)}</span>${r.status === 'skip' ? '<span class="src">optional</span>' : ''}${r.sensitive ? '<span class="src">sensitive</span>' : ''}${sourceOf(r) ? `<span class="src">${sourceOf(r)}</span>` : ''}
      ${input(r)}
      ${r.evidence ? `<small>${r.source === 'model' ? 'The model cites' : 'Your facts'}: “${esc(r.evidence)}”</small>` : ''}${r.note ? `<small>${esc(noteOf(r))}</small>` : ''}
      ${written(r) ? `<div class="row"><button class="small" data-draft="${esc(r.id)}">✦ Studio draft</button></div>` : ''}
      ${r.eeo ? `<div class="row"><button class="small" data-decline="${esc(r.id)}">Decline to self-identify</button></div>` : ''}
    </li>`).join('')}</ul>
    <div class="row"><button class="primary" id="fillmore" ${open.every(r => r.slot === 'signature') ? 'hidden' : ''}>Fill these</button>${open.some(r => r.status === 'ask' && !r.sensitive) ? '<button id="suggest">Suggest from my facts</button>' : ''}${sheetMode ? `<a href="${DASH}/#application/${esc(jobId)}/answers" target="_blank">Answer in Studio ↗</a>` : ''}</div>`;
  for (const b of document.querySelectorAll('[data-decline]')) b.onclick = () => {
    const r = rows.find(x => x.id === b.dataset.decline), el = document.querySelector(`[data-id="${CSS.escape(r.id)}"]`);
    const opt = (r.options || []).find(o => /decline|prefer not|don.t wish|not to (say|disclose|answer|self)|choose not/i.test(o));
    if (opt) el.value = opt; else if (el.tagName !== 'SELECT') el.value = 'Decline to self-identify';
  };
  for (const b of document.querySelectorAll('[data-draft]')) b.onclick = () => draftOne(b, rows.find(x => x.id === b.dataset.draft));
  $('fillmore').onclick = fillMore;
  if ($('suggest')) $('suggest').onclick = suggestMore;
}

async function fillMore() {
  const j = job(); if (!j || fillProgress?.active) return;
  runCode = ''; startFillProgress(j);
  fillStage('Saving your answers', 'working', 'Preparing the answers you entered for this form.');
  $('fillmore').disabled = true;
  let free = null;
  try {
    free = await take(j, (await activeTab()).url);
    const values = {};
    for (const el of document.querySelectorAll('#review [data-id]')) {
      const r = rows.find(x => x.id === el.dataset.id), v = el.dataset.multi != null ? [...el.querySelectorAll('input:checked')].map(i => i.value).join('; ') : el.value.trim();
      if (!v) continue;
      values[r.id] = v;
      if (!sheetMode) await api('/extension/answers', {label: r.label, value: v}); // remembered for every later form
      // As it was offered: your OK. Changed or typed: your own answer.
      Object.assign(r, {approved: v === r.value ? v : undefined, value: v, source: 'answer', status: 'fill'});
    }
    if (!Object.keys(values).length) { say('Nothing answered yet.'); return; }
    // Sheet jobs: known-meaning answers are remembered for every form, company-specific ones for this job (same as the studio).
    if (sheetMode) await apiPut(`/jobs/${j.id}/answers`, {answers: Object.entries(values).map(([id, value]) => ({id, label: rows.find(r => r.id === id).label, value}))});
    await runFill(j, values, false, {}, true);
    await fillRevealed(j);
    renderReview();
  } catch (e) { runCode = e.runCode || 'other'; say(e.message); }
  finally { await free?.(); finishFillProgress(); if ($('fillmore')) $('fillmore').disabled = false; }
}

// ✦ Studio draft (same as on the studio's application page): one written question drafted from your facts and this
// posting, put straight into that field on the page for you to read and edit there (nothing is saved or submitted).
const written = r => !r.sensitive && !r.eeo && !r.options?.length && (r.written || /textarea/.test(scanned.find(f => f.id === r.id)?.type || ''));
async function writeAnswer(j, r) {
  const d = await api(`/jobs/${j.id}/application/draft`, {id:r.id, label:r.label, type:r.type || 'textarea',
    ...(r.maxLength !== undefined ? {maxLength:r.maxLength} : {})});
  if (!d.value) { r.note = d.note; return false; }
  Object.assign(r, {value:d.value, status:'fill', source:'model', approved:undefined, evidence:d.evidence, note:MODEL_NOTE});
  return true;
}
async function fillWritten(j) {
  const open = rows.filter(r => ['ask', 'skip'].includes(r.status) && !r.value && written(r) &&
    !['filled', 'kept'].includes(lastStatus.get(r.id)));
  for (const [i, r] of open.entries()) {
    fillStage('Drafting written answers', 'working', `Writing answer ${i + 1} of ${open.length} from your facts and this posting. Basic fields are already filled.`);
    let ready;
    try { ready = await writeAnswer(j, r); } catch (e) { r.note = e.message; continue; }
    if (ready) await runFill(j, {[r.id]:r.value}, false, {[norm(r.label)]:r.value}, true);
  }
}
async function draftOne(btn, r) {
  const j = job(); if (!j || !r || fillProgress?.active) return;
  runCode = ''; startFillProgress(j);
  fillStage('Drafting an answer', 'working', 'Writing from your facts and this posting. This can take about a minute.');
  btn.disabled = true; btn.textContent = 'The model is drafting…';
  let free = null;
  try {
    free = await take(j, (await activeTab()).url);
    if (!(await writeAnswer(j, r))) { say(r.note); return; }
    await runFill(j, {[r.id]: r.value}, false, {[norm(r.label)]: r.value}, true);
    renderReview();
    say(`Filled on the page: ${noteOf(r)}. Read it there before you submit.`);
  } catch (e) { runCode = e.runCode || 'other'; say(e.message); }
  finally { await free?.(); finishFillProgress(); btn.disabled = false; btn.textContent = '✦ Studio draft'; }
}

async function suggestMore() {
  const j = job(); if (!j) return;
  $('suggest').disabled = true; say('Asking the model, using only your knowledge base (up to a minute)…');
  try {
    const askIds = new Set(rows.filter(r => r.status === 'ask' && !r.sensitive).map(r => r.id));
    const d = await api('/extension/resolve', {jobId: j.id, model: true, fields: scanned.filter(f => askIds.has(f.id))});
    for (const s of d.fields) { const r = rows.find(x => x.id === s.id); if (r && s.source === 'model') Object.assign(r, s); }
    say(d.modelBlocked ? 'This employer forbids AI tools in applications, so no suggestions; answer these yourself.' : 'Suggestions are marked; check each before Fill these.');
    renderReview();
  } catch (e) { say(e.message); }
}

// Pilot: none of 3 submissions got recorded. On this job's confirmation page, after a Fill in this tab, record it.
// The dashboard checks the page is the same posting and says "Thank you for applying" (or similar).
// tied: the job this tab was just filled for (watchForSubmit), so its Fill's attempt is the proof; the page needn't be
// the job's matched posting (a LinkedIn job's employer form never is).
async function autoReceipt(tab, proof, tied, tiedAttempt) {
  const j = tied || job(); if (!tab || !j || j.submitted || (!tied && state.match?.id !== j.id)) return;
  // The pass that attached your resume names the file sent; a later pass (Fill these, a Workday step) is the fallback.
  const key = `attempt-${tab.id}-${j.id}`, attempt = (await chrome.storage.session.get(key))[key] || tiedAttempt; if (!attempt) return;
  // The page-state table decides (filler.js studioState): a confirmation, with no form or Apply button left.
  // The form may sit in a frame of the employer's page, and so does its thank-you page (7.3). The server ties each to this Fill.
  const target = {tabId: tab.id, allFrames: true}, read = async () => (await chrome.scripting.executeScript({target, world: 'MAIN',
    func: () => globalThis.studioState ? {...globalThis.studioState(), url: location.href, text: document.body.innerText.slice(0, 8000)} : null}).catch(() => [])).map(x => x.result);
  let seen = proof ? [proof] : await read();
  if (!proof && (!seen.length || seen.some(x => !x))) { await chrome.scripting.executeScript({target, world: 'MAIN', files: ['filler.js']}).catch(() => {}); seen = await read(); }
  const thanks = seen.filter(x => x?.state === 'confirmation'); if (!thanks.length) return;
  for (const [i, x] of thanks.entries()) {
    try { await api(`/jobs/${j.id}/submitted`, {evidence: 'confirmation_page', attempt, url: x.url, text: x.text}); break; }
    catch (e) { if (e.status !== 422 || i === thanks.length - 1) throw e; } // another frame's thank-you: look at the next
  }
  // It's recorded: showing it must never make that look as if it failed.
  if (!autoJob) { j.submitted = true; state = await api(`/extension/match?url=${encodeURIComponent(tab.url)}&title=${encodeURIComponent(tab.title || '')}`); render(); }
  say(`Recorded as submitted from this confirmation page. A follow-up check is scheduled in 7 business days.`);
  return true;
}

// After your Fill, look at that tab every 3 seconds for 30 minutes: Ashby shows "Your application was successfully
// submitted" without loading a page, so the page-load watcher never saw it and you pressed "I submitted" first (
// none of 23 Ashby submissions in a week was recorded by itself). Stops once recorded, or when the tab closes.
let submitWatch = null;
function watchForSubmit(tabId, j, attempt) {
  clearInterval(submitWatch); const until = Date.now() + 30 * 60000;
  submitWatch = setInterval(async () => {
    const t = Date.now() < until && await chrome.tabs.get(tabId).catch(() => null);
    if (!t || j.submitted) return clearInterval(submitWatch);
    if (await autoReceipt(t, undefined, j, attempt).catch(() => false)) clearInterval(submitWatch);
  }, 3000);
}

async function receipt() {
  const j = job(); if (!j) return;
  if (!confirm(`Record "${j.company} — ${j.title}" as submitted, with this page as the confirmation?`)) return;
  try {
    const tab = await activeTab();
    if (!(await sitePermission(tab.url))) return;
    const [{result}] = await chrome.scripting.executeScript({target: {tabId: tab.id}, func: () => ({url: location.href, text: document.body.innerText.slice(0, 8000)})});
    await api(`/jobs/${j.id}/submitted`, {evidence: 'confirmation_page', attempt: (await chrome.storage.session.get(`attempt-${tab.id}-${j.id}`))[`attempt-${tab.id}-${j.id}`], url: result.url, text: result.text});
    say('Saved as submitted with the confirmation page. A follow-up is scheduled.'); await refresh();
  } catch (e) { say(e.message); }
}

// The page's layout for building support and tests (Workday's pages after sign-in can't be seen any other way):
// scripts, styles and images dropped, every typed or chosen value and the Review page's text removed.
// ---- Recipe book (extension/recipes.js). When recipes are on and one
// fits this page (Workday's My Experience …), show its plan with your values, check every target exists (dry run), and
// add the entries only when you press the button. A run that stops saves the page's layout (no values) for fixing.
async function recipeOffer(tab, j) {
  // A pick still waiting for you stays while Fill goes on to the next step of the same job.
  if (recipeJob !== j.id || !$('recipe').querySelector('[data-recipe-remember]:not(:disabled)')) $('recipe').innerHTML = '';
  recipeJob = j.id; // recipeAsks is kept: a pick you make after pressing Fill again is still learned
  const list = await api('/recipes').catch(() => null); if (!list?.enabled || !list.recipes.length) return false;
  // It fills too: this job's own form. Your own Fill also runs it on a page Studio can't tie to the job, as the rest of
  // Fill does (a LinkedIn job's Uline Workday page got no work experience or education); another job's never.
  const own = await matched(j, tab); if (!own.form && (autoJob || own.code === 'identity_conflict' || own.match)) return false;
  const target = {tabId: tab.id};
  await inject(target); await chrome.scripting.executeScript({target, world: 'MAIN', files: ['recipes.js']});
  const [{result: page} = {}] = await chrome.scripting.executeScript({target, world: 'MAIN', func: m => ({hits: globalThis.studioRecipe?.recognise(m) || [], state: globalThis.studioState?.().state}), args: [list.recipes]});
  if (!page?.hits?.length || page.state === 'captcha') return false;
  const hit = page.hits[0], plan = await api(`/recipes/${encodeURIComponent(hit.id)}/plan`, {jobId: j.id});
  const exec = dryRun => chrome.scripting.executeScript({target, world: 'MAIN', func: (steps, d) => globalThis.studioRecipe.run(steps, {dryRun: d}), args: [plan.steps, dryRun]}).then(r => r[0].result);
  say(`${hit.step}: checking the page, then adding your entries…`);
  const dry = await exec(true);
  const head = `<h2>Recipe · ${esc(hit.step)} (${esc(plan.id)} v${plan.version})</h2>`;
  if (!dry.ok) {
    $('recipe').innerHTML = `${head}<p>Not run: step ${dry.stopped?.n}, ${esc(dry.stopped?.say || '')}: ${esc(dry.stopped?.note || 'unknown')}. Nothing was added.</p>`;
    // Logged with its reason, so a stop can be fixed from the log and the saved layout without guessing.
    await api('/extension/fill-log', {jobId: j.id, url: tab.url, summary: {recipe: plan.id, version: plan.version, dryRun: true, stopped: dry.stopped?.n ?? null, say: dry.stopped?.say || null, note: dry.stopped?.note || null}}).catch(() => {});
    await snapshot('recipe stopped'); return {covers: []};
  }
  // Checked: every section and Add button is there. Add the entries now (you asked Fill to do it all at once).
  const r = await exec(false), count = st => r.results.filter(x => x.status === st).length; lastRecipe = r;
  const ask = r.results.filter(x => x.status === 'needs_you' || x.status === 'partial');
  for (const x of ask) if (x.elId && x.value && x.options?.length) recipeAsks.set(x.elId, {value: x.remember || x.value, options: x.options});
  const entries = [...new Set(plan.steps.filter(s => s.op !== 'press').map(s => s.say.split(' · ')[0]))];
  $('recipe').innerHTML = `${head}<p>${count('filled')} filled · ${count('kept')} kept · ${count('removed') ? `${count('removed')} blank entr${count('removed') === 1 ? 'y' : 'ies'} removed · ` : ''}${count('skipped') ? `${r.results.filter(x => x.op === 'press' && x.status === 'skipped').length} entr${r.results.filter(x => x.op === 'press' && x.status === 'skipped').length === 1 ? 'y' : 'ies'} already there · ` : ''}${ask.length} for you${r.stopped ? ' · stopped' : ''}</p>
    <ul>${entries.map(e => `<li>${esc(e)}</li>`).join('')}</ul>
    <ul>${ask.map(x => `<li><span class="needs_you">needs you</span> ${esc(x.say)}: ${esc(x.note || '')}${x.options?.length && x.value ? `
      <div class="row"><select data-recipe-choice="${esc(x.remember || x.value)}"><option value="">Pick what to use for "${esc(x.value)}"…</option>${x.options.map(o => `<option>${esc(o)}</option>`).join('')}</select>
      <button class="small" data-recipe-remember="${esc(x.remember || x.value)}">Remember</button></div>` : ''}</li>`).join('')}
    ${r.stopped ? `<li><span class="needs_you">stopped</span> step ${r.stopped.n}, ${esc(r.stopped.say)}: ${esc(r.stopped.note)}</li>` : ''}</ul>
    ${plan.skipped.length ? `<p class="muted">Left out (no value in your profile): ${esc(plan.skipped.join('; '))}</p>` : ''}
    <details><summary>All ${plan.steps.length} steps</summary><ol>${r.results.map(x => `<li>${esc(x.status)} · ${esc(x.say)}${x.note ? ` (${esc(x.note)})` : ''}</li>`).join('')}</ol></details>
    <p class="muted">It pressed only Add buttons and list choices, checked every field after typing, and stopped before ${esc(plan.stopBefore)}, which is yours.</p>`;
  await api('/extension/fill-log', {jobId: j.id, url: tab.url, summary: {recipe: plan.id, version: plan.version, filled: count('filled'), kept: count('kept'), needsYou: ask.length, stopped: r.stopped ? r.stopped.n : null, say: r.stopped?.say || null, note: r.stopped?.note || null, needs: ask.slice(0, 10).map(x => `${x.say}: ${x.note || ''}${x.op === 'select' && x.options?.length ? ` (it offers: ${x.options.join(', ').slice(0, 400)})` : ''}`)}}).catch(() => {});
  // A value the site's list lacks (one employer has no "Bachelor of Technology"): you pick once, it's used on every later form.
  // It's saved after your last pick for that value (data-recipe-remember), so the earlier picks still count elsewhere.
  for (const b of $('recipe').querySelectorAll('[data-recipe-remember]')) b.onclick = async () => {
    const sel = [...$('recipe').querySelectorAll('[data-recipe-choice]')].find(x => x.dataset.recipeChoice === b.dataset.recipeRemember);
    if (!sel?.value) return sel?.focus();
    await api('/extension/answers', {label: `Site list choice for ${b.dataset.recipeRemember}`, value: sel.value});
    say(`Saved: "${sel.value}" will be picked for "${b.dataset.recipeRemember}". Press Fill to use it.`); b.disabled = true;
  };
  if (r.stopped) await snapshot('recipe stopped');
  return {covers: plan.covers || []};
}

async function snapshot(reason) {
  say('Saving this page\'s layout…');
  try {
    const tab = await activeTab(); if (!(await sitePermission(tab.url))) { say('Allow this site first, then save the layout again.'); return; }
    const [{result}] = await chrome.scripting.executeScript({target: {tabId: tab.id}, func: () => {
      const doc = document.documentElement.cloneNode(true);
      doc.querySelectorAll('script, style, link, svg, img, noscript, iframe, video, canvas').forEach(e => e.remove());
      doc.querySelectorAll('input, textarea').forEach(e => { e.removeAttribute('value'); if (e.tagName === 'TEXTAREA') e.textContent = ''; if (e.type === 'checkbox' || e.type === 'radio') e.removeAttribute('checked'); });
      const live = [...document.querySelectorAll('input:not([type=hidden]), textarea')].map(e => e.value).filter(v => v && v.length > 2);
      let html = '<!doctype html>\n' + doc.outerHTML;
      for (const v of live) html = html.split(v).join('[value]'); // shown elsewhere as text (summaries, chips)
      return {html, url: location.href, review: /\breview\b/i.test(document.querySelector('h2, h1')?.innerText || '')};
    }});
    if (result.review && typeof reason !== 'string' && !confirm('This looks like the Review page, which shows your answers as text. Save its layout anyway?')) return;
    const d = await api('/extension/snapshot', {url: result.url, html: result.html});
    say(reason === 'recipe stopped' ? `The recipe stopped, so this page's layout was saved for fixing: ${d.file} (no typed values). Tell Claude, or fill the rest by hand.` : typeof reason === 'string' ? `Saved this page's layout for study: ${d.file} (no typed values).` : `Saved ${d.file} (${Math.round(result.html.length / 1024)} KB, no typed values).`);
  } catch (e) { say(`The layout was not saved: ${e.message}`); }
}

let contactFields = [];
async function loadContact() {
  contactFields = []; $('profilefields').replaceChildren(); $('copyprofile').disabled = true;
  $('profilemsg').textContent = 'Loading profile…';
  $('refreshprofile').disabled = true;
  $('refreshprofile').textContent = 'Refreshing…';
  try {
    const d = await api('/extension/contact');
    contactFields = d.fields;
    $('profilefields').innerHTML = contactFields.map((f, i) =>
      `<div class="card profile-field"><div><small>${esc(f.label)}</small><span>${esc(f.value || 'Not set')}</span></div>` +
      `<button class="small" data-copy-contact="${i}" aria-label="Copy ${esc(f.label)}" ${f.value ? '' : 'disabled'}>Copy</button></div>`).join('');
    $('copyprofile').disabled = !contactFields.some(f => f.value);
    $('profilemsg').textContent = '';
  } catch (e) {
    $('profilemsg').textContent = `Could not load your profile. ${e.message.includes('Failed to fetch') ? 'Start Studio, then press Refresh profile.' : e.message}`;
  } finally { $('refreshprofile').disabled = false; $('refreshprofile').textContent = 'Refresh profile'; }
}
async function copyContact(button, text, message) {
  clearTimeout(button.copyTimer);
  const ok = await copyText(text);
  button.textContent = ok ? 'Copied ✓' : 'Copy failed';
  button.classList.toggle('copied', ok); button.classList.toggle('copy-failed', !ok);
  $('profilemsg').textContent = ok ? message : 'Copy failed: select the value and copy it yourself.';
  button.copyTimer = setTimeout(() => {
    button.textContent = button.id === 'copyprofile' ? 'Copy all' : 'Copy';
    button.classList.remove('copied', 'copy-failed');
  }, 1800);
}
function panelPage(profile) {
  cancelManualConfirm?.();
  $('posting-recovery').hidden = true;
  $('profile').hidden = !profile; $('tools').hidden = profile; $('msg').hidden = profile;
  for (const [id, selected] of [['showprofile', profile], ['showtools', !profile]]) {
    $(id).setAttribute('aria-pressed', String(selected)); $(id).classList.toggle('primary', selected);
  }
  if (profile) void loadContact();
}
$('showprofile').onclick = () => panelPage(true);
$('showtools').onclick = () => panelPage(false);
$('refreshprofile').onclick = loadContact;
$('profilefields').onclick = async e => {
  const button = e.target.closest('[data-copy-contact]'); if (!button || button.disabled) return;
  const f = contactFields[Number(button.dataset.copyContact)];
  await copyContact(button, f.value, `${f.label} copied.`);
};
$('copyprofile').onclick = async () => {
  const text = contactFields.filter(f => f.value).map(f => `${f.label}: ${f.value}`).join('\n');
  await copyContact($('copyprofile'), text, 'Profile copied.');
};

function showPair() { $('pair').hidden = false; $('main').hidden = true; }
$('savetoken').onclick = async () => { token = $('token').value.trim(); await chrome.storage.local.set({token}); $('pair').hidden = true; $('main').hidden = false; refresh();
  // The background says it is here once a minute; the setup page is waiting for its tick now.
  const jobSitePermission = await chrome.permissions.contains({origins: ['https://*/*']}).catch(() => false);
  await api('/extension/heartbeat', {version: chrome.runtime.getManifest().version, jobSitePermission}).catch(() => {}); };
$('tpljob').onchange = () => renderTemplate(true); $('tplkind').onchange = () => renderTemplate(false); $('tpllen').onchange = () => renderTemplate(false);
$('tplfill').onclick = () => fillTemplate().catch(e => { $('tplmsg').textContent = e.message; }); $('tplcopy').onclick = async () => { $('tplmsg').textContent = await copyText(($('tplsubject').hidden || !$('tplsubject').value ? '' : `Subject: ${$('tplsubject').value}\n\n`) + $('tpltext').value) ? 'Copied. Paste it, send it yourself, then press I sent it.' : 'Copy failed: select the text and copy it yourself.'; }; $('tplfirst').oninput = () => renderTemplate(false); $('tplwrite').onclick = () => void writeTemplates(); $('tplsent').onclick = () => sentTemplate().catch(e => { $('tplmsg').textContent = e.message; });
$('stopwait').onclick = () => endWait(); $('allowall').onclick = async () => { if (await chrome.permissions.request({origins: ['https://*/*']})) { $('allowall').hidden = true; say('Auto-apply can now open your queued jobs while you are away.'); } }; $('fill').onclick = () => fillAll().catch(e => say(e.message)); $('allowframe').onclick = async () => { if (await chrome.permissions.request({origins: frameNeed})) { $('allowframe').hidden = true; await fillAll(); } else say('Not allowed, so the embedded form can\'t be read. You can still fill it yourself.'); }; $('emailcode').onclick = async () => { $('emailcode').disabled = true; try { const tab = await activeTab(), j = job(); if (await sitePermission(tab.url)) { const free = j && await take(j, tab.url); try { await emailCode(tab); } finally { await free?.(); } } } catch (e) { say(e.message); } finally { $('emailcode').disabled = false; } }; $('snapshot').onclick = snapshot; $('sample').onclick = saveSample; $('refresh').onclick = refresh; $('receipt').onclick = receipt; $('edits').onclick = rememberEdits;
// Single-page navigation can change the address without a full load.
let urlTimer;
// Only the tab you're looking at: a background tab finishing its load (an Auto-apply run's, say) re-read this page for nothing.
if (!autoJob) { chrome.tabs.onActivated.addListener(refresh); chrome.tabs.onUpdated.addListener((_, info, tab) => {
  if (!tab?.active) return;
  if (info.status === 'complete') { clearTimeout(urlTimer); refresh(); }
  else if (info.url && tab?.active) { clearTimeout(urlTimer); urlTimer = setTimeout(refresh, 1500); } }); }
chrome.storage.local.get('token').then(s => { token = s.token || ''; if (!token) showPair(); else { if (!autoJob) void listen(); $('main').hidden = false; if (autoJob) void autoRun(); else refresh(); } });
// A note opens without navigation, so the status must follow the dialog rather than the last panel refresh.
if (!autoJob) setInterval(() => {
  if (!isLinkedIn(pageUrl) || document.hidden) return;
  void activeTab().then(tab => {
    if (tab?.id === tabId && tab.url === pageUrl) return linkedInCheck(tab);
  }).catch(() => {});
}, 2000);

// ---- F13 auto-apply run. Fill as usual (Apply, account, code, form), then: trial mode records "would submit";
// on mode asks the dashboard's readiness check and presses Submit only if it passes; anything else is left for you
// with the reason. Never a CAPTCHA, never an untested site, never a sensitive answer you didn't pre-approve.
// The tab conveyor (docs/STEADY-APPLYING.md phase 3): a form filled in your Chrome that only you may submit waits
// in a "Ready to submit" tab group, with a note on the page and a "Next ready tab" button, so you go tab by tab: look,
// Submit, next. Studio's own browser has no window you use, so it never groups anything.
const READY_GROUP = 'Ready to submit · Studio';
async function readyToSubmit(tabId, note) {
  if (chrome.runtime.getManifest().version_name === 'runner' || !chrome.tabGroups) return false;
  try {
    const [g] = await chrome.tabGroups.query({title: READY_GROUP});
    const groupId = await chrome.tabs.group({tabIds: [tabId], ...(g ? {groupId: g.id} : {})});
    if (!g) await chrome.tabGroups.update(groupId, {title: READY_GROUP, color: 'green'});
  } catch { return false; }
  // Which job this tab is, so background.js can close it once that application is sent.
  if (autoJob) await chrome.storage.local.set({[`ready-${tabId}`]: autoJob}).catch(() => {});
  await chrome.scripting.executeScript({target: {tabId}, func: readyNote, args: [note]}).catch(() => {});
  return true;
}
// Drawn on the employer's page (the extension's own world, so its button can ask for the next tab). Removed by ×.
function readyNote(note) {
  document.getElementById('studio-ready')?.remove();
  const d = document.createElement('div'); d.id = 'studio-ready'; d.setAttribute('role', 'status');
  d.style.cssText = 'position:fixed;z-index:2147483647;left:50%;bottom:16px;transform:translateX(-50%);max-width:620px;display:flex;gap:12px;align-items:center;background:#0b0c0b;color:#f5f7f6;font:13px/1.45 -apple-system,BlinkMacSystemFont,sans-serif;padding:12px 16px;border-radius:18px;box-shadow:0 6px 24px rgba(0,0,0,.25)';
  const t = document.createElement('span'); t.textContent = note;
  const button = (label, onclick) => { const b = document.createElement('button'); b.type = 'button'; b.textContent = label; b.onclick = onclick;
    b.style.cssText = 'flex:none;background:#00ff81;color:#0b0c0b;border:0;border-radius:999px;padding:7px 13px;font:600 12px -apple-system,sans-serif;cursor:pointer'; return b; };
  d.append(t, button('Next ready tab →', () => chrome.runtime.sendMessage({studioNextReady: true})), button('×', () => d.remove()));
  document.body.append(d);
}
// Your Fill on Workday goes on page by page to Review: one press instead of one per page (about 9 per job
// before). It stops at anything open, and Workday's Submit stays yours.
async function fillAll() {
  const j = job(); if (!j || manualFill || fillProgress?.active || $('fill').disabled) return;
  manualFill = {job: j, tabId: tabId || null}; ++pageRefresh;
  runCode = ''; startFillProgress(j);
  $('fill').disabled = true;
  let free = null;
  try {
    const tab = await activeTab(); manualFill.tabId = tab.id;
    free = await take(j, tab.url); await fillPages();
  } catch (e) { say(e.message); void reportStop(j, e.message, e.runCode); }
  finally { await free?.(); finishFillProgress(); manualFill = null; $('fill').disabled = false; }
}
// Fields that wait for you, without the optional ones a recipe left empty (`may`: a major the site's list lacks): the
// regular fill counts those again, and one empty optional box stopped every Workday application there.
const needsYouOn = s => { const may = new Set((lastRecipe?.results || []).filter(x => x.may && x.status === 'needs_you').map(x => x.elId));
  return (s.needsYou || 0) - (lastRun?.fields || []).filter(f => f.status === 'needs_you' && !f.required && may.has(f.id)).length; };
async function fillPages() {
  signedInTo = emailGiven = ''; signPending = null; // you may have signed in since the last Fill
  stepNo = 1; heldFile = null;
  await fill();
  const tab = await activeTab().catch(() => null);
  let host = ''; try { host = new URL(tab?.url || '').hostname; } catch {}
  if (!tab || !fillTarget || !lastRun) return;
  if (!/myworkday(jobs|site)?\.com$/.test(host)) return formSteps(tab);
  const s = lastRun.summary || {};
  if (s.requiredOpen || needsYouOn(s)) return; // Fill's own message already says what's open on this page
  const w = await workdayPages(tab);
  runCode = w.review ? '' : w.code || 'other';
  say(w.review ? `Every Workday step is filled and you are at Review: check it and press Submit.${w.file}` : w.reason);
}
// Which step this Fill is on, and the approved file it attached on the way: {jobId, sha, file, step} (6.3).
let stepNo = 1, heldFile = null;
// Whether the page shows that file now. Only then is it still counted as attached; a later page that doesn't is yours to check.
const showsHeld = async target => !!heldFile && heldFile.jobId === jobId && (await chrome.scripting.executeScript({target, world: 'MAIN', func: n => globalThis.studioShows?.(n), args: [heldFile.file]}).catch(() => []))[0]?.result === true;
const fileNote = async target => !heldFile || await showsHeld(target) ? '' : ` This page doesn't show ${heldFile.file}, attached on step ${heldFile.step}: check that it's there first.`;

// Your own Fill on another site's form with several pages (6.1, 6.2): a filled page, then its Next, to the page with Submit,
// which is always yours. The page's own guard decides whether a button is a Next (studioPress). An automatic run still
// stops at the first Next (below). Next worked only if the page shows new questions: not the same ones, not an earlier
// page's. If it stayed because it wants something, the same answers are put back and Next is pressed again, twice at most.
async function formSteps(tab) {
  const frame = frameId, target = {tabId: tab.id, frameIds: [frame]}, origin = u => { try { return new URL(u).origin; } catch { return ''; } };
  const run = async func => (await chrome.scripting.executeScript({target, world: 'MAIN', func}).catch(() => []))[0] || {};
  const read = async () => (await run(() => globalThis.studioStepNow ? {...globalThis.studioStepNow(), url: location.href} : null)).result || null;
  const shared = (a, b) => a.names.length && b.names.length ? a.names.filter(n => b.names.includes(n)).length / Math.min(a.names.length, b.names.length) : 0;
  const been = []; let tries = 0, asked = '';
  const stop = (why, code = 'page_invalid') => { runCode = code; say(why); };
  for (let n = 0; n < 24; n++) { // 12 pages at most, each with up to two repairs
    const at = await read(); if (!at?.form) return;
    if (lastRun.summary?.requiredOpen || lastRun.fields.some(holdsRun)) return; // Fill's own message says what's open here Before the line below: a last page with an open question said it was filled
    if (at.last || !at.next) { if (been.length) say(`Page ${stepNo} is filled, and it's the last one Studio can go to. Check every answer, then finish on the page yourself.${await fileNote(target)}`); return; }
    if (stepNo >= 12) return stop('Studio went through 12 pages of this form and stopped. Go on yourself, then press Fill.');
    // A written answer nobody has read yet: once Next is pressed you may not see it again.
    const draft = lastRun.fields.filter(f => f.status === 'filled' && rows.some(r => r.id === f.id && r.note === MODEL_NOTE)).length;
    if (draft) return stop(`This page is filled, with ${draft} answer${draft === 1 ? '' : 's'} Studio drafted. Read ${draft === 1 ? 'it' : 'them'}, press Next on the page, then Fill.`, 'approval_missing');
    say(`Page ${stepNo} is filled: Next…`); fillStage('Opening the next application step', 'working', $('msg').textContent);
    const doc = (await run(() => true)).documentId, press = (await run(() => globalThis.studioNextStep())).result;
    if (press?.pressed === false) return stop(`Page ${stepNo} is filled. Studio didn't press Next (${press.note}). Go on yourself, then press Fill.`);
    let next = null, went = false;
    for (let i = 0; i < 24 && !went; i++) {
      await new Promise(x => setTimeout(x, 500));
      const now = await run(() => document.readyState);
      if (now.documentId && now.documentId !== doc && now.result === 'complete' && !(await run(() => !!globalThis.studioStepNow)).result) {
        // Another page loaded: it's this form's next step only on the same site. Fill proves the posting again below.
        if (origin((await run(() => location.href)).result) !== origin(at.url)) return stop('Next opened another site, so Studio stopped. Check the page, then press Fill.', 'identity_unknown');
        await inject(target); await run(() => { globalThis.__studioStep = true; });
      }
      next = await read() || next; if (!next) continue;
      if (next.state === 'confirmation') return stop('After Next, the page says your application was received. Studio pressed nothing else: check the page and your email.', 'already_applied');
      if (next.state === 'sign_in_wall') return stop('The site asks you to sign in again. Sign in on the page, then press Fill.', 'wall');
      if (next.state === 'captcha') return stop('Solve the CAPTCHA on the page, then press Fill again.', 'wall');
      went = next.names.length > 0 && shared(at, next) < 0.5 && (!at.step || !next.step || next.step.at > at.step.at);
      if (!went && i >= 3 && (next.says > at.says || next.wants.join() !== at.wants.join() || shared(at, next) < 1 || next.names.length !== at.names.length)) break; // it stayed, and says why or asks more
    }
    if (!next?.form) return stop(`Page ${stepNo} is filled. The page after Next has no questions Studio can read: check it and go on yourself.${await fileNote(target)}`);
    if (went && been.some(b => shared(b, next) >= 0.5)) return stop('Next led back to a page Studio already filled, so it stopped. Check the page and go on yourself.');
    if (went) { been.push(at); stepNo++; tries = 0; asked = ''; }
    else {
      const why = next.wants.map(x => `"${x}"`).join(', '), key = [next.names.length, ...next.wants].join('|');
      if (tries >= 2 || key === asked || (next.says <= at.says && !why && next.names.length === at.names.length)) return stop(`Next didn't go on${why ? `: the page still wants ${why}` : ''}. Check the page, then press Fill.`, why ? 'question_open' : 'page_invalid');
      tries++; asked = key; say(`The page wants something more${why ? ` (${why})` : ''}: checking the answers again…`);
    }
    lastRun = null; fillTarget = null; await fill();
    if (!fillTarget || !lastRun) return; // Fill's own message says why
  }
}

// Workday, step by step (a run, and your own Fill too): each step must be fully filled (nothing open,
// nothing needing you, no recipe question), then Save and Continue; it stops at Review, since Workday's Submit is always
// yours. Returns what happened and whether it reached Review.
async function workdayPages(tab) {
  const finish = (reason, summary, code = 'page_invalid', file = '') => ({reason, summary, code, file, review: code === 'site_untrusted'});
  const wd = async () => (await chrome.scripting.executeScript({target: {tabId: tab.id}, world: 'MAIN', func: () => globalThis.studioWorkdayStep?.()}).catch(() => [{}]))[0]?.result || {};
  const steps = [], empty = new Set(); let tries = 0, asked = '';
  for (let n = 0; n < 24; n++) { // 10 steps at most, each with up to two repairs
    const at = await wd(); if (steps.at(-1) !== (at.step || '?')) steps.push(at.step || '?');
    if (steps.length > 10) break;
    if (at.review) {
      const file = await fileNote({tabId: tab.id}) + (empty.size ? ` Left empty, since the site's list doesn't have it: ${[...empty].join('; ')}. Pick once above and it's remembered.` : '');
      return finish(`Workday: every step filled (${steps.join(' → ')}); at Review: check it and press Submit yourself.${file}`, lastRun?.summary, 'site_untrusted', file); } // its Submit is always yours
    const s = lastRun?.summary || {}, needs = needsYouOn(s), asks = (lastRecipe?.results || []).filter(x => !x.may && ['needs_you', 'partial', 'stopped'].includes(x.status)).length;
    for (const x of lastRecipe?.results || []) if (x.may && x.status === 'needs_you') empty.add(x.say.split(':')[0]);
    if (s.requiredOpen || needs || asks) return finish(`Workday ${at.step || 'step'}: ${[s.requiredOpen && `${s.requiredOpen} required field(s) open`, needs && `${needs} field(s) need you`, asks && `${asks} list pick(s) the recipe left to you`].filter(Boolean).join(', ')}`, s, 'question_open');
    if (!at.hasNext) return finish(`Workday ${at.step || 'step'}: no Save and Continue on this page`, s);
    say(`Workday ${at.step || 'step'} is filled: Save and Continue…`);
    fillStage('Opening the next application step', 'working', $('msg').textContent);
    const moved = await chrome.scripting.executeScript({target: {tabId: tab.id}, world: 'MAIN', func: () => globalThis.studioWorkdayNext()}).then(r => r[0]?.result, () => null);
    let next = at;
    // An error it showed before this press isn't an answer to it; one that is still there after 5 seconds is.
    const old = (at.errors || []).join('|'), stayed = x => !x.step || x.step === at.step; // no step: between two of them
    for (let i = 0; i < 30 && stayed(next) && !(next.errors?.length && (i >= 5 || next.errors.join('|') !== old)); i++) { await new Promise(x => setTimeout(x, 1000)); next = await wd(); }
    if (!moved?.ok) pressed = true; // its answer is lost, so nothing on the page is proof any more
    if (stayed(next)) {
      const why = (next.errors || []).join('; ').slice(0, 300);
      if (!why) return finish(`Workday ${at.step}: Save and Continue didn't move to the next step`, s);
      // The page refused something: the same answers are checked and put back, twice at most, and not again for the same words.
      if (tries >= 2 || why === asked) return finish(`Workday ${at.step}: the page says ${why}`, s);
      tries++; asked = why; say(`Workday ${at.step}: the page refused something. Checking the answers again…`);
    } else {
      if (steps.includes(next.step)) return finish(`Workday went back to ${next.step} after ${at.step}. Check the page and go on yourself`, s);
      tries = 0; asked = ''; stepNo++;
    }
    if (next.review) continue;
    lastRun = null; lastRecipe = null; fillTarget = null;
    await fill();
    if (!fillTarget || !lastRun) return finish(`Workday ${next.step}: ${$('msg').textContent || 'nothing was filled'}`, undefined, runCode || 'form_not_found');
  }
  return finish(`Workday: more than 10 steps (${steps.join(' → ')})`);
}

// A run's last steps and its one report (contract C4, item 5). `submit` is what is certain: no (nothing here pressed
// Submit), maybe (the press was sent and its answer is lost) or yes (the page said it pressed). It is never put back to
// no, except by the page's own word that it stopped before the press.
async function autoRun() {
  let dispatchId = '', submit = 'no', checking = false, reported = false, s;
  const body = (outcome, reason, code, more) => ({outcome, ...more, ...(autoRunId ? {runId: autoRunId, submit, ...(code ? {code} : {}), ...(runDetail ? {detail: runDetail} : {})} : dispatchId ? {submit} : {}),
    ...(dispatchId ? {dispatchId} : {}), ...(reason ? {reason: noPrivate(reason).slice(0, 1000)} : {}), ...(s ? {summary: s} : {})});
  // What the server kept is what counts: it may keep "maybe" over this page's "no", or find another submission. A refusal
  // (a late 409) changes nothing it has, so it's never taken for "not sent", nor asked again. Only no answer is.
  const report = async (outcome, reason, code, more) => {
    if (reported) return;
    if (submit === 'no') await Promise.all([keepStructure(code), keepPlace()]); // first: a page closing meanwhile still sends its last word
    if (reported) return; reported = true;
    const mine = submit, send = () => api(`/auto/${autoJob}/report`, body(outcome, reason, code, more));
    const kept = await send().catch(e => e.status ? {refused: true} : new Promise(x => setTimeout(x, 1000)).then(send).catch(() => null));
    const warn = kept?.conflict ? 'This application may have been sent twice. Check the employer page and your email before doing anything else.'
      : (dispatchId && (!kept || kept.refused)) || (mine === 'no' && kept && ['maybe', 'yes'].includes(kept.submit)) ? 'This application may have been sent. Check the employer page or your email before applying again.' : '';
    if (warn) say(warn);
    if (kept?.conflict) await chrome.scripting.executeScript({target: {tabId: runTab}, func: readyNote, args: [warn]}).catch(() => {});
  };
  // It stopped where nobody planned it: the page's structure is kept for the fix, without anything a field holds. At most
  // 3 seconds, and a page that can't be read keeps only its codes.
  const keepStructure = code => !autoRunId || !['form_not_found', 'page_invalid', 'interrupted', 'other'].includes(code) ? null : Promise.race([new Promise(x => setTimeout(x, 3000)), (async () => {
    const frames = await chrome.scripting.executeScript({target: {tabId: runTab, allFrames: true}, world: 'MAIN', func: hide => globalThis.studioStructure?.(hide), args: [rows.map(r => r.value).filter(v => typeof v === 'string')]});
    const pages = frames.map(f => f.result).filter(p => p?.lines.length).slice(0, 10);
    if (pages.length) await api(`/auto/${autoJob}/page`, {runId: autoRunId, pages});
  })().catch(() => {})]);
  // Which page it stopped on, for "Show me" in Studio (background.js). In your Chrome only: Studio's own browser closes it.
  // It only helps you find the tab, so it never holds up or stops the report.
  const keepPlace = () => Promise.race([new Promise(x => setTimeout(x, 3000)), (async () => {
    if (!autoRunId || chrome.runtime.getManifest().version_name === 'runner') return;
    const [at] = await chrome.scripting.executeScript({target: {tabId: runTab}, func: () => location.href}).catch(() => []);
    if (at?.documentId) await chrome.storage.local.set({[`held-${autoJob}`]: {tabId: runTab, url: at.result, documentId: at.documentId, runId: autoRunId, at: Date.now()}});
  })().catch(() => {})]);
  // The only "no" the server accepts once its last check was asked: no code that can press had been sent, or the page's
  // own final check said it pressed nothing. Never for a lost answer, an error or a closing page.
  const notPressed = (reason, code) => report('aborted', reason, code, {stopped: 'before_press'});
  // How it ends when it can't go on: the page closing, or an error. After the check was asked and before its answer, it
  // may have been cleared, but nothing was pressed (the server finds which from the run).
  const cutOff = () => dispatchId ? [submit === 'no' ? 'aborted' : 'outcome_unknown', 'interrupted'] : [checking && autoRunId ? 'aborted' : 'left_for_you', 'interrupted'];
  addEventListener('pagehide', () => {
    if (reported) return; reported = true;
    const [outcome, code] = cutOff();
    lastWord(`/auto/${autoJob}/report`, body(outcome, submit === 'no' ? 'The page for this run closed before Submit.' : 'The page for this run closed after Submit may have been pressed. Check the employer page or confirmation email.', code));
  });
  try {
    let tab = await activeTab();
    for (let i = 0; i < 60 && (await chrome.tabs.get(tab.id)).status !== 'complete'; i++) await new Promise(x => setTimeout(x, 500));
    tab = await activeTab();
    await refresh(); jobId = autoJob;
    if (!job()) return await report('left_for_you', state.why || 'the posting page did not match this job (it may have moved or closed)', state.code || 'identity_unknown');
    say('The page is open: reading it…');
    await fill();
    const msg = $('msg').textContent || '';
    if (!fillTarget || !lastRun) {
      const code = runCode || 'form_not_found';
      return await report('left_for_you', msg || 'no application form was filled', code);
    }
    tab = await activeTab();
    const host = new URL(tab.url).hostname;
    // Workday: step by step. Each step must be fully filled (nothing open, nothing needing you, no recipe question),
    // then Save and Continue; at Review it stops: Workday isn't Tested, so its Submit is yours (trial or on).
    if (/myworkday(jobs|site)?\.com$/.test(host)) {
      const w = await workdayPages(tab); s = w.summary;
      if (w.review) await readyToSubmit(tab.id, `Studio filled every Workday step and stopped at Review. Check it and press Submit.${w.file}`);
      return await report('left_for_you', w.reason, w.code);
    }
    // Other sites' multi-page forms: a step the page numbers ("Step 2 of 5") that is filled with nothing open goes
    // on with Next; the last step goes to the usual check before Submit. Anything open on a step is left for you.
    for (let n = 0; n < 8; n++) {
      const stepOf = async () => (await chrome.scripting.executeScript({target: {tabId: tab.id}, world: 'MAIN', func: () => globalThis.studioStepOf?.()}).catch(() => [{}]))[0]?.result || null;
      const at = await stepOf(); if (!at || at.at >= at.of) break;
      s = lastRun?.summary || {}; const held = (lastRun?.fields || []).filter(holdsRun).length;
      if (s.requiredOpen || held) return await report('left_for_you', `Step ${at.at} of ${at.of}: ${[s.requiredOpen && `${s.requiredOpen} required field(s) open`, held && `${held} field(s) need you`].filter(Boolean).join(', ')}`, 'question_open');
      // Never pressed by a run (review 5; your own Fill goes on, formSteps): a step's Continue may itself send the application, before any check. Yours.
      return await report('left_for_you', `Step ${at.at} of ${at.of} is filled. Studio doesn't go on to the next step by itself: check it and continue on the page yourself`, 'page_invalid');
    }
    const target = fillTarget, formFrame = frameId; s = lastRun.summary;
    const [{result: live} = {}] = await chrome.scripting.executeScript({target, world: 'MAIN',
      func: async () => ({scan: await globalThis.studioScan({forSubmit: true}), ...globalThis.studioSubmissionCheck()})});
    if (!live?.scan.ok || live.scan.url !== lastRun.url) runDetail = 'document_replaced';
    if (!live?.scan.ok || live.scan.url !== lastRun.url || !fillAttempt) return await report('left_for_you', 'The form changed after Fill. Scan it again.', 'page_invalid');
    // The page as it is now, proven again with the form's frame. This exact page, frame and document is what is cleared.
    const frameUrl = formFrame ? live.scan.url : undefined;
    tab = await provePage(job(), tab, live.scan.url);
    const top = tab.url;
    const files = lastRun.fields.filter(f => f.file && ['filled','kept'].includes(f.status));
    const resolved = new Map(rows.filter(f => f.status === 'fill').map(f => [f.id, f]));
    // Compared by the page's copy of the one comparison (studioSame), the same one Fill read back with. No answer from it
    // means every one of them is yours to check.
    const other = live.scan.fields.filter(f => f.value && placed.get(f.id) !== f.value), known = other.filter(f => resolved.get(f.id)?.value);
    const [{result: differ} = {}] = await chrome.scripting.executeScript({target, world: 'MAIN', func: list => globalThis.studioDiffer?.(list),
      args: [known.map(f => ({id: f.id, label: f.label, type: f.type, want: String(resolved.get(f.id).value), got: String(f.value)}))]}).catch(() => []);
    const changed = other.filter(f => !Array.isArray(differ) || !resolved.get(f.id)?.value || differ.includes(f.id));
    // Only its choices can show that a question is sensitive, and the server checks nothing it isn't given (heldReason).
    // A list button that already shows its choice is read without opening it, so its choices come from before Fill.
    // Too many to send, or never read: that field can't be checked, so this form isn't armed (or kept for review).
    const before = new Map([...rows, ...scanned].filter(f => f.options?.length).map(f => [f.id, f.options]));
    const optionsOf = f => f.options?.length ? f.options : before.get(f.id);
    const unread = live.scan.fields.find(f => f.value && (optionsOf(f)?.length > OPTIONS_MAX || (f.type === 'select' && !f.options && !optionsOf(f))));
    if (unread) return await report('left_for_you', `"${unread.label.slice(0, 80)}" ${optionsOf(unread) ? 'has more choices than Studio can check' : "has choices Studio couldn't read"}, so it can't be sure that answer may go by itself. Submit this one yourself.`, 'approval_missing');
    const formKey = await sha256(new TextEncoder().encode(JSON.stringify([
      live.action, live.scan.fields.map(({id, label, type, required, options, control}) => [id, label, type, required, options, control])
    ])));
    // Why the files can't go yet, said as a step: the page's own check, then files Fill only keeps or that
    // aren't the approved resume or cover letter (a transcript is submitted by you).
    const extra = files.find(f => f.status !== 'filled' || !/^(resume|cover letter)$/i.test(f.label));
    const uploadProblem = live.uploadWhy || (extra ? `${extra.label} is ${extra.status === 'filled' ? 'attached, and only the approved resume and cover letter go automatically' : 'already attached from before, not by this Fill'}` : '');
    runDetail = uploadProblem ? !job()?.artifactSha ? 'resume_unapproved' : lastRun.fields.some(f => f.read === 'failed') ? 'upload_failed' : lastRun.fields.some(f => f.read === 'waiting') ? 'upload_pending' : live.uploadCode || 'upload_unverified'
      : lastRun.fields.some(f => f.status === 'changed') ? 'field_not_held' : '';
    if (uploadProblem) say(`Upload check: ${uploadProblem}.`);
    // Any bot check showing, in the page or its frames, even one already passed. No answer counts as one.
    const wall = async () => { const all = await chrome.scripting.executeScript({target: {tabId: tab.id, allFrames: true}, world: 'MAIN',
      func: () => { globalThis.__studioPressed = false; return globalThis.studioCaptchaShows?.(); }}).catch(() => []);
      return !all.some(x => x.frameId === 0 && x.result === false) || all.some(x => x.result); };
    say('Filled. Checking everything before Submit…');
    const captcha = await wall();
    if (gone) return;
    checking = true;
    let check;
    // An empty required field is one open question; only a filled one the page refuses is invalid. Either stops the run.
    const openNow = Math.max(s.requiredOpen || 0, live.scan.fields.filter(f => f.required && !f.value).length);
    // An older server (no contract 2) is never given the run's clearance, so it can't arm it.
    try { check = await api(`/auto/${autoJob}/ready`, {grant: proven && autoGrant || undefined, attempt: fillAttempt, url: proven ? top : live.scan.url, formKey,
      ...(proven ? {runId: autoRunId, contract: 2, formUrl: live.scan.url, fresh: !pressed, ...(frameUrl ? {frameUrl} : {})} : {}),
      requiredOpen: openNow, needsYou: lastRun.fields.filter(holdsRun).length + changed.length,
      failed: lastRun.fields.filter(f => f.status === 'failed').length + (live.invalidFields?.length || Number(live.invalid && !openNow)),
      invalid: live.invalidFields || [],
      captcha, uploadsVerified: !uploadProblem,
      fields: live.scan.fields.map(f => ({id: f.id, label: f.label, value: String(f.value ?? ''), ...(proven && optionsOf(f)?.length ? {options: optionsOf(f).map(String)} : {})}))}, 30000); }
    catch { return await report(...(autoRunId ? ['aborted'] : ['left_for_you']), 'The check before Submit got no answer, so nothing was pressed.', 'interrupted'); }
    if (gone) return; // its last word has gone: never pressed
    if (check.dispatchId) dispatchId = check.dispatchId;
    checking = false;
    // Cleared in a way this can't follow: let it go, unpressed.
    if (dispatchId && (!proven || !autoGrant || check.ok !== true || !Number.isFinite(check.expiresAt)))
      return await report('aborted', "The check before Submit didn't clear it in a way this extension can use, so nothing was pressed.", 'interrupted');
    // A site not trusted for automatic submission (phase 7): you review what will be sent, then submit it yourself.
    const untrusted = check.codes ? check.codes.some(c => ['site_untrusted', 'site_paused'].includes(c)) : (check.why || []).some(w => /isn't Tested for automatic submission/.test(w));
    if (check.reviewAvailable && !check.queued) {
      // In your Chrome the filled form is right here: it waits in the Ready to submit group (the tab conveyor).
      if (untrusted && await readyToSubmit(tab.id, `Studio filled this (${s.filled || 0} fields, nothing required open) and checked it. Look it over and press Submit.`))
        return await report('would_submit', 'Filled in your Chrome: the tab waits in "Ready to submit". Look it over and press Submit.', check.code);
      // Studio's own browser has no window you can use, so "yourself" means in your Chrome, with Fill.
      return await report('would_submit', untrusted ? (check.approved ? 'Approved. This site isn\'t trusted to submit automatically yet: open the employer page in your Chrome, press Fill and submit it yourself.' : 'Form checked. Review what will be sent in Studio, then open the employer page in your Chrome, press Fill and submit it yourself.')
        : check.approved ? 'Packet approved. Queue it in Studio when you are ready.' : 'Form checked. Review the packet in Studio before submission.', check.code);
    }
    // A value on the page that isn't the answer Studio filled counts as a question for you: name it (one employer
    // and Elevare stopped on "1 question needs your answer" with no way to tell which). Only its name: never its value.
    const moved = changed.map(f => `"${f.label}"`).join(', ');
    if (moved) say(`Not what Studio filled, so it's yours to check: ${moved}.`);
    if (!dispatchId) return await report('left_for_you', [...(check.why || []), moved && `on the page, not what Studio filled: ${moved}`].filter(Boolean).join('; ') || 'the check before Submit did not clear it', check.code);

    // Is it still exactly what was cleared? The tab and its page, the form's own document and address, and no bot check.
    // The document is asked first in a call that can't press: one that's gone would otherwise look like a lost answer.
    const same = async () => {
      const t = runTab === tab.id ? await chrome.tabs.get(tab.id).catch(() => null) : null;
      if (gone || !t || t.url !== top) return {why: 'the page changed', code: 'page_invalid', detail: 'document_replaced'};
      const at = (await chrome.scripting.executeScript({target, world: 'MAIN', func: () => ({url: location.href, framed: window !== window.top})}).catch(() => []))[0]?.result;
      if (at?.url !== live.scan.url || at.framed !== !!frameUrl) return {why: 'the form was replaced or moved', code: 'page_invalid', detail: 'document_replaced'};
      return await wall() ? {why: 'a CAPTCHA or other bot check is showing', code: 'wall', detail: 'captcha'} : null;
    };
    const openBefore = new Set((await openedBy(tab.id)).map(t => t.id));
    say('Every check passed: asking Studio once more, then pressing Submit…');
    // The server's last check: anything but a clear yes, in 5 seconds, means the page doesn't press.
    const asked = await api(`/auto/${autoJob}/press`, {dispatchId, runId: autoRunId}, 5000).catch(() => null);
    if (asked?.ok !== true) return await notPressed( `Not submitted: ${asked?.why || "Studio's last check before Submit got no answer"}.`, asked?.code || 'interrupted');
    const not = await same();
    if (not) runDetail = not.detail;
    if (not) return await notPressed( `Not submitted: ${not.why}.`, not.code);
    if (gone) return;
    submit = 'maybe'; // from here only the page can say it didn't press
    const sent = await chrome.scripting.executeScript({target, world: 'MAIN', func: async (expected, action, sends, files, expiresAt, url, framed) => {
      const scan = await globalThis.studioScan({forSubmit: true}), current = globalThis.studioSubmissionCheck();
      // Which check stopped it, named; fields compared by their values, not their markup (studioFormMoved).
      const moved = globalThis.studioFormMoved(JSON.parse(expected), scan);
      globalThis.__studioPressed = false;
      const why = location.href !== url || (window !== window.top) !== framed ? 'the form moved' : current.action !== action || current.sends !== sends ? 'the form\'s Submit target or a hidden field (its posting id) changed'
        : current.files !== files ? 'an attached file changed'
        : moved ? moved
        : current.invalid ? 'the page marks a field invalid' : !current.uploadsVerified ? `upload check: ${current.uploadWhy}`
        : globalThis.studioCaptchaShows() ? 'a CAPTCHA or other bot check is showing'
        : Date.now() >= expiresAt ? 'the 15-second clearance ran out' : '';
      if (why) return {ok: false, pressed: false, error: why};
      return globalThis.studioSubmit({grant: true});
    }, args: [JSON.stringify(live.scan), live.action, live.sends, live.files, check.expiresAt, live.scan.url, !!frameUrl]}).then(r => r[0]?.result).catch(() => null);
    if (sent?.pressed === false) { submit = 'no'; return await notPressed( `Not submitted: ${sent.error}.`, 'page_invalid'); }
    if (sent?.pressed === true) { submit = 'yes'; atStage('pressed'); }
    const sentAt = Date.now(), maybe = submit === 'yes' ? '' : ' Studio also lost the answer to its press, so Submit may not have been pressed.';
    let coded = false, notOurs = false, lost = 0, says = null;
    // The confirmation: in the form's own frame, the page, any other frame in it, or a tab Submit opened. The server ties
    // its address to this application (422: it isn't this one's), and a call it didn't answer is asked again, 3 times.
    const confirmed = async found => {
      for (const result of found.filter(x => x?.state === 'confirmation')) {
        try { if (await autoReceipt(tab, result)) { await report('submitted', null, 'confirmed'); return true; } }
        catch (error) {
          if (error.status === 422) { notOurs = true; continue; }
          if (!error.status && ++lost < 3) continue;
          await report('outcome_unknown', `A confirmation page showed, but Studio couldn't record it. Check the application and record it yourself.${maybe}`, 'submit_unknown'); return true;
        }
      }
      return false;
    };
    const stateIn = tabTarget => chrome.scripting.executeScript({target: tabTarget, world: 'MAIN', func: () => {
      const state = globalThis.studioState?.().state;
      return {state, url: location.href, ...(state === 'confirmation' ? {text: document.body.innerText.slice(0, 8000)} : {})}; }}).catch(() => []);
    const newTabs = async () => { const out = [];
      for (const t of (await openedBy(tab.id)).filter(t => !openBefore.has(t.id) && t.status === 'complete')) {
        await inject({tabId: t.id}).catch(() => {}); out.push(...(await stateIn({tabId: t.id})).map(x => x.result)); }
      return out; };
    for (let i = 0; i < 40; i++) {
      await new Promise(x => setTimeout(x, 1500));
      if (gone) return;
      const t = await chrome.tabs.get(tab.id).catch(() => null);
      if (await confirmed(await newTabs())) return;
      if (!t) runDetail = 'tab_lost';
      if (!t) return await report('outcome_unknown', `The application tab closed before a confirmation showed. Check the employer page or confirmation email.${maybe}`, 'submit_unknown');
      if (t.status !== 'complete') continue;
      await inject({tabId: tab.id, allFrames: true}).catch(() => {});
      const every = await stateIn({tabId: tab.id, allFrames: true}), own = x => x.frameId === formFrame || x.frameId === 0;
      if (await confirmed([...every.filter(own), ...every.filter(x => !own(x))].map(x => x.result))) return;
      const pages = every.filter(own); // a code or a bot check counts only in the form or the page around it
      says = (await chrome.scripting.executeScript({target: {tabId: tab.id, frameIds: [formFrame]}, world: 'MAIN', func: () => globalThis.studioAfterSubmit?.()}).catch(() => []))[0]?.result || says;
      const stateOf = id => pages.find(x => x.frameId === id)?.result?.state;
      const st = stateOf(formFrame) === 'code_step' ? 'code_step' : stateOf(0);
      // Greenhouse's emailed security code after Submit: part of this same cleared submission, so the code is read
      // from Gmail (only that employer's mail, as for Fill), typed, and Submit pressed once more on the same form, within
      // 5 minutes of the first press. Only after a press the page itself confirmed, and only while the tab, the page, the
      // form's document and the proof of the job are all unchanged, before the code is read and again before the press.
      // A CAPTCHA, a text-message or authenticator code, a second code or any doubt is left for you.
      if (st === 'code_step' && !coded && submit === 'yes' && await codeReady()) {
        coded = true; say('The employer emailed a security code: reading it from Gmail…');
        const c = await emailCode(t, {auto: true, form: {target, frameId: formFrame, still: codeReady}}).catch(() => null);
        if (c?.typed && await codeReady()) {
          say('Entered the emailed code: pressing Submit again to finish…');
          // Studio's own check for this press, once. Then, in the same script as the click, the form must be exactly what was
          // cleared: every field, its choices and value, the files, where it goes. Only the code's own new boxes may differ.
          const may = await api(`/auto/${autoJob}/press-code`, {dispatchId, runId: autoRunId, firstPress: 'yes'}, 5000).catch(() => null);
          const again = may?.ok !== true || gone ? null : await chrome.scripting.executeScript({target, world: 'MAIN', func: async (expected, sent, url, framed, until) => {
            globalThis.__studioPressed = false;
            const was = JSON.parse(expected), box = await globalThis.studioCode(), code = new Set(globalThis.studioCodeIds()), known = new Set(was.fields.map(f => f.id));
            const scan = await globalThis.studioScan({forSubmit: true});
            const now = {...scan, fields: (scan.fields || []).filter(f => known.has(f.id) || !code.has(f.id))};
            const at = globalThis.studioSubmissionCheck();
            const why = !scan.ok || location.href !== url || (window !== window.top) !== framed ? 'the form moved' : Date.now() >= until ? 'its 5 minutes ran out'
              : !box.found || box.notEmail ? "it doesn't ask for an emailed code" : globalThis.studioCaptchaShows() ? 'a bot check is showing'
              : globalThis.studioFormMoved(was, now)
              || (at.action !== sent.action || at.sends !== sent.sends ? "the form's Submit target or a hidden field (its posting id) changed" : at.files !== sent.files ? 'an attached file changed'
                : at.invalid ? 'the page marks a field invalid' : at.uploadWhy);
            if (why) return {ok: false, pressed: false, error: why};
            return globalThis.studioSubmit({grant: true});
          }, args: [JSON.stringify(live.scan), {action: live.action, sends: live.sends, files: live.files}, live.scan.url, !!frameUrl, sentAt + 5 * 60000]}).then(r => r[0]?.result).catch(() => null);
          if (again?.pressed === true) continue;
          say(`Not pressed again: ${may?.ok !== true ? may?.why || "Studio's check got no answer" : again?.error || 'its answer was lost, so it may have been pressed'}.`);
        }
      }
      if (pages.some(x => x.result?.state === 'captcha')) runDetail = 'captcha';
      if (pages.some(x => x.result?.state === 'captcha')) return await report('outcome_unknown', `A CAPTCHA appeared after Submit, and Studio never solves one. The form was still showing, so it was most likely not sent: check the employer's email, then mark it on Review & submit ("I verified it was not submitted") and apply yourself if you want it.${maybe}`, 'submit_unknown');
      if (st === 'code_step') runDetail = 'email_wait';
      if (st === 'code_step') return await report('outcome_unknown', `The employer asks for verification. Check the application tab and finish the verification there.${maybe}`, 'submit_unknown');
    }
    // An error on the page doesn't prove nothing was sent, so it is still unknown; it says where to look first.
    const seen = notOurs ? " A thank-you page showed, but its address isn't this application's." : says?.refused ? " The page says it couldn't take the application, which doesn't prove that nothing was sent."
      : says?.marked?.length ? ` The page now marks ${says.marked.slice(0, 5).map(x => `"${x}"`).join(', ')}, which doesn't prove that nothing was sent.` : '';
    return await report('outcome_unknown', `No confirmation arrived after Submit.${seen} Check the employer page or confirmation email.${maybe}`, 'submit_unknown');

    // Whether the code step is still this same cleared submission: within 5 minutes of its press, unchanged and proven, with
    // the box in the form that was submitted and nothing but an emailed code asked for.
    async function codeReady() {
      if (Date.now() - sentAt >= 5 * 60000 || await same()) return false;
      if (!(await matched(job() || {id: autoJob}, tab, live.scan.url).catch(() => null))?.form) return false;
      const box = (await chrome.scripting.executeScript({target, world: 'MAIN', func: () => globalThis.studioCode?.()}).catch(() => []))[0]?.result;
      return !!box?.found && !box.notEmail;
    }
  } catch (e) {
    const [outcome, code] = cutOff();
    if (!e.runCode) runDetail = (await chrome.tabs.get(runTab).catch(() => null)) ? 'internal_error' : 'tab_lost';
    await report(outcome, `Stopped: ${e.message}`, dispatchId || checking ? code : e.runCode || 'interrupted');
  } finally { setTimeout(() => window.close(), 3000); }
}

// Capture hiring posts (phase 21): the posts shown on the LinkedIn or X page you have open go to Studio. Only that
// page is read (posts.js), only when you press the button; X asks for the site permission once.
async function capturePosts() {
  const tab = await activeTab();
  if (!/^https:\/\/(www\.)?(linkedin|x|twitter)\.com\//.test(tab?.url || '')) return say('Open a LinkedIn or X search for posts (Studio → Jobs → Hiring posts has the links), scroll, then press Capture.');
  if (!(await sitePermission(tab.url))) return;
  await chrome.scripting.executeScript({target: {tabId: tab.id}, files: ['posts.js']});
  const [{result}] = await chrome.scripting.executeScript({target: {tabId: tab.id}, func: () => globalThis.studioCapturePosts()});
  if (!result?.site) return say(result?.error || 'Nothing to capture here.');
  const d = await api('/posts/capture', {site: result.site, url: result.url, posts: result.posts});
  say(`${d.added} new hiring post(s) saved, ${d.seen} already in Studio. See Jobs → Hiring posts.`);
}
$('captureposts').onclick = () => capturePosts().catch(e => say(`Capture: ${e.message}`));

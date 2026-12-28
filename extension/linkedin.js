// The "Studio draft" button inside LinkedIn's own message boxes (a profile's Message or Connect → Add a note, an InMail,
// a message window opened from search). One click: the dashboard picks the job, who they are to you and the format from
// what the window and their profile show, and the draft goes into the box with their first name. If LinkedIn refuses
// the text, it is copied and you press ⌘V. When you press Send, it is recorded for that job. It never presses Send.
// Also: focus any message box and press Alt+Shift+D (chrome://extensions/shortcuts).
(() => {
  // After the extension is reloaded, the copy already in this tab loses its link to it: a new copy (injected by the side
  // panel or a tab reload) takes over and replaces its buttons.
  const alive = () => { try { return !!chrome.runtime?.id; } catch { return false; } };
  if (window.__studioAlive?.()) return;
  window.__studioAlive = alive;
  const api = (path, body) => { if (!alive()) return Promise.reject(new Error('Studio was updated: reload this LinkedIn tab.'));
    return chrome.runtime.sendMessage({studioApi: path, body}).then(r => { if (!r || r.error) throw new Error(r?.error || 'The dashboard is not running (npm run up).'); return r; }); };
  const deep = (sel, root = document) => { const out = [...root.querySelectorAll(sel)]; for (const e of root.querySelectorAll('*')) if (e.shadowRoot) out.push(...deep(sel, e.shadowRoot)); return out; };
  deep('[data-studio]').forEach(b => b.remove()); deep('[data-studio-box]').forEach(b => b.removeAttribute('data-studio-box'));
  const vis = e => !!e && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
  const label = e => [e.getAttribute('aria-label'), e.getAttribute('placeholder'), e.getAttribute('aria-placeholder'), e.id, e.getAttribute('name'), typeof e.className === 'string' ? e.className : ''].join(' ').toLowerCase();
  const DIALOG = 'dialog, [role="dialog"], .msg-overlay-conversation-bubble, .artdeco-modal';
  const WIN = `${DIALOG}, .msg-form, form, aside`;
  // closest() stops at a shadow boundary, even when the editor belongs to the dialog around its host.
  const closest = (el, selector) => {
    for (let at = el; at; at = at.getRootNode().host) { const hit = at.closest(selector); if (hit) return hit; }
    return null;
  };
  // The whole message window (its header has the name, the subject sits outside the box's form), else the nearest form.
  const windowOf = box => closest(box, DIALOG) || closest(box, WIN) || box.getRootNode().host?.parentElement || document.body;
  const isBox = e => vis(e) && !/search|comment|post|share|subject|reply to/.test(label(e)) &&
    (/message|note|msg-form/.test(label(e)) || !!closest(e, DIALOG));
  const subjectOf = win => deep('input[name="subject"], input[placeholder*="Subject" i]', win).find(vis);
  const boxKind = (box, win) => box.id === 'custom-message' || /note|invitation/.test(label(box)) || /add a note|invitation/i.test((win.innerText || '').slice(0, 400)) ? 'note' : subjectOf(win) ? 'inmail' : 'message';
  const text = e => (e?.innerText || '').trim();
  const NAME = /^[A-Z][\p{L}'.-]*( [\p{L}'.()-]+){1,4}$/u;
  // LinkedIn labels that look like names ("Status is reachable", "Active now", "Visit my website").
  const NOT_NAME = /\b(status|reachable|active|online|offline|mobile|premium|website|message|note|invitation|send|write|view|visit|profile|connect|follow)\b/i;
  const isName = s => NAME.test(s) && !NOT_NAME.test(s);
  // The Connect pop-up doesn't show who it's for: the Connect button you pressed does ("Invite Akshada Patil to connect"),
  // on their search card or profile.
  let lastInvite = null;
  document.addEventListener('click', e => {
    const b = e.composedPath().find(el => el.matches?.('button, a'));
    const m = /^Invite (.+?) to connect/i.exec(b?.getAttribute('aria-label') || '');
    if (!m) return;
    // Their profile link is the nearest one showing their name (LinkedIn's cards aren't always list items; the first
    // link on the page was someone else's). Their card: the largest block around it holding no other profile.
    const name = m[1].trim(), slug = h => h.split('?')[0].replace(/\/$/, '');
    let up = b, own = null;
    while ((up = up.parentElement || up.getRootNode().host) && !own) own = deep('a[href*="/in/"]', up).find(a => text(a).includes(name)) || null;
    let card = own; for (let c = own && (own.parentElement || own.getRootNode().host); c && c !== document.body; c = c.parentElement || c.getRootNode().host) {
      if (new Set(deep('a[href*="/in/"]', c).map(a => slug(a.href))).size > 1) break; card = c;
    }
    const link = own?.href || (/^\/in\//.test(location.pathname) ? location.href : '');
    const profileText = text(card) || (card?.shadowRoot ? [...card.shadowRoot.children].map(text).join('\n') : '');
    lastInvite = {name, profileUrl: link ? link.split('?')[0] : '', profileText: profileText.slice(0, 4000), pageUrl: location.href, at: Date.now()};
  }, true);
  // A connection request without a note still counts toward LinkedIn's weekly limit: counted when you press it.
  document.addEventListener('click', e => {
    const b = e.target.closest?.('button'); if (!b) return;
    if (/^send without a note$/i.test(text(b)) || /^send without a note$/i.test(b.getAttribute('aria-label') || '')) void api('/outreach/linkedin-invite', {}).catch(() => {});
  }, true);

  // Their headline from a card's or profile's text, when LinkedIn's headline class isn't there (its newer layout): the
  // first line after their name that isn't a degree, pronouns, a count or a button.
  const headlineFrom = (block, name) => {
    const junk = l => /^(•|·|\d(st|nd|rd|th)\+?$|\(?(he|she|they)\s*\/|connect$|message$|follow$|pending$|view .* profile|status is|.*mutual connection|.*\b\d[\d,+]* (connections|followers)$|.*degree connection)/i.test(l);
    const lines = String(block || '').split('\n').map(l => l.trim().replace(/\s+(Connect|Message|Follow|Pending)$/, '')).filter(Boolean);
    const at = lines.findIndex(l => name && l.startsWith(name));
    return (lines.slice(at + 1).find(l => l.length > 3 && !junk(l) && !(name && l.startsWith(name))) || '').slice(0, 600);
  };
  // Who the window is to, and what their headline and profile show (this profile page, or their card on a search page).
  // The side panel's composer reads it through studioLinkedInPerson (same extension world), so both see the same person.
  globalThis.studioLinkedInPerson = win => person(win);
  const enteredNames = new WeakMap();
  const personContext = () => `${location.href}|${lastInvite?.at || ''}`;
  function person(win) {
    const onProfile = /^\/in\//.test(location.pathname);
    const readable = e => vis(e) && !closest(e, '[data-studio]');
    const nameEl = deep('a[href*="/in/"], .artdeco-entity-lockup__title, h2, h3', win).find(e => readable(e) && isName(text(e).split('•')[0].trim()));
    const invite = lastInvite && lastInvite.pageUrl === location.href && Date.now() - lastInvite.at < 5 * 60000 &&
      (!onProfile || /add a note|invitation/i.test(text(win))) ? lastInvite : null;
    const entered = enteredNames.get(win);
    let name = text(nameEl).split('•')[0].trim() || invite?.name ||
      (onProfile ? text(deep('main h1, h1').find(readable)) : '') ||
      (entered?.context === personContext() ? entered.name : '');
    name = name.split('•')[0].trim();
    const link = (nameEl && closest(nameEl, 'a[href*="/in/"]'))?.href ||
      deep('a[href*="/in/"]', win).find(readable)?.href || invite?.profileUrl || (onProfile ? location.href : '');
    const profileUrl = link ? link.split('?')[0] : '';
    let headline = text(deep('.artdeco-entity-lockup__subtitle', win).find(readable)), profileText = '', company = '', inResults = false;
    if (onProfile) {
      headline ||= text(deep('main .text-body-medium').find(readable));
      profileText = text(document.querySelector('main')).slice(0, 12000);
      company = (/Current company:\s*([^.]+)/i.exec(document.querySelector('[aria-label^="Current company" i]')?.getAttribute('aria-label') || '') || [])[1] || '';
    } else if (invite && !nameEl) { profileText = invite.profileText; inResults = true;
    } else if (profileUrl) {
      const slug = new URL(profileUrl).pathname.replace(/\/$/, '');
      const card = [...document.querySelectorAll(`a[href*="${CSS.escape(slug)}"]`)].find(a => !win.contains(a))?.closest('li');
      profileText = text(card).slice(0, 4000); inResults = !!card;
    }
    headline ||= headlineFrom(onProfile ? text(document.querySelector('main')).slice(0, 1500) : profileText, name);
    company ||= (/\b(?:at|@)\s+([^|,·•]+)/.exec(headline) || [])[1] || '';
    return {name, profileUrl, headline: headline.slice(0, 600), profileText, company: company.trim().slice(0, 200), inResults};
  }

  // Into LinkedIn's box the way a paste goes in; else the old insert command; else onto the clipboard for ⌘V.
  async function insert(box, s) {
    box.focus();
    if (box.tagName === 'TEXTAREA') { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(box, s); box.dispatchEvent(new Event('input', {bubbles: true})); return true; }
    // The box must hold exactly the note: one leftover fragment came first ("Hi AHi Abhinav, …" in an InMail),
    // which a "contains" check passed. Anything else in the box is cleared and the note goes in again.
    const flat = x => x.replace(/\s+/g, ' ').trim(), exact = () => flat(text(box)) === flat(s);
    const selectAll = () => { const r = document.createRange(); r.selectNodeContents(box); const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r); };
    selectAll();
    const dt = new DataTransfer(); dt.setData('text/plain', s);
    box.dispatchEvent(new ClipboardEvent('paste', {clipboardData: dt, bubbles: true, cancelable: true}));
    await new Promise(x => setTimeout(x, 80)); if (exact()) return true;
    selectAll(); document.execCommand('delete'); document.execCommand('insertText', false, s);
    await new Promise(x => setTimeout(x, 80)); if (exact()) return true;
    await navigator.clipboard.writeText(s).catch(() => {});
    return false;
  }

  const css = 'all:initial;box-sizing:border-box;display:flex;gap:8px;align-items:center;position:relative;min-width:0;width:100%;margin:8px 0;font:13px -apple-system,system-ui,sans-serif;color:#555';
  const btnCss = 'all:initial;cursor:pointer;font:600 13px -apple-system,system-ui,sans-serif;color:#0b0c0b;background:#00ff81;border-radius:999px;padding:5px 13px';
  const linkCss = 'all:initial;cursor:pointer;font:13px -apple-system,system-ui,sans-serif;color:#0b0c0b;text-decoration:underline';

  async function draft(box, bar, choice = {}) {
    if (box.__studioDrafting) return;
    box.__studioDrafting = true;
    const button = bar.querySelector('button'); button.disabled = true; bar.setAttribute('aria-busy', 'true');
    try { await loadDraft(box, bar, choice); }
    finally { box.__studioDrafting = false; button.disabled = false; bar.removeAttribute('aria-busy'); }
  }
  async function loadDraft(box, bar, choice) {
    const win = windowOf(box), kind = boxKind(box, win), who = person(win), status = bar.querySelector('[data-s]');
    // Ask before the request, so the template and Personalise both receive the same confirmed name.
    if (!who.name) {
      const name = (prompt("Couldn't read their name. Their name (first and last)?", '') || '').trim();
      if (!name) { status.textContent = 'Needs their name.'; return; }
      enteredNames.set(win, {context: personContext(), name}); who.name = name;
    }
    const recipient = `${who.profileUrl}|${who.name}`;
    if (bar.__studioRecipient !== recipient) {
      bar.__studioJob = ''; bar.querySelector('[data-selected-job]')?.remove(); bar.querySelector('[data-summary]').textContent = '';
    }
    bar.__studioRecipient = recipient;
    const original = box.tagName === 'TEXTAREA' ? box.value : text(box);
    status.textContent = choice.personal ? 'Writing a note for them… (about a minute)' :
      choice.rewrite ? 'Writing this job’s templates…' : 'Loading the saved template…';
    const context = personContext();
    // On a search for people at one company (Studio's links set LinkedIn's Company filter), that company is offered first.
    const q = new URLSearchParams(location.search), searchCompany = q.get('company') || '';
    const remembered = await studioLinkedInJob(who.company || searchCompany);
    const selectedJob = remembered.jobId || bar.__studioJob;
    // Someone from these results: the search's School filter or employer keyword is what they share (cards don't say).
    const shared = who.inResults ? {searchSchool: q.get('schoolFreetext') || q.get('school') || '', searchKeywords: q.get('keywords') || ''} : {};
    delete who.inResults;
    let d;
    const credits = /Use (\d+) of (\d+) InMail credits?/i.exec(win.innerText || '');
    try { d = await api('/outreach/linkedin-draft', {...who, ...shared, box: kind, ...(searchCompany ? {searchCompany} : {}), ...(credits ? {premiumSeen: true} : {}), ...(selectedJob ? {jobId: selectedJob} : {}), ...choice}); }
    catch (e) { status.textContent = e.message; return; }
    const current = person(win);
    if (context !== personContext() || `${current.profileUrl}|${current.name}` !== recipient) {
      status.textContent = 'The recipient changed. Press Studio draft for the person now open.'; return;
    }
    if (!box.isConnected || (box.tagName === 'TEXTAREA' ? box.value : text(box)) !== original) {
      status.textContent = 'The message changed while drafting. Press Studio draft again when ready.';
      return;
    }
    // The drafts that fit them didn't pass the checks: pick another kind, or have the drafts written again.
    if (d.needKind) { status.innerHTML = '';
      const again = Object.assign(document.createElement('a'), {textContent: 'Write again', style: linkCss}); again.onclick = () => void draft(box, bar, {jobId: d.jobId, rewrite: true});
      status.append(`${d.message} `, picker(box, bar, d.jobs, d.kinds, d.jobId), ' ', again); return; }
    if (d.needJob) { status.innerHTML = ''; status.append(`${d.message} `, picker(box, bar, d.jobs, null, bar.__studioJob)); return; }
    // Already written to (replied, twice, or a follow-up isn't due yet): say so; "Draft anyway" is yours to press.
    if (d.stop) { status.innerHTML = ''; status.append(`${d.stop} `);
      const anyway = Object.assign(document.createElement('a'), {textContent: 'Draft anyway', style: linkCss}); anyway.onclick = () => void draft(box, bar, {...choice, force: true}); status.append(anyway, limitsLine(d.limits, kind, credits)); return; }
    let s = d.text;
    s = s.replace(/\{\{FirstName\}\}/g, d.first || who.name.split(/\s+/)[0]);
    if (choice.jobId && choice.jobId !== bar.__studioJob && original && !confirm('Replace the message you have written with a draft for this job?')) {
      status.textContent = 'Your message was kept.'; return;
    }
    const sub = d.subject && subjectOf(win);
    if (sub) { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(sub, d.subject); sub.dispatchEvent(new Event('input', {bubbles: true})); }
    bar.__studioJob = d.jobId;
    bar.querySelector('[data-summary]').textContent = `${d.company} · ${d.title || d.label}`;
    const ok = await insert(box, s);
    status.innerHTML = '';
    const selected = document.createElement('button'); selected.type = 'button'; selected.dataset.selectedJob = '';
    selected.style.cssText = 'all:initial;box-sizing:border-box;display:block;cursor:pointer;font:600 12px system-ui;color:#0b0c0b;white-space:normal;overflow-wrap:anywhere;width:100%;margin-bottom:8px';
    selected.textContent = `${d.company} · ${d.title || ''} (${d.jobWhy || 'you picked it'}) · Change`;
    selected.onclick = () => { status.replaceChildren(picker(box, bar, d.jobs || [], d.kinds || null, d.jobId, d.kind)); };
    status.append(selected);
    status.append(`${ok ? 'Drafted' : 'Copied: press ⌘V in the box'} · ${d.company} · ${d.label} (${d.why}) `);
    // The template is in the box already; this asks the local model for a note written for this one person.
    if (d.personal) status.append(' · written for them');
    else if (d.kind !== 'followup') { if (choice.personal) status.append(' · the note written for them failed a check, so this is the template');
      const own = Object.assign(document.createElement('a'), {textContent: 'personalise', style: linkCss}); status.append(' · ', own);
      own.onclick = () => void draft(box, bar, {...choice, jobId: d.jobId, kind: d.kind, personal: true}); }
    status.append(limitsLine(d.limits, kind, credits));
    if (d.postingUrl) {
      const url = new URL(d.postingUrl, location.href);
      if (url.protocol === 'https:' || url.protocol === 'http:') {
        const posting = Object.assign(document.createElement('a'), {
          href: url.href, textContent: 'Verify job posting', target: '_blank', rel: 'noopener noreferrer', style: linkCss,
        });
        status.append(' · ', posting);
      }
    }
    if (d.proof) status.append(Object.assign(document.createElement('div'), {textContent: `Template evidence: ${d.proof}`}));
    const quality = document.createElement('div');
    quality.setAttribute('aria-live', 'polite');
    const checkDraft = (value) => {
      const duplicate = /^hi [^,\n]{0,45}hi\s/i.test(value);
      const stale = d.applied && /\b(?:I(?:'m|’m| am) applying|putting my application together)\b/i.test(value);
      quality.textContent = duplicate ? 'Check the repeated greeting.' : stale ? 'Studio recorded an application. Check how the message describes it.' : '';
    };
    status.append(quality);
    checkDraft(s);
    if (bar.__studioDraftCheck) box.removeEventListener('input', bar.__studioDraftCheck);
    bar.__studioDraftCheck = () => checkDraft(box.tagName === 'TEXTAREA' ? box.value : text(box));
    box.addEventListener('input', bar.__studioDraftCheck);
    for (const w of d.warnings || []) status.append(Object.assign(document.createElement('div'), {textContent: `⚠ ${w}`, style: 'all:initial;display:block;font:12px -apple-system,system-ui,sans-serif;color:#915907'}));
    watchSend(box, win, {...d, who, box: kind, draft: s});
  }
  // What's left of LinkedIn's limits, as counted from what you sent through Studio, plus this InMail's credits.
  function limitsLine(l, kind, credits) {
    const el = document.createElement('div'); el.style.cssText = 'all:initial;display:block;font:12px -apple-system,system-ui,sans-serif;color:#666';
    if (!l) return el;
    const parts = [];
    if (kind === 'note') parts.push(l.notesLimit === null ? 'Notes: no monthly limit (Premium)' : `Notes: ${Math.max(0, l.notesLimit - l.notesUsed)} of ${l.notesLimit} left this month`, `Requests this week: ${l.invitesUsed} of ~${l.invitesLimit}`);
    if (credits) parts.push(`InMail: this uses ${credits[1]} of your ${credits[2]} credits`);
    el.textContent = parts.join(' · '); return el;
  }
  // Pick the job (and, once there are drafts, who they are to you), then draft again.
  function picker(box, bar, jobs, kinds, jobId, kind) {
    // Keep the relationship control compact; the job chooser wraps long role names.
    const selCss = 'all:initial;font:12px -apple-system,system-ui,sans-serif;border:1px solid #c9cdca;border-radius:10px;padding:3px 8px;margin:0 4px 0 0;max-width:170px;background:#fff;color:#000';
    const wrap = document.createElement('span'), opt = (v, t) => Object.assign(document.createElement('option'), {value: v, textContent: t});
    const pickJob = studioJobPicker({jobs, value: jobId || '', suggested: jobs.filter(j => j.reason).map(j => j.jobId)});
    const pickKind = kinds && Object.assign(document.createElement('select'), {style: selCss}); kinds?.forEach(k => pickKind.append(opt(k.kind, k.label))); if (kind && pickKind) pickKind.value = kind;
    const go = Object.assign(document.createElement('button'), {textContent: 'Draft message', style: btnCss, type: 'button'});
    go.disabled = !pickJob.value; pickJob.onchange = () => {
      go.disabled = !pickJob.value;
      const job = jobs.find(j => j.jobId === pickJob.value);
      if (job) void studioLinkedInJob(job.company, job.jobId);
    };
    go.onclick = e => { e.preventDefault(); void draft(box, bar, {jobId: pickJob.value, ...(pickKind && pickJob.value === jobId ? {kind: pickKind.value} : {})}); };
    const label = document.createElement('label'); label.textContent = 'Relationship '; if (pickKind) label.append(pickKind);
    wrap.style.cssText = 'display:block;width:100%';
    wrap.append(pickJob, ...(pickKind ? [label] : []), go); return wrap;
  }

  // You press Send (or Enter): once the box empties or the window closes, it was sent. Recorded once per draft.
  function watchSend(box, win, d) {
    if (win.__studioWatch) win.removeEventListener('click', win.__studioWatch, true);
    let done = false;
    const content = () => box.tagName === 'TEXTAREA' ? box.value.trim() : text(box);
    // The text as you sent it (your edits included), read the moment you press Send.
    const check = () => { const sentText = content(); if (!sentText) return; setTimeout(async () => {
      if (done || (box.isConnected && content())) return;
      done = true;
      try { await api('/outreach/linkedin-sent', {jobId: d.jobId, name: d.who.name, profileUrl: d.who.profileUrl || '', headline: d.who.headline || '', kind: d.kind, box: d.box, text: sentText, ...(d.wording ? {wording: d.wording, draft: d.draft} : {})}); }
      catch (e) { alert(`Studio couldn't record this message: ${e.message}`); return; }
      const note = document.createElement('div'); note.style.cssText = 'all:initial;position:fixed;bottom:16px;left:16px;z-index:99999;background:#0b0c0b;color:#f5f7f6;font:13px -apple-system,system-ui,sans-serif;padding:12px 16px;border-radius:18px';
      note.textContent = `Studio recorded: you messaged ${d.who.name || 'them'} about ${d.company}. A follow-up reminder is in Today in 5 business days.`; document.body.append(note); setTimeout(() => note.remove(), 6000);
    }, 1500); };
    // Only a button that says Send (text, label or title): in HTML every button without a type is a submit button,
    // LinkedIn's close × included, and closing the window was being recorded as sent.
    win.__studioWatch = e => { const b = e.target.closest?.('button'); if (b && /^send\b(?! without)/i.test([text(b), b.getAttribute('aria-label'), b.title].filter(Boolean).join(' ').trim())) check(); };
    win.addEventListener('click', win.__studioWatch, true);
    if (box.__studioEnter) box.removeEventListener('keydown', box.__studioEnter);
    box.__studioEnter = e => { if (e.key === 'Enter' && !e.shiftKey) check(); }; box.addEventListener('keydown', box.__studioEnter);
  }

  // Put the toolbar outside the field's border, including when the field is inside a web component.
  function editorBlock(box) {
    let block = box;
    const win = windowOf(box), parentOf = e => e.parentElement || e.getRootNode().host;
    for (let p = parentOf(box); p && p !== win; p = parentOf(p)) {
      const other = deep('textarea, [contenteditable], input:not([type="hidden"]), select, h1, h2, h3, button', p)
        .some(e => e !== box && !box.contains(e) && vis(e) &&
          (e.tagName !== 'BUTTON' || /^(send|cancel|close)\b/i.test(text(e))));
      if (other) break;
      const style = getComputedStyle(p);
      if (p.isContentEditable || [style.borderTopWidth, style.borderBottomWidth].some(w => parseFloat(w) > 0)) block = p;
    }
    return block;
  }
  let barCount = 0;
  function addBar(box) {
    if (box.__studioBar?.isConnected) return; box.setAttribute('data-studio-box', '');
    const bar = document.createElement('div'); bar.style.cssText = css; bar.dataset.studio = '1';
    bar.setAttribute('role', 'group'); bar.setAttribute('aria-label', 'Studio draft controls');
    const b = Object.assign(document.createElement('button'), {textContent: '✦ Studio draft', style: btnCss, type: 'button', title: 'Studio picks the job and draft for this person and puts it here. You press Send.'});
    b.style.flexShrink = '0';
    const summary = document.createElement('span'); summary.dataset.summary = '';
    summary.style.cssText = 'all:initial;display:block;flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font:12px system-ui;color:#555';
    const details = Object.assign(document.createElement('button'), {textContent: 'Details', type: 'button'});
    details.style.cssText = `${linkCss};flex-shrink:0;padding:5px`; details.hidden = true;
    const s = document.createElement('div'); s.dataset.s = '';
    s.id = `studio-draft-details-${++barCount}`; details.setAttribute('aria-controls', s.id); details.setAttribute('aria-expanded', 'false');
    s.style.cssText = 'all:initial;box-sizing:border-box;display:none;left:0;right:0;z-index:2147483000;overflow:auto;background:#fff;border:1px solid #e4e6e4;border-radius:16px;box-shadow:0 4px 14px rgba(0,0,0,.16);padding:14px 34px 14px 16px;font:12px -apple-system,system-ui,sans-serif;color:#333;line-height:1.45';
    const x = Object.assign(document.createElement('button'), {textContent: '×', type: 'button', title: 'Hide details'});
    x.setAttribute('aria-label', 'Hide Studio details');
    x.style.cssText = 'all:initial;cursor:pointer;position:absolute;top:4px;right:10px;font:18px system-ui;color:#555';
    const hide = () => { s.style.display = 'none'; details.setAttribute('aria-expanded', 'false'); };
    const place = () => {
      if (s.style.display === 'none') return;
      let top = 8;
      for (let p = bar.parentElement; p; p = p.parentElement || p.getRootNode().host) {
        if (/(auto|scroll|hidden|clip)/.test(getComputedStyle(p).overflowY)) top = Math.max(top, p.getBoundingClientRect().top + 8);
      }
      const room = bar.getBoundingClientRect().top - top - 8, above = room >= 140;
      // With little room above, use normal flow in the dialog's scroll area instead of covering the note or Send.
      s.style.position = above ? 'absolute' : 'relative'; s.style.bottom = above ? 'calc(100% + 6px)' : 'auto';
      s.style.maxHeight = `${above ? Math.min(280, room) : Math.min(180, innerHeight * .3)}px`;
      s.style.width = '100%'; s.style.flexBasis = '100%';
      bar.style.flexWrap = above ? 'nowrap' : 'wrap';
    };
    const show = () => {
      const has = [...s.childNodes].some(n => n !== x); details.hidden = !has;
      if (!has) return hide();
      s.style.display = 'block'; details.setAttribute('aria-expanded', 'true');
      if (x.parentNode !== s) s.append(x); place();
    };
    new MutationObserver(show).observe(s, {childList: true, characterData: true, subtree: true});
    x.onclick = e => { e.preventDefault(); e.stopPropagation(); hide(); };
    details.onclick = e => { e.preventDefault(); e.stopPropagation(); s.style.display === 'none' ? show() : hide(); };
    // Collapse after the click: removing an in-flow panel on pointerdown can move Send before the click lands.
    document.addEventListener('click', e => { if (!e.composedPath().includes(bar)) hide(); }, true);
    box.addEventListener('focus', hide);
    bar.addEventListener('keydown', e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); hide(); details.focus(); } });
    b.onclick = e => { e.preventDefault(); e.stopPropagation(); draft(box, bar).catch(err => { s.textContent = err.message; console.error(err); }); };
    bar.append(b, summary, details, s); editorBlock(box).before(bar);
    box.__studioBar = bar; bar.__studioPlace = place;
  }
  // LinkedIn's message window can live inside a shadow root, whose changes the page's observer never sees: every shadow
  // root found is watched too, and a light scan every 2 seconds catches anything else.
  let t; const watched = new WeakSet(), later = () => { clearTimeout(t); t = setTimeout(scan, 300); };
  const observe = root => { if (watched.has(root)) return; watched.add(root); new MutationObserver(later).observe(root, {childList: true, subtree: true}); };
  const hosts = (root = document, out = []) => { for (const e of root.querySelectorAll('*')) if (e.shadowRoot) { out.push(e.shadowRoot); hosts(e.shadowRoot, out); } return out; };
  // The conversation you have open (the messaging page or a chat window): every message on screen, yours and theirs,
  // goes to Studio when it changes, so the record matches what was really said: replies, your edits before sending,
  // a follow-up you sent by hand. Studio uses it only for someone it recorded you messaging. Reads only the thread on
  // screen; never opens or scrolls another one. LinkedIn marks the other person's messages "--other".
  const reported = new Set();
  function replies() {
    for (const list of deep('.msg-s-message-list, .msg-s-message-list-content')) {
      const messages = [...list.querySelectorAll('.msg-s-event-listitem')].map(i => ({from: i.matches('.msg-s-event-listitem--other') ? 'them' : 'me',
        text: text(i.querySelector('.msg-s-event-listitem__body') || i).slice(0, 8000)})).filter(m => m.text).slice(-60);
      if (!messages.length) continue;
      const win = list.closest('.msg-overlay-conversation-bubble, .msg-convo-wrapper, .msg-thread, main') || document.body;
      const link = win.querySelector('a[href*="/in/"]');
      const name = [text(win.querySelector('.msg-entity-lockup__entity-title, .msg-overlay-bubble-header__title, .msg-s-message-group__name')), text(link)].find(isName) || '';
      const key = `${link?.href || name}|${messages.length}|${messages.at(-1).text.slice(0, 200)}`;
      if (!name || reported.has(key)) continue; reported.add(key);
      void api('/outreach/linkedin-thread', {name, profileUrl: link ? link.href.split('?')[0] : '', messages}).then(r => {
        const said = [r.replies && `${r.replies === 1 ? 'a reply' : `${r.replies} replies`} from ${r.name}`, r.sent && `${r.sent === 1 ? 'a message' : `${r.sent} messages`} you sent by hand`, r.corrected && 'the text you actually sent'].filter(Boolean);
        if (!r.known || !said.length) return;
        const note = document.createElement('div'); note.style.cssText = 'all:initial;position:fixed;bottom:16px;left:16px;z-index:99999;background:#0b0c0b;color:#f5f7f6;font:13px -apple-system,system-ui,sans-serif;padding:12px 16px;border-radius:18px';
        note.textContent = `Studio recorded ${said.join(', ')}${r.company ? ` (${r.company})` : ''}.${r.replies || r.sent ? ' Their follow-up reminder is off.' : ''}`; document.body.append(note); setTimeout(() => note.remove(), 6000);
      }).catch(() => reported.delete(key));
    }
  }
  // The job you have open (owner: track submissions without "I submitted" clicks): when LinkedIn shows you
  // applied to it ("Your application was sent to …", "Applied 5 minutes ago"), Studio records that job as submitted.
  // Only the job on screen, by the id in this page's address; the job cards of a search list are never read.
  const appliedSent = new Set();
  function applied() {
    const id = /\/jobs\/view\/(?:[^/?]*-)?(\d+)/.exec(location.pathname)?.[1] || new URLSearchParams(location.search).get('currentJobId');
    if (!id || appliedSent.has(id)) return;
    const pane = document.querySelector('.jobs-search__job-details, .jobs-details, .job-view-layout, .scaffold-layout__detail') || (/\/jobs\/view\//.test(location.pathname) ? document.querySelector('main') : null);
    const said = [text(pane).slice(0, 4000), ...deep('[role="dialog"], .artdeco-modal').map(text)].join('\n');
    const m = /your application was sent to [^\n]{1,120}|\bapplied (?:\d+|an?) (?:second|minute|hour|day|week|month)s? ago\b|\bapplication submitted\b/i.exec(said);
    if (!m) return;
    appliedSent.add(id);
    void api('/extension/linkedin-applied', {linkedinJobId: id, text: m[0].slice(0, 300)}).then(r => {
      if (!r.recorded) return;
      const note = document.createElement('div'); note.style.cssText = 'all:initial;position:fixed;bottom:16px;left:16px;z-index:99999;background:#0b0c0b;color:#f5f7f6;font:13px -apple-system,system-ui,sans-serif;padding:12px 16px;border-radius:18px';
      note.textContent = `Studio recorded your application: ${r.company} · ${r.title}.`; document.body.append(note); setTimeout(() => note.remove(), 6000);
    }).catch(() => appliedSent.delete(id));
  }
  let last = {boxes: 0, bars: 0, shadows: 0};
  function scan() {
    replies(); applied();
    if (!alive()) { clearInterval(every); return; }
    const roots = hosts(); roots.forEach(observe);
    const all = deep('textarea, [contenteditable="true"], [contenteditable=""], [contenteditable="plaintext-only"], [role="textbox"]'), boxes = all.filter(isBox);
    boxes.forEach(box => { addBar(box); box.__studioBar.__studioPlace(); });
    last = {boxes: all.length, visible: all.filter(vis).length, matched: boxes.length, shadows: roots.length,
      frames: deep('iframe').filter(vis).length,
      labels: all.filter(vis).slice(0, 4).map(e => `${e.tagName.toLowerCase()} "${label(e).trim().slice(0, 50)}"`)};
  }
  const every = setInterval(scan, 2000); observe(document.documentElement); scan();
  // Alt+Shift+D: the box you're typing in, wherever it is.
  chrome.runtime.onMessage.addListener((m, _s, reply) => {
    if (m?.studioPing) { scan(); reply(last); return; }
    if (!m?.studioDraftFocused) return;
    let a = document.activeElement; while (a?.shadowRoot?.activeElement) a = a.shadowRoot.activeElement;
    if (!a || !(a.tagName === 'TEXTAREA' || a.isContentEditable) || !isBox(a)) { alert('Click into the LinkedIn message box first, then press Alt+Shift+D.'); return; }
    addBar(a); const bar = a.__studioBar;
    if (bar?.matches('[data-studio]')) void draft(a, bar);
  });
})();

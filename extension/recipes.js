// Recipe book, page side. Runs planned steps from the dashboard
// (apps/server/src/recipes.ts expandRecipe): values already resolved from your profile, loops already unrolled. Page
// text never decides an action: it is read only to find each target and to check each step worked. Every press goes
// through the filler's guard (studioKit.press), so Submit and the like are refused. A target that is missing or
// matches more than one element stops the run with what was expected and what was seen. A field that already has a
// value is kept. Needs extension/filler.js injected first (studioKit).
(() => {
const kit = globalThis.studioKit;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const norm = t => String(t ?? '').toLowerCase().replace(/[  -​]/g, ' ').replace(/[^a-z0-9+ ]+/g, ' ').replace(/\s+/g, ' ').trim();
const until = async (f, ms = 3000) => { for (let t = 0; t < ms; t += 100) { const v = f(); if (v) return v; await sleep(100); } return f(); };

// ---- Which recipe fits this page: its host, its marker elements, and the step the page says it's on.
// Workday's active step holds "current step 2 of 4" and the step's name as its last labelled child.
const activeStep = () => { const a = document.querySelector('[data-automation-id="progressBarActiveStep"]'); return a ? a.textContent.replace(/current step \d+ of \d+/i, '').replace(/\s+/g, ' ').trim() : ''; }
const pageStep = () => activeStep()
  || [...document.querySelectorAll('h1, h2')].map(h => h.innerText.trim()).find(Boolean) || '';
const recognise = matchers => {
  const step = norm(pageStep());
  return matchers.filter(m => new RegExp(m.host, 'i').test(location.hostname) && (m.has || []).every(sel => document.querySelector(sel)) && (!m.step || step.includes(norm(m.step))))
    .map(m => ({id: m.id, version: m.version, step: pageStep()}));
};

// ---- Finding a target. Section: the area under a heading with that text (up to the next section's heading).
const HEADINGS = 'h1, h2, h3, h4, h5, legend, [role="heading"]';
const levelOf = h => /^H(\d)$/.exec(h.tagName)?.[1] * 1 || Number(h.getAttribute('aria-level')) || (h.tagName === 'LEGEND' ? 6 : 3);
// Entries inside a section have their own smaller headings ("Work Experience 1"), so a section ends only at another
// heading of the same or a higher level.
// A site's own name for the same section: Litera's Workday says "Professional Experience" (the recipe stopped
// at "no Add Work Experience button" and added nothing). The recipe's name first, then these.
const SECTION_ALSO = {'work experience': ['professional experience', 'work history', 'employment history']};
function sectionOf(name) {
  const heads = [...document.querySelectorAll(HEADINGS)].filter(kit.visible);
  const names = [norm(name), ...(SECTION_ALSO[norm(name)] || [])];
  const matches = names.map(n => heads.filter(h => norm(h.innerText) === n)).find(m => m.length) || [];
  if (matches.length !== 1) return null;
  const head = matches[0], lvl = levelOf(head);
  let box = head;
  while (box.parentElement && box.parentElement !== document.body) {
    const p = box.parentElement;
    if (heads.some(h => h !== head && p.contains(h) && !box.contains(h) && levelOf(h) <= lvl)) break;
    box = p;
  }
  return box;
}
const labelText = el => norm(kit.label(el) || el.getAttribute('aria-label') || '');
function candidates(t) {
  const scope = t.section ? sectionOf(t.section) : document;
  if (!scope) return {scope: null, els: []};
  let els;
  if (t.id) els = [...scope.querySelectorAll(`[data-automation-id="${CSS.escape(t.id)}"]`)];
  // Workday puts the field name in the element id too (workExperience-4--jobTitle, education-4--fieldOfStudy).
  else if (t.idContains) { const k = t.idContains.toLowerCase(); els = [...scope.querySelectorAll('[data-automation-id], [id]')].filter(e => (e.getAttribute('data-automation-id') || '').toLowerCase().includes(k) || (e.id || '').toLowerCase().includes(k)); els = els.filter(e => !els.some(o => o !== e && e.contains(o))); }
  else if (t.label) els = [...scope.querySelectorAll('input, textarea, select, button[aria-haspopup], [role="combobox"]')].filter(el => labelText(el) === norm(t.label));
  else els = [];
  // A Workday id often sits on a wrapper: use the control inside it.
  // A Workday id often sits on a wrapper: use the control inside it. Only controls count (a label's id names the field too).
  const CONTROL = 'input:not([type=hidden]), textarea, select, button, [role="combobox"]';
  // Workday hides the real checkbox and draws its own: a checkbox / radio counts when its field is visible (a trap field
  // is hidden entirely, field and all, so it still doesn't).
  // The same for Workday's date spin buttons: the "MM" / "YYYY" you see is a display; the input on top is invisible.
  const drawn = el => /^(checkbox|radio)$/.test(el.type) || el.getAttribute('role') === 'spinbutton';
  const seen = el => kit.visible(el) || (drawn(el) && kit.visible(el.closest('[data-automation-id="dateInputWrapper"]') || el.closest('[data-automation-id^="formField"]') || el.parentElement));
  els = [...new Set(els.map(el => el.matches(CONTROL) ? el : el.querySelector(CONTROL)).filter(Boolean))].filter(seen);
  return {scope, els};
}
function locate(t) {
  const {scope, els} = candidates(t);
  if (!scope) return {error: `no "${t.section}" section on the page`};
  if (!els.length) return {error: `no ${t.id || t.idContains || t.label} ${t.section ? `in "${t.section}"` : 'on the page'}`};
  if (t.entry === 'last') return {el: els.at(-1), count: els.length};
  if (Number.isInteger(t.entry)) return els[t.entry] ? {el: els[t.entry], count: els.length} : {error: `entry ${t.entry + 1} of ${t.id || t.label} isn't there (${els.length} found)`};
  if (els.length > 1) return {error: `${els.length} matches for ${t.id || t.idContains || t.label}: ambiguous, so nothing is touched`};
  return {el: els[0], count: 1};
}
function buttonIn(t, pattern, alt) {
  const scope = t.section ? sectionOf(t.section) : document;
  // Workday labels its Add buttons "Add Work Experience" for screen readers: a page-wide pattern for when the heading isn't found.
  if (!scope && alt) return buttonIn({}, alt);
  if (!scope) return {error: `no "${t.section}" section on the page`};
  const re = new RegExp(pattern, 'i');
  const bs = [...scope.querySelectorAll('button, [role="button"]')].filter(b => kit.visible(b) && (re.test((b.innerText || '').trim()) || re.test((b.getAttribute('aria-label') || '').trim())));
  if (!bs.length) return {error: `no "${pattern}" button ${t.section ? `in "${t.section}"` : ''}`};
  if (bs.length > 1) return {error: `${bs.length} "${pattern}" buttons ${t.section ? `in "${t.section}"` : ''}: ambiguous, so nothing is pressed`};
  return {el: bs[0]};
}

// An entry counts as blank only if nothing in it is filled (a title-less entry you started isn't blank).
function entryHasValues(keyEl) {
  let box = keyEl.parentElement;
  for (let up = 0; box && up < 6 && !box.querySelector('h4, h5, [role="group"] > h5'); up++) box = box.parentElement;
  return !!box && [...box.querySelectorAll('input:not([type=hidden]):not([type=checkbox]):not([type=radio]), textarea')].some(i => i !== keyEl && i.value.trim())
    || !!box?.querySelector('[data-automation-id="selectedItem"]'); // a pick in a Workday search box is never in the box itself
}

// The Delete button of the entry a field belongs to: the nearest box holding the field and exactly one Delete.
function deleteButtonOf(el) {
  for (let box = el.parentElement, up = 0; box && up < 8; box = box.parentElement, up++) {
    const dels = [...box.querySelectorAll('button, [role="button"]')].filter(b => kit.visible(b) && /^delete$/i.test((b.innerText || b.getAttribute('aria-label') || '').trim()));
    if (dels.length === 1) return dels[0];
    if (dels.length > 1) return null; // reached a box with several entries: not sure which one
  }
  return null;
}

// ---- Primitives. Each sets a value the way a person would (events the page's framework listens to) and reports
// what the page shows afterwards.
const setNative = (el, v) => { const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype; el.focus(); Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, v); el.dispatchEvent(new Event('input', {bubbles: true})); el.dispatchEvent(new Event('change', {bubbles: true})); };
const blur = el => { el.blur(); el.dispatchEvent(new FocusEvent('focusout', {bubbles: true})); };
// Lists: a listbox's options, or Workday's search results (promptOption rows, virtualized rows named by aria-label).
const OPTION = '[role="option"], [data-automation-id="promptOption"], [data-automation-id="menuItem"]';
const optionsOf = l => { const o = [...l.querySelectorAll(OPTION)].filter(x => kit.visible(x) && !x.closest(CHOSEN)); return o.length ? o : [...l.children].filter(c => kit.visible(c) && c.getAttribute('aria-label')); };
const textOf = o => o.innerText?.trim() || o.getAttribute('aria-label') || '';
// A list counts only if it appeared or changed after this step typed: an earlier list left open is someone else's.
const CHOSEN = '[data-automation-id="selectedItemList"]'; // what a search box already holds: a listbox too, never its results
const LISTS = '[role="listbox"], [data-automation-id="activeListContainer"], .ReactVirtualized__Grid__innerScrollContainer';
const listsNow = () => new Map([...document.querySelectorAll(LISTS)].filter(l => kit.visible(l) && !l.closest(CHOSEN)).map(l => [l, l.innerText]));
const freshList = before => [...document.querySelectorAll(LISTS)].find(l => kit.visible(l) && !l.closest(CHOSEN) && (l.querySelector(OPTION) || l.querySelector('[aria-label]')) && before.get(l) !== l.innerText);
const closeList = el => { for (const t of [el, document.activeElement, document.body]) t?.dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true})); };
// The same words. Letters norm drops count too: "Example State University (东北大学)" is another school (Entrust).
const same = (a, b) => norm(a) === norm(b) && String(a).replace(/[^\u0370-\uffff]|[\u2000-\u206f]/g, '') === String(b).replace(/[^\u0370-\uffff]|[\u2000-\u206f]/g, '');
const pick = (opts, value) => opts.find(o => same(textOf(o), value)) || null; // exact options only
const shown = el => (el.tagName === 'BUTTON' ? el.innerText : el.value || kit.pills(el)) || '';

const OPS = {
  async press(s) {
    const b = await until(() => { const x = buttonIn(s.target, s.button, s.alt); return x.error ? null : x; }, 8000) || buttonIn(s.target, s.button, s.alt); if (b.error) return {status: 'stopped', note: b.error};
    const before = s.expect?.more ? candidates(s.expect.more).els.length : 0;
    kit.press(b.el, s.purpose);
    if (s.expect?.more) { const grew = await until(() => candidates(s.expect.more).els.length > before); if (!grew) return {status: 'stopped', note: 'the new entry did not appear'}; }
    return {status: 'done'};
  },
  async text(s, el) {
    if (el.value.trim()) return {status: 'kept', note: el.value === s.value ? undefined : 'already had text; left as is'};
    setNative(el, String(s.value)); blur(el); await sleep(80);
    return norm(el.value) === norm(s.value) ? {status: 'filled'} : {status: 'stopped', note: `the page shows "${el.value}"`};
  },
  async select(s, el) {
    if (el.tagName === 'SELECT') {
      const o = [...el.options].find(o => norm(o.text) === norm(s.value)); if (!o) return {status: 'needs_you', note: `no option "${s.value}"`};
      if (el.value && el.selectedIndex > 0) return {status: 'kept'};
      el.value = o.value; el.dispatchEvent(new Event('change', {bubbles: true})); return {status: 'filled'};
    }
    if (norm(shown(el)) && !/^(select one|select)$/.test(norm(shown(el)))) return {status: 'kept'};
    const before = listsNow(); kit.press(el, 'option');
    const list = await until(() => freshList(before)); if (!list) return {status: 'stopped', note: 'the list did not open'};
    // Your value, then its alternatives ("Master of Science", then "Master's Degree"), each as an exact option only.
    const tries = s.choices || [s.value], o = tries.map(v => pick(optionsOf(list), v)).find(Boolean);
    const offered = [...new Set(optionsOf(list).map(textOf).filter(t => t && !/^select one$/i.test(t)))].slice(0, 60);
    if (!o) { closeList(el); return {status: 'needs_you', note: `"${s.value}" is not in the site's list${tries.length > 1 ? ` (nor ${tries.length - 1} other name${tries.length > 2 ? 's' : ''} for it)` : ''}`, options: offered}; }
    const chosen = textOf(o); kit.press(o, 'option'); await sleep(150);
    return norm(shown(el)).includes(norm(chosen)) ? {status: 'filled', ...(chosen !== s.value ? {note: `chose "${chosen}"`} : {})} : {status: 'stopped', note: `the page shows "${shown(el)}"`};
  },
  // Type-and-pick (Workday's school, field of study, skills): type, wait for the list, pick the exact option.
  async search(s, el) {
    if (shown(el).trim()) return {status: 'kept'};
    // Workday's search box opens from its container first (multiselectInputContainer); its picks show as pills.
    const box = el.closest('[data-automation-id="multiselectInputContainer"]'), single = el.closest('[data-automation-id="multiSelectContainer"]');
    if (box && box !== el) { kit.press(box, 'option'); await sleep(300); }
    // A plain text box (Workday's schoolName on some sites) shows no list: the typed text is the answer.
    const prompt = !!(box || el.getAttribute('aria-haspopup') || el.getAttribute('role') === 'combobox' || el.dataset.automationId === 'monikerSearchBox' || el.parentElement?.querySelector('[role="listbox"]'));
    const names = s.choices || [s.value], found = l => l && names.map(v => pick(optionsOf(l), v)).find(Boolean), near = [];
    const leave = more => { setNative(el, ''); closeList(el); return {status: 'needs_you', ...more}; };
    let done = null, list = null;
    // One search: its list, or null. Workday chooses a search's only result by itself: one of your names is done; any
    // other isn't your answer, so it is taken out again and offered with the rest, or said when it won't come out.
    const look = async (text, ms) => {
      const before = listsNow(); setNative(el, String(text));
      for (const t of ['keydown', 'keyup']) el.dispatchEvent(new KeyboardEvent(t, {key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true}));
      const l = await until(() => (single && kit.pills(el)) || freshList(before), ms);
      if (!single) return l || null;
      await sleep(300); const has = kit.pills(el); if (!has) return typeof l === 'string' ? null : l || null;
      if (names.some(v => same(has, v))) { done = {status: 'filled', ...(same(has, s.value) ? {} : {note: `chose "${has}"`})}; return null; }
      try { kit.press(single.querySelector('[data-automation-id="DELETE_charm"]'), 'option'); } catch { /* said below */ }
      if (await until(() => !kit.pills(el), 1500)) near.push(has);
      else done = {status: 'needs_you', wrong: true, note: `the site chose "${has}" by itself: change it on the page`};
      return null;
    };
    list = await look(s.value, prompt ? 3000 : 1200); if (done) return done;
    // Not found by its own name: search again by each other name you accept (a field you picked once on another site).
    for (const other of names.slice(1)) {
      if (!prompt || found(list) || (list && await until(() => found(list), 1500))) break;
      list = await look(other, 3000) || list; if (done) return done;
    }
    let o = list && await until(() => found(list), 2500);
    // Not in the list by any name: search by fewer and fewer of its words ("Data Analytics", "Data"), so the choices you
    // are offered are near ones. Before, they were the list's first in the alphabet ("Accounting, Actuarial Science"), and
    // Field of Study was left open on 14 real applications with nothing useful to pick. Never chosen for you.
    if (!o && prompt) {
      const words = String(s.value).split(/\s+/), first = norm(words[0]);
      const add = l => { for (const t of optionsOf(l).map(textOf)) if (norm(t).split(' ').includes(first) && !near.includes(t)) near.push(t); };
      if (list) add(list);
      for (let n = words.length - 1; n > 0 && near.length < 8 && !o; n--) {
        if (/^(and|of|in|the|&)$/i.test(words[n - 1])) continue;
        const l = await look(words.slice(0, n).join(' '), 2000); if (done) return done;
        if (l) { o = found(l); add(l); } // its own name can come late, with the shorter search
      }
      if (!o && near.length) return leave({options: near.slice(0, 60), note: `"${s.value}" is not in the site's list (the nearest: ${near.slice(0, 4).join(', ')})`});
    }
    if (!o && !list) { if (!prompt && norm(el.value) === norm(s.value)) { blur(el); return {status: 'filled'}; } return leave({note: `no suggestions for "${s.value}"`}); }
    if (!o) { const all = [...new Set(optionsOf(list).map(textOf).filter(Boolean))], seen = all.slice(0, 4).join(', '); return leave({options: all.slice(0, 60), note: `"${s.value}" is not in the site's list${seen ? ` (it offers: ${seen})` : ''}`}); }
    if (single) { // what the box holds afterwards decides, never the press
      const want = textOf(o), has = await kit.pickRow(el, o); if (names.some(v => same(has, v))) return {status: 'filled'};
      return has ? {status: 'needs_you', wrong: true, note: `the page shows "${has}"`} : leave({wrong: true, note: `"${want}" is in the list, but the page didn't take the press: choose it there`});
    }
    kit.press(o.querySelector('div, span') && !o.matches(OPTION) ? o.firstElementChild : o, 'option'); await sleep(250);
    return {status: 'filled'};
  },
  async checkbox(s, el) {
    const want = s.value === true;
    if (el.checked === want) return {status: 'kept'};
    kit.press(kit.visible(el) ? el : (el.closest('label') || document.querySelector(`label[for="${CSS.escape(el.id)}"]`) || el), 'option'); await sleep(120);
    if (el.checked !== want) { kit.press(el, 'option'); await sleep(120); }
    return el.checked === want ? {status: 'filled'} : {status: 'stopped', note: 'the box did not change'};
  },
  // Workday dates are separate month / year boxes: type the digits into the one this step names.
  // Workday's dates are spin buttons (Month, Year): the number you see is a separate "…-display" element. On one employer
  // a value set directly was refused and digits sent afterwards landed in the next part ("MM/2001"). So: set it,
  // then type digits only while the cursor is still in this part, check the display after each, and if the date still
  // isn't right leave it to you (never a wrong date). What the widget did is reported, to make this exact later.
  async date(s, el) {
    const want = Number(s.value), digits = String(s.value);
    const disp = () => (el.id && document.getElementById(el.id.replace(/-input$/, '-display'))) || null;
    const now = () => { const t = (disp()?.textContent || el.getAttribute('aria-valuenow') || el.value || '').trim(); return /^\d+$/.test(t) ? Number(t) : NaN; };
    const field = el.closest('[data-automation-id^="formField"]') || el.parentElement;
    const invalid = () => !!field?.querySelector('[aria-invalid="true"]') || /invalid date/i.test(field?.innerText || '');
    const where = () => document.activeElement?.id?.replace(/^.*--/, '') || document.activeElement?.tagName || '';
    const trace = [];
    if (now() === want) return {status: 'kept'};
    if (now() > 0 && !invalid()) return {status: 'kept', note: 'already set; left as is'};
    kit.press(el, 'option'); el.focus();
    setNative(el, digits);
    if (await until(() => now() === want, 600)) return {status: 'filled'};
    trace.push(`set: shows ${disp()?.textContent?.trim() ?? '?'}, cursor ${where()}`);
    el.focus();
    for (const ch of digits) {
      if (document.activeElement !== el) { trace.push(`cursor left at ${where()}`); break; }
      for (const t of ['keydown', 'keypress']) el.dispatchEvent(new KeyboardEvent(t, {key: ch, code: `Digit${ch}`, keyCode: 48 + Number(ch), which: 48 + Number(ch), bubbles: true, cancelable: true}));
      el.dispatchEvent(new KeyboardEvent('keyup', {key: ch, code: `Digit${ch}`, keyCode: 48 + Number(ch), bubbles: true}));
      await sleep(80);
    }
    if (await until(() => now() === want, 800)) return {status: 'filled', note: trace.length ? `typed (${trace.join('; ')})` : undefined};
    trace.push(`keys: shows ${disp()?.textContent?.trim() ?? '?'}, cursor ${where()}`);
    return {status: 'needs_you', note: `type ${s.say?.match(/(From|To)/)?.[0] || 'this'} ${digits} yourself (${trace.join('; ')})`};
  },
  async multiselect(s, el) {
    const done = [], missing = [];
    for (const v of s.values) { const r = await OPS.search({...s, value: v}, el); (r.status === 'filled' ? done : missing).push(v); await sleep(100); }
    return done.length ? {status: missing.length ? 'partial' : 'filled', note: missing.length ? `not in the site's list: ${missing.join(', ')}` : undefined} : {status: 'stopped', note: 'none of your skills are in the site\'s list'};
  },
};

// ---- Run (or dry-run) planned steps. Dry run: find every target that should exist now; nothing is typed or pressed.
// A step after an "Add" can't be found until the entry exists, so the dry run says so instead of failing.
async function run(steps, {dryRun = false} = {}) {
  const results = [];
  let afterAdd = false, leave = null, reuse = null; // reuse: {group, index} of an entry already on the page
  const taken = new Set(); // entries already used by this run (by key field + index), so two entries never share one
  for (const [i, raw] of steps.entries()) {
    // An entry with the same job title / school is already here (an earlier Fill, or you): add nothing, and fill only
    // that entry's empty fields (what's filled is kept).
    const s = reuse && raw.group === reuse.group && raw.target?.entry === 'last' ? {...raw, target: {...raw.target, entry: reuse.index}} : raw;
    const r = {n: i + 1, op: s.op, say: s.say, value: typeof s.value === 'string' ? s.value : undefined, remember: s.remember};
    if (leave && s.group === leave) continue; // an entry left to you: none of its steps run
    if (s.op === 'press' && s.skipIf) {
      const els = candidates(s.skipIf.target).els, keyOf = i => `${s.skipIf.target.idContains || s.skipIf.target.id}#${i}`;
      // An entry is the same job by its title and employer, the same degree by its school and degree (6.4): the same title
      // at another company is another job. What the entry leaves empty can't tell it apart.
      const names = (p, i) => norm(shown(els[i])) === norm(p.value) || studioUnlabeled(shown(els[i]), p.value);
      const others = p => p.also ? candidates(p.also.target).els : [], says = (p, i) => { const all = others(p); return all.length === els.length ? norm(shown(all[i])).replace(/^select one$/, '') : ''; };
      const also = (p, i) => !p.also || !says(p, i) || p.also.values.some(v => norm(v) === says(p, i));
      const mine = steps.filter(x => x !== raw && x.op === 'press' && x.skipIf && JSON.stringify(x.skipIf.target) === JSON.stringify(s.skipIf.target)).map(x => x.skipIf);
      const free = i => !taken.has(keyOf(i)), claimed = i => mine.some(p => names(p, i) && says(p, i) && also(p, i));
      let same = els.findIndex((e, i) => free(i) && names(s.skipIf, i) && also(s.skipIf, i));
      // The same school with its degree in other words (the site's own list) is still yours, unless another entry is it.
      if (same < 0 && !s.skipIf.also?.employer) same = els.findIndex((e, i) => free(i) && names(s.skipIf, i) && !claimed(i));
      // The same employer under another title, and none of your other roles: likely this one, read from your resume. A
      // second one would list the job twice, so it's yours to check.
      const near = same >= 0 || !s.skipIf.also?.employer ? -1 : els.findIndex((e, i) => free(i) && says(s.skipIf, i) && also(s.skipIf, i) && !claimed(i));
      if (near >= 0) { taken.add(keyOf(near)); leave = s.group; reuse = null; results.push({...r, status: 'needs_you', value: undefined, note: `an entry for ${s.skipIf.also.values[0]} is already here with another title, so no second one was added: check it on the page`}); continue; }
      // The same job without its "(Volunteer)" label: it gets the label, never a second entry.
      if (same >= 0 && !dryRun && studioUnlabeled(shown(els[same]), s.skipIf.value)) { setNative(els[same], s.skipIf.value); blur(els[same]); }
      // Some sites open a section with one blank entry (WGU): fill that before adding another.
      const blank = same >= 0 ? -1 : els.findIndex((e, i) => !taken.has(keyOf(i)) && !norm(shown(e)) && !(dryRun ? false : entryHasValues(e)));
      const idx = same >= 0 ? same : blank;
      if (idx >= 0) { taken.add(keyOf(idx)); reuse = {group: s.group, index: idx}; results.push({...r, status: 'skipped', note: same >= 0 ? 'this entry is already on the page; filling its empty fields' : 'using the blank entry already on the page'}); continue; }
    }
    try {
      if (dryRun) {
        if (s.op === 'press') { const b = (!afterAdd && await until(() => { const x = buttonIn(s.target, s.button, s.alt); return x.error ? null : x; }, 8000)) || buttonIn(s.target, s.button, s.alt); Object.assign(r, b.error ? {status: 'stopped', note: b.error} : {status: 'found'}); afterAdd = true; }
        else { const l = locate(s.target); Object.assign(r, l.error ? (afterAdd ? {status: 'after_add'} : s.optional && !/ambiguous/.test(l.error) ? {status: 'skipped', note: 'not on this page'} : {status: 'stopped', note: l.error}) : {status: 'found'}); }
      } else if (s.op === 'press') { Object.assign(r, await OPS.press(s)); if (r.status === 'done' && s.skipIf) taken.add(`${s.skipIf.target.idContains || s.skipIf.target.id}#${candidates(s.skipIf.target).els.length - 1}`); }
      // An optional field this site doesn't have (one employer: no Field of Study) is skipped; a missing required one stops.
      else { const l = locate(s.target); Object.assign(r, l.error ? (s.optional && !/ambiguous/.test(l.error) ? {status: 'skipped', note: 'not on this page'} : {status: 'stopped', note: l.error}) : await OPS[s.op](s, l.el)); if (r.options && l.el?.id) r.elId = l.el.id;
        // A field neither the site nor the recipe requires (Workday's Field of Study) is left empty and said, not a stop.
        if (s.optional && r.status === 'needs_you' && !r.wrong && l.el?.getAttribute('aria-required') !== 'true' && !l.el?.required) Object.assign(r, {may: true, elId: l.el.id}); }
    } catch (e) { Object.assign(r, {status: 'stopped', note: e instanceof kit.Refused ? e.message : `error: ${e.message}`, refused: e instanceof kit.Refused}); }
    results.push(r);
    if (r.status === 'stopped') break;
  }
  const stopped = results.find(r => r.status === 'stopped');
  // Then tidy: an entry left completely blank (WGU opens each section with one; an earlier run may have left one) is
  // removed with its own Delete button, since a blank required entry blocks Save and Continue. Only fully blank
  // entries this run didn't use; an entry with anything in it is never touched.
  if (!dryRun && !stopped) {
    const keys = [...new Map(steps.filter(x => x.op === 'press' && x.skipIf).map(x => [JSON.stringify(x.skipIf.target), x.skipIf.target])).values()];
    for (const key of keys) {
      const keyName = key.idContains || key.id;
      for (let pass = 0; pass < 5; pass++) {
        const els = candidates(key).els, i = els.findIndex((e, n) => !taken.has(`${keyName}#${n}`) && !norm(shown(e)) && !entryHasValues(e));
        if (i < 0) break;
        const del = deleteButtonOf(els[i]);
        if (!del) { results.push({n: results.length + 1, op: 'press', say: `Blank ${keyName} entry`, status: 'needs_you', note: 'a blank entry has no Delete button here; remove it on the page'}); break; }
        try { kit.press(del, 'add'); } catch (e) { results.push({n: results.length + 1, op: 'press', say: `Blank ${keyName} entry`, status: 'needs_you', note: e.message}); break; }
        const gone = await until(() => candidates(key).els.length < els.length, 3000), what = keyName === 'jobTitle' ? 'work experience' : keyName.startsWith('school') ? 'education' : keyName;
        if (!gone) { results.push({n: results.length + 1, op: 'press', say: `Blank ${what} entry`, status: 'needs_you', note: 'pressed its Delete, but it is still there (the site may be asking you to confirm)'}); break; }
        results.push({n: results.length + 1, op: 'press', say: `Removed a blank ${what} entry`, status: 'removed'});
      }
    }
  }
  return {ok: !stopped, dryRun, stopped: stopped || null, results};
}

globalThis.studioRecipe = Object.freeze({recognise, run, activeStep});
})();

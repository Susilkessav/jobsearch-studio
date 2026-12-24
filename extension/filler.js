// Greenhouse application filler. Runs in the page's MAIN world (React internals are only visible there).
// Self-contained on purpose: the extension injects this file, and tests load it into a saved Greenhouse page.
// Rules: only values the side panel approved are used (KB facts, your remembered answers, suggestions you OK'd);
// a field that already has a value is kept (user edits win); anything unknown is reported as "needs you";
// nothing is ever submitted. studioScan() lists the fields so the dashboard can answer them first (step 6).
// Hidden fields are never touched: sites hide spam-trap inputs (a "company website" box on Stripe's newsletter form)
// that a person can't see; filling one marks the submission as a bot. File inputs are exempt: Greenhouse hides the
// real resume input behind its "Attach" button.
// Wrapped so injecting it again (every Fill click) re-runs cleanly: top-level consts would collide on the second run.
(() => {
// ---- The one way this file presses anything. Every click goes through studioPress(el, purpose), and it refuses a
// press that could submit, send or finish something: that is always yours. Purposes:
//   option   a choice inside an open dropdown or date picker (never a submit, so no verb check on the option itself)
//   add      an "Add" / "Add another" / "Remove" entry button
//   account  Workday's own sign-in / create-account / verify buttons, only on Workday's sign-in pages (by element id)
//   start    Workday's job-page "Apply" and "Apply Manually", by element id
// A refusal throws StudioRefused: the run stops and the panel says which button and why (fails safe, never silent).
const STUDIO_IRREVERSIBLE = /\b(submit|send|finish|complete (my |your )?application|confirm|withdraw|pay|purchase|sign and|e-?sign|accept offer|delete (my |your )?(account|application|profile)|apply now)\b/i;
const STUDIO_ACCOUNT_IDS = new Set(['SignInWithEmailButton', 'createAccountLink', 'signInLink', 'createAccountSubmitButton', 'signInSubmitButton', 'createAccountCheckbox', 'verifyButton', 'click_filter']);
const STUDIO_START_IDS = new Set(['adventureButton', 'applyManually']);
const STUDIO_NEXT_IDS = new Set(['bottom-navigation-next-button', 'pageFooterNextButton']);
class StudioRefused extends Error {}
globalThis.StudioRefused = StudioRefused;
globalThis.__studioPresses = globalThis.__studioPresses || [];
// A button's own words. In a web component they sit outside it, in the host, and are shown through a <slot>: SmartRecruiters'
// Next and Submit read as buttons with no name, so Next was never found and the guard couldn't tell a Submit.
const studioText = el => { const own = el.innerText || ''; if (!el.getRootNode?.()?.host) return own;
  const slotted = [...el.querySelectorAll('slot')].flatMap(s => s.assignedNodes()).map(n => n.innerText ?? n.textContent ?? '');
  return [own, ...slotted].map(t => t.trim()).filter(Boolean).join(' '); };
const studioPressText = el => `${studioText(el)} ${el.value || ''} ${el.getAttribute?.('aria-label') || ''} ${el.title || ''}`.replace(/\s+/g, ' ').trim();
// The application's Submit is the button that says so. Its type can't tell: a button with no type is type "submit" too,
// so the bin beside the attached resume was taken for Submit (Clera on Ashby). Used to choose it and to guard it.
const studioSaysSubmit = el => el.matches('button, input[type="submit"]') && /^submit( (my |your )?application)?$/i.test((studioText(el) || el.value || '').replace(/\s+/g, ' ').trim());
const studioPress = (el, purpose, {target} = {}) => {
  if (!el) return false;
  const text = studioPressText(el), id = el.dataset?.automationId || '', workday = /(^|\.)myworkday(jobs|site)?\.com$/.test(location.hostname);
  const control = el.matches('button, input[type="submit"], input[type="button"], input[type="image"], a[href], [role="button"]');
  const submits = el.matches('button, input') && ['submit', 'image'].includes(el.type) && !!el.form;
  const refuse = why => { globalThis.__studioPresses.push({purpose, text, refused: why, at: Date.now()}); throw new StudioRefused(`Refused to press "${text.slice(0, 60) || el.tagName.toLowerCase()}": ${why}. That press is yours.`); };
  const now = Date.now(); if (globalThis.__studioPresses.filter(p => now - p.at < 60000).length > 400) refuse('over 400 presses in a minute (a loop)');
  if (purpose === 'account' || purpose === 'start') {
    const ids = purpose === 'account' ? STUDIO_ACCOUNT_IDS : STUDIO_START_IDS;
    if (!workday) refuse('account and Apply buttons are only pressed on Workday');
    // Workday nests its sign-in box inside the application page (one employer): inside signInContent is the account step.
    if (el.closest('[data-automation-id="applyFlowPage"]') && !el.closest('[data-automation-id="signInContent"]')) refuse('it is on the application itself, not the sign-in page');
    // The verify-code button has no stable id: allowed only inside the sign-in panel, labelled as a step, not the application.
    const verify = purpose === 'account' && el.closest('[data-automation-id="signInContent"], [role="dialog"]') && /^(verify|continue|next|submit)$/i.test(text);
    if (!ids.has(id) && !verify) refuse('not one of the reviewed Workday buttons');
  } else if (purpose === 'open') {
    // Opening the application from a posting page (SmartRecruiters' "I'm interested", a company page's Apply link):
    // only that exact visible wording (its screen-reader label often adds the job title), never inside a form,
    // never anything that sends.
    // "Apply now" is also some sites' final Submit, so it is pressed only while no application form shows on the page.
    if (!STUDIO_OPEN.test(studioWords(el)) || studioClosestDeep(el, 'form') || submits || STUDIO_IRREVERSIBLE.test(text.replace(/\bapply now\b/ig, ''))) refuse('it is not a posting page\'s Apply button');
    if (studioFields().form) refuse('an application form is already on the page, so this may be its Submit');
  } else if (purpose === 'menu') {
    if (el !== studioApplyMenu() || submits || STUDIO_IRREVERSIBLE.test(text)) refuse("it isn't the choice to apply by hand");
    if (studioFields().form) refuse('an application form is already on the page, so this may be its Submit');
  } else if (purpose === 'navigate') {
    // The navigator's choice (docs/AUTO-APPLY-AGENTS.md phase 5): page text chose it, so only a link or button outside any
    // form, while no application form shows, and never one that submits or sends ("Apply now" counts as opening here,
    // as for 'open', only because no form is on the page).
    if (!control || el.closest('form') || submits || STUDIO_IRREVERSIBLE.test(text.replace(/\bapply now\b/ig, ''))) refuse("it isn't a link or button that leads to the application");
    if (studioFields().form) refuse('an application form is already on the page, so this may be its Submit');
  } else if (purpose === 'signup') {
    // Any site's sign-in or sign-up: only while a password or code box shows and no upload does
    // (an upload means an application, whose last button is Submit), and only a button that signs in, creates the
    // account, checks the emailed code, or switches between sign-in and sign-up.
    const words = (studioText(el) || el.value || '').replace(/\s+/g, ' ').trim();
    if (![...document.querySelectorAll('input[type="password"]')].some(studioVisible) && !studioCodeBoxes() && studioEmailFirst()?.button !== el) refuse('no sign-in, sign-up or code box on the page');
    if ([...document.querySelectorAll('input[type="file"]')].some(studioVisible)) refuse('the page has an upload, so it may be an application');
    if (!STUDIO_SIGNUP_WORDS.test(words)) refuse('it is not a sign-in, sign-up or verify button');
  } else if (purpose === 'option') {
    if (control && (submits || STUDIO_IRREVERSIBLE.test(text))) refuse('it looks like a submit button, not a choice');
  } else if (purpose === 'add') {
    if (!/\b(add|add another|remove|delete)\b/i.test(text) || /\b(account|application|profile)\b/i.test(text)) refuse('not an Add / Remove entry button');
    if (submits || STUDIO_IRREVERSIBLE.test(text)) refuse('it looks like a submit button');
  } else if (purpose === 'entry') {
    // Save on one open Experience or Education entry: it keeps that entry on this page and sends nothing.
    if (!studioClosestDeep(el, '[data-test="experience-save"], [data-test="education-save"]') || !/^save\b/i.test(text) || submits || STUDIO_IRREVERSIBLE.test(text)) refuse("it isn't an entry's Save");
  } else if (purpose === 'next') {
    // Workday's Save and Continue between steps, only through studioWorkdayNext (an auto-apply run), never Submit.
    if (!globalThis.__studioNextOk) refuse('moving to the next step is yours unless an auto-apply run asked');
    const only = globalThis.__studioNextOk; globalThis.__studioNextOk = false;
    if (only === 'workday' && !workday) refuse("this isn't Workday");
    if (workday) { if (!STUDIO_NEXT_IDS.has(id) || !/^\s*(save and continue|next|continue)\s*$/i.test(text) || STUDIO_IRREVERSIBLE.test(text)) refuse("it is not Workday's Save and Continue"); }
    // Other sites' multi-page forms: only a Next / Continue while the page says which step of how many it is and
    // this isn't the last one, and no Submit-like button shows (a last page's "Continue" may be its Submit). On a page
    // that numbers nothing, only words that say another step follows (6.1): a bare "Continue" there may be the last one.
    else { const step = studioStepOf(), words = studioWords(el); if (step ? step.at >= step.of : !STUDIO_NEXT_CLEAR.test(words)) refuse("the page doesn't show it is a step before the last");
      if (!(STUDIO_NEXT_CLEAR.test(words) || STUDIO_NEXT.test(words)) || submits || STUDIO_IRREVERSIBLE.test(text)) refuse('it is not a Next button, or pressing it would send the form');
      if (studioSubmitShows(el)) refuse('a Submit-like button is on this page'); }
  } else if (purpose === 'submit') {
    // Only through studioSubmit (an auto-apply run the dashboard granted), and only the form's own submit control.
    if (!globalThis.__studioSubmitOk) refuse('Submit is yours unless an auto-apply run was granted');
    globalThis.__studioSubmitOk = false;
    if (!studioSaysSubmit(el)) refuse('it is not the application form\'s Submit button');
  } else refuse(`unknown purpose "${purpose}"`);
  globalThis.__studioPresses.push({purpose, text, at: now}); if (globalThis.__studioPresses.length > 1000) globalThis.__studioPresses.splice(0, 500);
  // Lever picks a location suggestion on mousedown and ignores the click (retrieveLocations.js).
  if (purpose === 'option' && location.hostname === 'jobs.lever.co') (target || el).dispatchEvent(new MouseEvent('mousedown', {bubbles: true, composed: true}));
  // Recruitee's Apply is a tab that opens on pointer/mouse down (Radix), not on click: press like a mouse does.
  if (purpose === 'open') for (const t of ['pointerdown', 'mousedown']) (target || el).dispatchEvent(new (t[0] === 'p' ? PointerEvent : MouseEvent)(t, {bubbles: true, composed: true, button: 0}));
  (target || el).click();
  return true;
};
// One text normaliser for labels and answers (lower case, letters and digits, single spaces), as the server's norm.
const studioNorm = s => String(s || '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
const studioShown = (box, el = box) => {
  const r = box.getBoundingClientRect(), cs = getComputedStyle(box);
  return cs.display !== 'none' && cs.visibility !== 'hidden' && Number(cs.opacity) > 0.05 && r.width > 2 && r.height > 2 && r.right > 0 && !el.closest('[aria-hidden="true"]');
};
const studioVisible = el => {
  if (el.type === 'file' || ashbyYesNo(el)) return true;
  const box = el.closest('.select__control') || el; // react-select's input is ~2px wide; its control box is what you see
  if (studioShown(box, el)) return true;
  // A radio or checkbox drawn by the site (Ashby since Dec 2026: the real input at opacity 0 over a drawn circle; one employer's
  // work-authorization and sponsorship questions were never read) is seen through its small control box or its own
  // label. Never one hidden outright, and never through a large container (a trap field inside a visible form). Only on
  // Ashby: Workday draws its checkboxes the same way and its recipe handles them itself (counting them broke it).
  if (!isAshby || (el.type !== 'radio' && el.type !== 'checkbox')) return false;
  const cs = getComputedStyle(el); if (cs.display === 'none' || cs.visibility === 'hidden' || el.closest('[aria-hidden="true"]')) return false;
  const holder = el.parentElement, hr = holder?.getBoundingClientRect();
  const label = el.id ? (el.getRootNode?.() || document).querySelector?.(`label[for="${CSS.escape(el.id)}"]`) : el.closest('label');
  return !!(holder && hr.width <= 60 && hr.height <= 60 && studioShown(holder, el)) || !!(label && studioShown(label, el));
};
// Every match under root, including inside open shadow roots: sites built from web components (SmartRecruiters' spl-*
// fields, careers-page.com's form) keep their inputs there, where querySelectorAll doesn't look.
const studioDeep = (root, sel) => {
  const out = [], walk = r => { for (const el of r.querySelectorAll('*')) { if (el.matches(sel)) out.push(el); if (el.shadowRoot) walk(el.shadowRoot); } };
  // The root's own shadow root too: SmartRecruiters' Easy Apply box is the component holding its file input (
  // Harvard: never found, so Experience and Education were never made).
  if (root.shadowRoot) walk(root.shadowRoot);
  walk(root); return out;
};
// An id looked up where the element lives (its shadow root), then the page.
const studioById = (el, id) => el.getRootNode?.()?.getElementById?.(id) || document.getElementById(id);
// A choice drawn without a real input (Radix's radios and switches): its state is in aria-checked. One that wraps or sits
// beside its real input is read from that input, as before. Never a button that would submit the form.
const studioDrawn = el => /^(radio|checkbox|switch)$/.test(el.getAttribute?.('role') || '') && el.tagName !== 'INPUT' && !(el.tagName === 'BUTTON' && el.type !== 'button')
  && !el.querySelector('input') && !(el.closest('label') || el.parentElement)?.querySelector(':scope > input[type="radio"], :scope > input[type="checkbox"]');
const studioTick = el => studioDrawn(el) ? (el.getAttribute('role') === 'radio' ? 'radio' : 'checkbox') : ['checkbox', 'radio'].includes(el.type) ? el.type : '';
const studioRich = el => el.isContentEditable && !('value' in el); // a formatted text box
const studioInputs = form => studioDeep(form, 'input, textarea, select, button[aria-haspopup="listbox"], button[role="combobox"], [role="radio"], [role="checkbox"], [role="switch"], [contenteditable="true"][role="textbox"]').filter(el => studioDrawn(el) ? studioVisible(el)
  : !el.matches('input, textarea, select, button') ? studioRich(el) && studioVisible(el) : !(el.type === 'hidden' || el.type === 'password' || (el.type === 'submit' && el.tagName !== 'BUTTON') || (el.tagName === 'BUTTON' && !studioListButton(el)) || el.className.includes('requiredInput') || el.closest('.iti__country-list') || el.getAttribute('data-automation-id') === 'beecatcher') && studioVisible(el));
// What a form calls itself: its own heading (else the one just above it) and its buttons.
const studioFormSays = form => {
  const own = studioDeep(form, 'h1, h2, h3, h4, legend').find(studioVisible); let head = own?.innerText || '';
  for (let n = form; !head && n && n !== document.body; n = n.parentElement) for (let p = n.previousElementSibling; p && !head; p = p.previousElementSibling)
    head = (p.matches('form') ? null : p.matches('h1, h2, h3, h4') ? p : [...p.querySelectorAll('h1, h2, h3, h4')].filter(h => !h.closest('form')).at(-1))?.innerText || '';
  return {head: head.trim(), buttons: studioDeep(form, 'button, input[type="submit"]').filter(studioVisible).map(b => (b.innerText || b.value || '').trim())};
};
// Forms that ask for a name and email too, and aren't an application (plan 4.2): a newsletter, contact, referral, job-alert,
// talent-network or search form. Told by what the form calls itself, never by its questions (an application asks who
// referred you). An application's own button wins over a heading ("Join our talent community", "Submit application").
const STUDIO_LOOKALIKE = /\b(newsletter|subscribe|job alerts?|(create|set up|get|email me) (an? )?(new )?(job )?alerts?|talent (community|network|pool)|contact (us|sales|the team)|get in touch|send (us )?(a )?message|refer (a|your) (friend|candidate|colleague)|employee referral|referral form|request a demo|book a demo|search (for )?jobs|find jobs)\b/i;
const studioLookalike = form => { const {head, buttons} = studioFormSays(form);
  if (buttons.some(b => STUDIO_LOOKALIKE.test(b))) return true;
  return STUDIO_LOOKALIKE.test(head) && !buttons.some(b => /\bappl(y|ication)\b/i.test(b)); };
// The shortest application: a name, an email and a resume upload, on a form that calls itself an application.
const studioShortForm = (form, els) => {
  const say = els.map(el => `${el.id} ${el.name} ${studioLabel(el)}`.toLowerCase());
  if (say.some(x => /first.?name|full.?name|legal.?name/.test(x)) || !say.some(x => /\bname\b/.test(x)) || !say.some(x => /e.?mail/.test(x))) return false;
  if (!els.some((el, i) => el.type === 'file' && /resume|résumé|\bcv\b/.test(say[i]))) return false;
  const {head, buttons} = studioFormSays(form); return /\bappl(y|ication|ying)\b/i.test([head, ...buttons].join(' '));
};
// The application form, not the first form on the page (Stripe's page leads with a newsletter sign-up): Greenhouse's
// #application-form, else the form that looks most like an application (name, email, resume, several questions).
const studioFields = () => {
  // Workday's sign-in wall sits inside applyFlowPage too: that's studioAccount's job (step 10), not a form to fill.
  if (isWorkday && document.querySelector('[data-automation-id="signInContent"]')) return {form: null, els: [], score: 0};
  const refused = [];
  const score = form => {
    const els = studioInputs(form).filter(el => !refused.some(f => studioHolds(f, el))), text = els.map(el => `${el.id} ${el.name} ${studioLabel(el)}`).join(' ').toLowerCase(); // same label reading as the scan (Kula's labels aren't linked)
    // A full-name box counts like first and last name (a16z, Ashby's "Legal Full Name"), a LinkedIn box like a file.
    return (/first.?name/.test(text) ? 3 : 0) + (/last.?name/.test(text) ? 2 : 0) + (!/first.?name/.test(text) && /full.?name|legal.?name/.test(text) ? 5 : 0) + (/linkedin/.test(text) ? 1 : 0) + (/e.?mail/.test(text) ? 1 : 0) + (els.some(el => el.type === 'file') ? 3 : 0) + Math.min(els.length, 20) / 4
      + (studioShortForm(form, els) ? 3 : 0);
  };
  // Workday's page before its step is drawn is a shell, not a form (Lilly: it was read as one with no questions).
  const flow = isWorkday ? document.querySelector('[data-automation-id="applyFlowPage"]') : null;
  if (flow?.querySelector('[data-automation-id="applyFlowLoadingPage"]') && !studioInputs(flow).length) return {form: null, els: [], score: 0};
  const gh = document.querySelector('#application-form') || flow
    || (isAshby && document.querySelector('.ashby-application-form-container')); // Ashby's application is a <div>, not a <form>
  // A page with no <form> that looks like an application (SmartRecruiters' fields are loose web components) is one.
  const pick = forms => forms.map(form => ({form, score: score(form)})).sort((a, b) => b.score - a.score)[0];
  const forms = gh ? [] : studioDeep(document, 'form'); refused.push(...forms.filter(studioLookalike));
  let best = gh ? {form: gh, score: 99} : pick(forms.filter(f => !refused.includes(f)));
  if (!gh && !(best?.score >= 5)) best = pick([document.body]);
  if (!best || best.score < 5) return studioStepForm(refused); // a newsletter or search box is not an application
  return {form: best.form, els: studioPageInputs(best.form, score), score: best.score};
};
// A later step can ask questions only, with no name, email or upload to know an application by (6.1). It counts only on a
// page Studio (or you, after a Fill here) reached by its Next (__studioStep), with a way on, and never a sign-in.
// SmartRecruiters' pages after the first (…/publication/<id>/screening) belong to that application by their address.
const SR_LATER = /^https:\/\/jobs\.smartrecruiters\.com\/oneclick-ui\/company\/[^/]+\/publication\/[0-9a-f-]{36}\/[a-z]/i;
const studioStepForm = refused => {
  const none = {form: null, els: [], score: 0}, on = b => studioVisible(b) && (STUDIO_NEXT.test(studioWords(b)) || STUDIO_NEXT_CLEAR.test(studioWords(b)) || STUDIO_IRREVERSIBLE.test(studioPressText(b)));
  if (!(globalThis.__studioStep || SR_LATER.test(location.href)) || studioDeep(document, 'input[type="password"]').some(studioVisible)) return none;
  for (const form of [...studioDeep(document, 'form').filter(f => !refused.includes(f)), document.body]) {
    const els = studioInputs(form).filter(el => el.type !== 'search' && !refused.some(f => studioHolds(f, el)) && !studioClosestDeep(el, '[role="search"], nav, header, footer'));
    if (els.length && studioDeep(form, 'button, input[type="submit"], input[type="button"]').some(on)) return {form, els, score: 5};
  }
  return none;
};
// The whole page's questions, not only the application form's (some sites put questions beside the form).
// Still never: another small form (a newsletter or job search), a site search, the page's header, nav or footer, or a
// hidden field (studioInputs keeps trap fields out). Workday's recipe counts its own step's fields, so it keeps the form.
const studioPageInputs = (form, score) => {
  const own = studioInputs(form);
  if (isWorkday || form === document.body) return own;
  const mine = new Set(own), scores = new Map();
  const stray = el => {
    // A file box beside the form is a site's "autofill from resume" upload (Ashby's): the resume goes in the form's own box.
    if (el.type === 'search' || el.type === 'file' || studioClosestDeep(el, '[role="search"], nav, header, footer')) return false;
    const other = studioClosestDeep(el, 'form');
    if (!other || other.contains(form)) return true;
    if (!scores.has(other)) scores.set(other, score(other));
    return scores.get(other) >= 5; // a second application-like form on the page is part of it
  };
  return studioInputs(document.body).filter(el => mine.has(el) || stray(el)); // page order
};
// A label that is only an instruction ("Please check all that apply:", "Select one", "Please specify") isn't the
// question: the nearest heading above the field is (Lever's card title "How did you hear about us?").
const STUDIO_GENERIC = /^(please )?(check|select|choose|tick|mark|pick)( all| one| any| an option)?( that apply| of the following| from the list| below)?:?$|^(please )?(specify|explain|describe|elaborate)( here| below)?:?$|^(your )?(answer|response)( here)?:?$/i;
// A question's label is at most 600 characters, the most the server keeps: a longer one (a whole paragraph of terms
// read as the label) made the server refuse the Fill twice. Cut here, so every reader sees the same key.
const studioCapLabel = s => typeof s === 'string' && s.length > 600 ? s.slice(0, 599).trimEnd() + '…' : s;
const studioCapOption = o => typeof o === 'string' && o.length > 300 ? o.slice(0, 299).trimEnd() + '…' : o; // a choice, the same way
const studioWithHeading = (el, label) => studioCapLabel(studioHeadingFor(el, label));
const studioHeadingFor = (el, label) => {
  if (!label || !STUDIO_GENERIC.test(String(label).trim())) return label;
  for (let box = el.parentElement; box && box !== document.body; box = box.parentElement) {
    const h = [...box.querySelectorAll('h1, h2, h3, h4, h5, legend, [data-qa="card-name"], [role="heading"]')].filter(x => !x.contains(el) && (x.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING) && x.textContent.trim() && !STUDIO_GENERIC.test(x.textContent.replace(/\s*[*✱]\s*$/, '').trim())).pop(); // a legend that is itself the instruction is skipped
    // textContent, not innerText: a heading styled in capitals (Lever's) keeps its own words.
    if (h) return h.textContent.replace(/\s+/g, ' ').replace(/\s*[*✱]\s*$/, '').trim();
  }
  return label;
};
// closest() across shadow roots: SmartRecruiters keeps its inputs inside spl-* components within its sections.
const studioClosestDeep = (el, sel) => { for (let n = el; n; n = n.getRootNode?.()?.host || null) { const c = n.closest?.(sel); if (c) return c; } return null; };
// SmartRecruiters' Experience and Education entries (SAP): "Title", "Company", "From", "To" named by their
// section, so the server answers them from your latest job and degree instead of asking.
const studioEntry = (el, label) => { const sec = label && /^(title|company|office location|location|from|to)\b/i.test(label.trim()) && studioClosestDeep(el, '[data-test="experience"], [data-test="education"]');
  return sec ? `${sec.dataset.test === 'experience' ? `Experience${studioEntryJob(el)}` : 'Education'}: ${label.trim()}` : label; };
// Which job an open Experience entry is for: its Company and start as the page holds them ("Experience at Acme (01/2025):
// Title"). Easy Apply leaves an entry open with only its Title missing, and it got your latest job's title whatever its
// company was. Read once per scan, so filling Company doesn't rename the entry's other fields halfway.
const studioEntryJob = el => {
  const form = studioClosestDeep(el, '[data-test="experience-edit-form"]'); if (!form) return '';
  const known = globalThis.__studioEntryJobs ||= new WeakMap(); if (known.has(form)) return known.get(form);
  const box = t => studioDeep(form, `[data-test="${t}"]`).flatMap(x => studioDeep(x, 'input'))[0];
  const from = box('experience-date-from'), on = from?._flatpickr?.selectedDates?.[0], company = box('company-autocomplete')?.value.trim() || '';
  const day = on ? '' : studioDay(from?.value.trim() || '') || '', start = on ? `${String(on.getMonth() + 1).padStart(2, '0')}/${on.getFullYear()}` : day && `${day.slice(5, 7)}/${day.slice(0, 4)}`;
  // A start it can't read is said too: with two jobs at one company, the company alone doesn't tell which.
  const job = `${company ? ` at ${company}` : ''}${start || from?.value.trim() ? ` (${start || 'start not read'})` : ''}`;
  known.set(form, job); return job; };
const studioLabel = el => studioEntry(el, studioWithHeading(el, studioLabelOwn(el)));
// A field's question, read the way a screen reader names it, the same on every site (universal filling step 3):
// aria-labelledby (its text even when hidden), aria-label, a linked <label>, the label of its group (fieldset legend,
// role=group's name), then a label just above it in its own wrapper (Kula, Workday's question text), its title, its
// placeholder ("Enter first name"), and last its name or id. A placeholder-like name ("Select One Required", Workday's
// dropdowns) is never the question, so the next source is read instead.
const STUDIO_NAMES = {'profile.experience[0].title': 'Most recent job title', 'profile.experience[0].company': 'Most recent employer'}; // Kula's "Title" / "Company"
// "Email* Required" (Teamtailor), "Email* (required)" (Personio), "Required. By submitting…": the marker is not the question.
const studioClean = t => String(t || '').replace(/\s+/g, ' ').replace(/^\s*required\.?\s+/i, '').replace(/\s*[*✱]?\s*\(?required\)?\s*$/i, '').replace(/\s*[*✱]\s*$/, '').replace(/^\s*[*✱]\s*/, '').trim();
// The label as the page shows it, asterisk and all: a "*" or "required" there marks the field required (Gem, Teamtailor).
const studioRawLabels = new WeakMap();
const studioStarred = el => /[*✱]|\(?\brequired\b\)?\s*$/i.test(studioRawLabels.get(el) || '');
// A label holding the question and a help sentence after it (Pinpoint: "Personal Summary" + "This section is optional…"):
// the first part is the question. A label whose only child is its "*" is read whole.
const studioLabelTitle = l => {
  if (!l) return l;
  const kids = [...l.children].filter(c => (c.innerText || '').trim());
  const ownText = [...l.childNodes].some(n => n.nodeType === Node.TEXT_NODE && n.textContent.trim());
  return l.querySelector(':scope > [class*="title" i]') || (kids.length >= 2 && !ownText ? kids[0] : l);
};
const studioLabelOwn = el => {
  const clean = studioClean;
  const vague = t => !clean(t) || /^(select one|select|choose one|please select)( required)?$/i.test(clean(t));
  const text = x => x ? (x.innerText?.trim() || x.textContent || '') : '';
  const refs = x => (x?.getAttribute('aria-labelledby') || '').split(/\s+/).filter(id => id && id !== el.id).map(id => text(studioById(el, id))).join(' ');
  if (STUDIO_NAMES[el.name]) return STUDIO_NAMES[el.name];
  // A fieldset is one question's group (a date's Day / Month / Year), not a whole section: Pinpoint's "3. Questions"
  // fieldset holds every question, and its legend is no field's question.
  const fieldset = el.type === 'checkbox' || el.type === 'radio' ? null : el.closest('fieldset, [role="group"]');
  const group = fieldset && fieldset.querySelectorAll('input:not([type=hidden]), textarea, select').length <= 3 ? fieldset : null;
  // The text beside the field. A short one first, so a help paragraph isn't taken for the question; then a long one:
  // one employer's citizenship question (Lever) was over 200 characters and was read as "cards c62ec44a … field1", which
  // no rule could tell was sensitive.
  const near = most => {
    for (let box = el.parentElement, i = 0; box && i < 4; box = box.parentElement, i++) {
      if (box.querySelectorAll('input:not([type=hidden]), textarea, select').length > 3) break; // left the field, reached the form
      const lab = [...box.querySelectorAll('label, legend, [class*="label" i], [class*="title" i], [class*="question" i], [data-automation-id="richText"]')].find(l => !l.contains(el) && !l.querySelector('input, textarea, select') && text(l).trim().length < most && !vague(text(l)) && (l.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING));
      if (lab) return text(studioLabelTitle(lab));
      // Gem (jobs.gem.com): the question is a plain <span> before the field's wrapper, with no label-like class.
      const prev = [...box.children].find(c => !c.contains(el) && !c.matches('button, a, [role]') && !c.querySelector('input, textarea, select, button') && text(c).trim().length < most && !vague(text(c)) && (c.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING));
      if (prev) return text(prev);
    }
  };
  const sources = [() => refs(el), () => el.getAttribute('aria-label'), () => text(studioLabelTitle(el.labels?.[0])),
    () => group && (text(group.querySelector(':scope > legend')) || group.getAttribute('aria-label') || refs(group)),
    () => near(200), () => near(1500),
    () => el.getAttribute('title'),
    () => { const ph = (el.getAttribute('placeholder') || '').replace(/^(enter|type|add|your|e\.?g\.?)\s+(your\s+)?/i, ''); return ph && !/^select/i.test(ph) ? ph.charAt(0).toUpperCase() + ph.slice(1) : ''; }];
  for (const s of sources) { const t = s(); if (!vague(t)) { studioRawLabels.set(el, t); return clean(t); } }
  return clean((el.name || el.id || '').replace(/[\[\]_-]+/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2'));
};
// Kula's Education / Experience entries (and their date pickers) and Ashby's Education History are filled entry by entry
// by studioFillProfile (step 9) from your facts, not field by field from answers.
const GH_WORK = '.employment--container .employment-form';
const ASHBY_EDU = '[data-field-path="_systemfield_education_history"]';
const manualProfileField = el => (isKula && (el.matches('.kula-date-field-input-trigger') || /^profile\.(education|experience)\[/.test(el.name || '')))
  || (isAshby && !!el.closest(ASHBY_EDU))
  || (isGreenhouse && !!el.closest(GH_WORK));
// Consent boxes Studio ticks: consenting to how the application and your data are handled, privacy
// notices, acknowledgements, certifying the application is true. Never one that states a fact about you (work
// authorization, citizenship, age, record), arbitration or waivers, fees, or marketing and text messages. Account
// sign-up terms are a different path and are still never ticked.
const STUDIO_CONSENT = /\b(consent|agree|acknowledge?|accept|certify|confirm|understand|have read|privacy|personal (data|information)|data protection|gdpr|process(ing)? (of )?my)\b/i;
const STUDIO_NEVER_TICK = /\b(arbitrat\w*|waive\w*|class action|fees?|payment|credit (check|report)|sms|text messages?|marketing|newsletter|promotion\w*|non-?compete|citizen\w*|authori[sz]ed to work|work authori[sz]ation|sponsor\w*|visa|clearance|veteran|disabilit\w*|gender|race|ethnic\w*|criminal|convict\w*|felon\w*|drug|years? of age|years old|18|21|over the age)\b/i;
const studioConsent = label => STUDIO_CONSENT.test(label || '') && !STUDIO_NEVER_TICK.test(label || '');
globalThis.studioConsent = studioConsent;
const studioKey = (el, label) => el.id || el.name || label; // stable per form: Greenhouse gives every field an id
// One question asked as several checkboxes or radios ("Do you have experience beyond one employer?" → TikTok / YouTube /
// None): one field with options, named by its fieldset's legend, keyed like Greenhouse's form (question_…[]).
// A lone checkbox (a consent or attestation) isn't a group: it stays yours.
const studioGroup = el => {
  if (studioDrawn(el)) {
    const box = el.closest('[role="radiogroup"], [role="group"], fieldset'), members = box ? [...box.querySelectorAll(`[role="${el.getAttribute('role')}"]`)].filter(x => studioDrawn(x) && studioVisible(x)) : [];
    if (members.length < 2) return null; // a lone one is yours, like a lone checkbox
    const title = studioClean((box.getAttribute('aria-labelledby') || '').split(/\s+/).map(id => id && studioById(el, id)?.innerText || '').join(' ') || box.getAttribute('aria-label') || box.querySelector('legend')?.innerText);
    if (!title) return null;
    const said = m => String(m.getAttribute('aria-label') || (m.getAttribute('aria-labelledby') || '').split(/\s+/).map(id => id && studioById(m, id)?.innerText || '').join(' ').trim() || m.innerText.trim() || studioOptionText(m)).replace(/\s+/g, ' ').trim();
    const label = studioWithHeading(el, title);
    return {id: box.id || label, label, multi: el.getAttribute('role') !== 'radio', members, options: members.map(said), required: box.getAttribute('aria-required') === 'true' || /[*✱]\s*$/.test(box.querySelector('legend')?.innerText || '')};
  }
  if (el.type !== 'checkbox' && el.type !== 'radio') return null;
  // Ashby's Yes/No question: two buttons (aria-pressed) over a hidden checkbox. One question with options Yes and No.
  const yn = ashbyYesNo(el);
  if (yn) {
    const members = [...yn.querySelectorAll('button[data-option]')], entry = yn.closest('.ashby-application-form-field-entry');
    const title = entry?.querySelector('.ashby-application-form-question-title');
    return members.length === 2 && title ? {anchor: el, id: el.name, label: title.innerText.replace(/\s*[*✱]\s*$/, '').replace(/\s+/g, ' ').trim(), multi: false, members,
      options: members.map(b => b.innerText.trim()), required: /_required/.test(title.className)} : null;
  }
  // A fieldset holding several typed answers is a section (Pinpoint's "3. Questions"), not this question's group.
  let box = el.closest('fieldset, [role="group"], [role="radiogroup"]');
  if (box && box.querySelectorAll('input:not([type=hidden]):not([type=checkbox]):not([type=radio]), textarea, select').length > 3) box = null;
  const lever = box ? null : el.closest('.application-question');
  const members = [...(box || el.form || el.getRootNode()).querySelectorAll(`input[type="${el.type}"]`)].filter(x => (el.name ? x.name === el.name : true) && studioVisible(x));
  if (members.length < 2 && (box || lever || !studioPlainGroup(el))) return null;
  const clean = studioClean;
  // Ashby's EEO fieldsets title themselves with a <label> instead of a <legend> ("Veteran Status"): without it
  // the long choices fell to the plain-list rule (80 characters) and each became a question of its own.
  const label = clean(box?.querySelector('legend')?.innerText || box?.getAttribute('aria-label') || (box?.matches('fieldset') ? box.querySelector(':scope > label')?.innerText : '') || (box?.getAttribute('aria-labelledby') || '').split(/\s+/).map(id => studioById(el, id)?.innerText || '').join(' ')
    || (isAshby && el.closest('.ashby-application-form-field-entry')?.querySelector('.ashby-application-form-question-title')?.innerText)
    || lever?.querySelector('.application-label')?.innerText);
  // No fieldset (Breezy, JazzHR): a question heading over a list of short options, nothing else in between.
  const plain = label ? null : studioPlainGroup(el);
  if (!label && !plain) return null;
  if (plain) members.splice(0, members.length, ...plain.members);
  const asked = studioWithHeading(el, label || clean(plain.label));
  return {id: box?.id || (plain ? plain.members.map(m => m.id || m.name).join('|') : el.name) || asked, label: asked, multi: el.type === 'checkbox', members, options: members.map(studioOptionText),
    required: box?.getAttribute('aria-required') === 'true' || members.some(m => m.required) || /[*✱]/.test(plain?.label || '') || /[*✱]|\brequired\s*$/i.test(box?.querySelector('legend')?.innerText || '') || /✱/.test(lever?.querySelector('.application-label')?.innerText || '')};
};
// A choice's own label: the last one tied to it, since Ashby ties its question title to the first radio too.
const studioOptionText = m => String([...(m.labels || [])].at(-1)?.innerText || m.closest('li')?.innerText || m.nextElementSibling?.innerText || m.value || '').replace(/\s+/g, ' ').trim();
const studioPlainGroup = el => {
  for (let a = el.parentElement, i = 0; a && i < 5; a = a.parentElement, i++) {
    if (a.querySelector('input:not([type=hidden]):not([type=checkbox]):not([type=radio]), textarea, select')) return null; // reached the form
    const members = [...a.querySelectorAll(`input[type="${el.type}"]`)].filter(x => studioVisible(x) && (el.type !== 'radio' || !el.name || x.name === el.name));
    if (members.length < 2) continue;
    // Short options only: a stack of long consent sentences is several consents, never one question (those stay yours).
    if (members.some(m => studioOptionText(m).length > 80)) return null;
    const q = [...a.children].find(c => !c.matches('input') && !c.querySelector('input') && (c.innerText || '').trim() && (c.compareDocumentPosition(members[0]) & Node.DOCUMENT_POSITION_FOLLOWING));
    if (q) return (q.innerText || '').trim().length < 400 ? {members, label: q.innerText} : null;
  }
  return null;
};
// A member is on when it's ticked, or (Ashby's Yes/No buttons) pressed.
const studioOn = m => m.checked || m.getAttribute?.('aria-pressed') === 'true' || (studioDrawn(m) && m.getAttribute('aria-checked') === 'true');
const studioGroupValue = g => g.members.map((m, i) => studioOn(m) ? g.options[i] : null).filter(Boolean).join('; ');
const studioSelect = el => {
  let f = el[Object.keys(el).find(k => k.startsWith('__reactFiber'))];
  for (let i = 0; f && i < 40; i++, f = f.return) if (typeof f.stateNode?.selectOption === 'function') return f.stateNode;
  return null;
};
const isKula = location.hostname === 'careers.kula.ai';
// Ashby (jobs.ashbyhq.com): each question is an .ashby-application-form-field-entry whose title label carries _required.
const isGreenhouse = /(^|\.)greenhouse\.io$/.test(location.hostname);
const isAshby = location.hostname === 'jobs.ashbyhq.com';
const isLever = location.hostname === 'jobs.lever.co';
// SmartRecruiters (saved Optimizely page): Experience and Education are lists of entries made with + Add, not
// fields, so Fill never filled them and said "nothing required open". A section counts as empty while it has no entry
// other than one being edited.
const isSmartRecruiters = /(^|\.)smartrecruiters\.com$/.test(location.hostname);
const SR_SECTIONS = {experience: 'Experience', education: 'Education'};
const srSection = k => studioDeep(document, `[data-test="${k}"]`)[0] || null;
const srEmpty = k => { const sec = srSection(k); if (!sec) return false;
  return !studioDeep(sec, `[data-test="${k}-entry"]`).some(e => !studioDeep(e, `[data-test="${k}-edit-form"]`).length && !e.closest(`[data-test="${k}-edit-form"]`)); };
const srRequired = k => { const sec = srSection(k); return !!sec && (/\*/.test(studioShownText(sec).split('\n').slice(0, 3).join(' ')) || /please provide at least one/i.test(studioShownText(sec))); };
const srEasyApply = () => { const box = studioDeep(document, '[data-test="apply-with-resume-container"]')[0]; return box ? studioDeep(box, 'input[type="file"]')[0] || null : null; };
const ashbyYesNo = el => isAshby && el.type === 'checkbox' ? el.closest('.ashby-application-form-input-yesno') : null;
const ashbyRequired = el => isAshby && /_required/.test(el.closest('.ashby-application-form-field-entry')?.querySelector('.ashby-application-form-question-title')?.className || '');
// Workday application pages (after sign-in): the page is applyFlowPage, not a <form>; dropdowns are buttons that open
// a listbox ("Select One"). Read and chosen like a person would: open, read the options, click the exact one.
const isWorkday = /\.myworkdayjobs\.com$|\.myworkdaysite\.com$|\.myworkday\.com$/.test(location.hostname);
// A button that opens a list of choices, on any site (Workday's "Select One", Radix and Headless UI selects): opened,
// read and chosen like a person would. Only type="button": a list button that would also submit the form is yours.
const studioListButton = el => el.tagName === 'BUTTON' && el.type === 'button' && (el.getAttribute('aria-haspopup') === 'listbox' || el.getAttribute('role') === 'combobox');
const wdEmpty = t => !t || /^\W*(please )?(select|choose|pick)( one| an option| an item)?\W*$|^choose/i.test(t.trim()); // "Select One", "Select…", "-- Choose --"
const uploaded = el => el.files?.length || (isKula && /\bUploaded\b/i.test(el.closest('[role="group"]')?.innerText || ''));
// Kept on the page, not here: this file is added again after Submit, and the code step checks the same uploads.
const uploads = () => globalThis.__studioUploads ||= [];
// Text shown in an area, also inside upload components that draw it in a shadow root of their own (SmartRecruiters'
// spl-dropzone: its file name never appeared in the page's text, so every upload read as not accepted).
const studioShownText = area => { let t = area.innerText ?? area.textContent ?? '';
  for (const e of area.querySelectorAll ? area.querySelectorAll('*') : []) if (e.shadowRoot) t += ' ' + studioShownText(e.shadowRoot);
  return t; };
const showsFile = (area, name) => studioShownText(area).toLowerCase().includes(name.toLowerCase());
// Is every file Fill attached still shown on the form? Greenhouse redraws its upload box once the file is stored, so the
// box Fill saw may be gone by the time of Submit (one employer's complete Fill stopped on "resume not attached"): then
// an upload box on the form that shows the file's name counts. Returns why not, or '' when every upload checks out.
const studioHolds = (box, el) => { for (let n = el; n; n = n.getRootNode?.()?.host || null) if (box.contains(n)) return true; return false; }; // also inside web components
// [what kind, in words]: another file, one the page says failed, or one it doesn't show.
const uploadProblem = form => {
  if (!form) return ['upload_unverified', 'no application form on the page'];
  if (!uploads().some(f => f.resume)) return ['upload_unverified', 'Fill did not see the page accept the resume'];
  const boxes = () => studioDeep(form, '[role="group"], fieldset, .file-upload, [class*="upload" i]');
  for (const {el, area, slot, name, file, key} of uploads()) {
    const current = studioDeep(form, 'input[type="file"]').filter(input => input === el ||
      !!key && (input.id || input.name) === key);
    if (current.some(input => input.files?.length && input.files[0] !== file)) return ['wrong_file', `the file in the ${name} box changed`];
    const shown = (area.isConnected ? [area] : [slot, ...boxes().filter(a => current.some(input => a.contains(input)))])
      .filter(a => a?.isConnected && studioHolds(form, a) && showsFile(a, name));
    if (!shown.length) return ['upload_unverified', `the page no longer shows ${name}`];
    if (shown.every(a => a.querySelector('[aria-invalid="true"]'))) return ['upload_failed', `the upload box for ${name} shows an error`];
  }
  return null;
};
const uploadWhy = form => uploadProblem(form)?.[1] || '';
globalThis.studioSubmissionCheck = function () {
  const {form} = studioFields();
  return {
    action: form?.action || '',
    // Where it would really go (its button can send it elsewhere), and every file it holds.
    sends: form ? JSON.stringify([form, ...(form.parentElement || form).querySelectorAll('button, input[type="submit"]')].map(e => ['action', 'method', 'target', 'enctype', 'formaction', 'formmethod', 'formtarget', 'form'].map(a => e.getAttribute(a)))
      .filter(x => x.some(v => v !== null)).concat([
        // The form element that was checked, and its hidden fields (a posting id): a swapped or edited form isn't it (review 5).
        ['form', form.__studioMark ||= `${Date.now()}-${Math.random()}`],
        // Every hidden field of the form, also one placed outside it (form="…"). A token or timestamp that renews itself
        // isn't a change (review 6), unless its name says it is the posting.
        ...[...(form.elements || form.querySelectorAll('input'))].filter(e => e.type === 'hidden' && (/(job|posting|position|requisition|req)[\W_]?(id|key|code)?/i.test(e.name || e.id)
          || !/(csrf|xsrf|token|nonce|timestamp|time|captcha|recaptcha|state|session|_ts\b)/i.test(e.name || e.id))).map(e => ['hidden', e.name || e.id, e.value])])) : '',
    files: form ? JSON.stringify(studioDeep(form, 'input[type="file"]').map(e => [e.id, e.name, [...e.files].map(f => [f.name, f.size, f.lastModified])])) : '',
    uploadsVerified: !!form && !uploadWhy(form),
    uploadWhy: uploadWhy(form), uploadCode: uploadProblem(form)?.[0] || '',
    // Which filled fields the page marks invalid, by name; an empty one is an open question, not an invalid answer.
    invalidFields: form ? [...new Set(studioInputs(form).filter(e => studioVisible(e) && (e.getAttribute('aria-invalid') === 'true' || (e.validity && !e.classList.contains('select__input') && !e.validity.valid))
      && (studioGroup(e) ? studioGroupValue(studioGroup(e)) : e.type !== 'file' && studioValue(e))).map(e => String(studioGroup(e)?.label || studioLabel(e)).slice(0, 120)).filter(Boolean))].slice(0, 20) : [],
    invalid: !form || [...form.querySelectorAll('input:invalid,select:invalid,textarea:invalid,[aria-invalid="true"]')].some(studioVisible)
  };
};
globalThis.studioPrepareProfile = async function () {
  const {form} = studioFields();
  if (isKula && form) {
    for (const section of ['Education', 'Experience']) {
      const selector = '[name^="profile.' + section.toLowerCase() + '["]';
      if (form.querySelector(selector)) continue;
      const add = [...form.querySelectorAll('button[type="button"]')].find(b =>
        b.textContent.trim() === 'Add' && b.previousElementSibling?.textContent.trim() === section && studioVisible(b));
      if (add) {
        studioPress(add, 'add');
        for (let i = 0; i < 15 && !form.querySelector(selector); i++) await new Promise(r => setTimeout(r, 40));
      }
    }
  }
  return globalThis.studioScan();
};
// ---- Step 9: education and work history, every entry, from your facts (profile from /jobs/:id/profile) ----
// Per entry: keep it if the page already has it (no duplicates), else reuse an empty entry or click Add once and wait
// for that entry's fields; fill each field with its widget's driver; re-read; report. Exact options only: a value that
// isn't listed is added as written where the site offers "Add and select", otherwise left for you.
const US_STATES = {AL:'Alabama',AK:'Alaska',AZ:'Arizona',AR:'Arkansas',CA:'California',CO:'Colorado',CT:'Connecticut',DE:'Delaware',FL:'Florida',GA:'Georgia',HI:'Hawaii',ID:'Idaho',IL:'Illinois',IN:'Indiana',IA:'Iowa',KS:'Kansas',KY:'Kentucky',LA:'Louisiana',ME:'Maine',MD:'Maryland',MA:'Massachusetts',MI:'Michigan',MN:'Minnesota',MS:'Mississippi',MO:'Missouri',MT:'Montana',NE:'Nebraska',NV:'Nevada',NH:'New Hampshire',NJ:'New Jersey',NM:'New Mexico',NY:'New York',NC:'North Carolina',ND:'North Dakota',OH:'Ohio',OK:'Oklahoma',OR:'Oregon',PA:'Pennsylvania',RI:'Rhode Island',SC:'South Carolina',SD:'South Dakota',TN:'Tennessee',TX:'Texas',UT:'Utah',VT:'Vermont',VA:'Virginia',WA:'Washington',WV:'West Virginia',WI:'Wisconsin',WY:'Wyoming',DC:'District of Columbia'};
const MONTH_NAMES = ['January','February','March','April','May','June','July','August','September','October','November','December'];
// A suggestion that is the same US place as your answer: the same city and state ("Boston, MA" → "Boston,
// Massachusetts, United States"). Never Boston in Lincolnshire, or the state alone.
const studioSamePlace = (want, got) => {
  const parts = s => String(s || '').split(',').map(x => x.trim()), state = s => studioNorm(US_STATES[s?.toUpperCase()] || s);
  const [city, region] = parts(want), [city2, region2, country = 'US', ...more] = parts(got);
  return !!city && !!region && studioNorm(city) === studioNorm(city2) && state(region) === state(region2)
    && /^(us|usa|united states( of america)?)$/i.test(country) && !more.length;
};
// Is this the same answer? The one comparison: Fill's read-back, its repair and the check before Submit (plan 4.2). Spaces
// (any kind) never matter. Anything else only where the kind of answer allows it: 3.8 is never 38, nor github.com github.io.
const US_WWW = /^(linkedin|github|twitter|x|medium)\.com$/;
globalThis.studioSame = (want, got, {label = '', type = ''} = {}) => {
  const tidy = s => String(s ?? '').normalize('NFC').replace(/[\s\u200b\u2060\ufeff]+/g, ' ').trim(), a = tidy(want), b = tidy(got);
  if (a === b) return true;
  if (!a || !b) return false;
  // A list may show its choice in capitals, and Greenhouse's phone country without its "+1".
  if (type === 'multiselect') { const set = s => s.toLowerCase().split(/\s*;\s*/).sort().join(';'); return set(a) === set(b); }
  if (/select|choice|list/.test(type)) { const low = s => s.toLowerCase(); return low(a) === low(b) || (/\S\s*\(?\+\d{1,4}\)?$/.test(a) && low(a.replace(/\s*\(?\+\d{1,4}\)?$/, '')) === low(b)); }
  if (/phone|mobile|\btel/i.test(`${label} ${type}`) && !/extension|\bext\b/i.test(label)) {
    const plain = s => /^[+\d\s().-]+$/.test(s) && s.replace(/\D/g, '').length >= 7 ? s.replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '') : null;
    return plain(a) !== null && plain(a) === plain(b);
  }
  if (/^\S+@\S+$/.test(a)) return a.toLowerCase() === b.toLowerCase();
  if (/^https?:\/\//i.test(a) || type === 'url' || /\b(url|link|website|linkedin|github|portfolio)\b/i.test(label)) {
    const at = s => { try { const u = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`), bare = u.hostname.replace(/^www\./, '');
      return `${US_WWW.test(bare) ? bare : u.host}${u.pathname.replace(/\/$/, '')}${u.search}${u.hash}`; } catch { return null; } };
    return at(a) !== null && at(a) === at(b);
  }
  const day = studioDay(a), day2 = studioDay(b); if (day && day2) return day === day2 || (day.length === 7 && day2 === `${day}-01`);
  const num = s => { const m = s.match(/^([$€£]?)\s*(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?$/); return m && [m[1], m[2].replace(/,/g, '') + (m[3] || '').replace(/\.?0+$/, '')]; };
  const n = num(a), m = num(b);
  return !!n && !!m && n[1] === m[1] && (!n[0] || !m[0] || n[0] === m[0]);
};
// A date or month that can be read only one way, as 2025-09-01 or 2025-09. 05/06/2025 could be May or June, so it can't.
const studioDay = s => {
  const two = n => String(n).padStart(2, '0'), month = w => { const i = MONTH_NAMES.findIndex(m => m.slice(0, 3).toLowerCase() === w.slice(0, 3).toLowerCase() && m.toLowerCase().startsWith(w.replace(/\.$/, '').toLowerCase())); return i < 0 ? 0 : i + 1; };
  let m = s.match(/^(\d{4})-(\d{2})(?:-(\d{2}))?$/); if (m) return m[3] ? `${m[1]}-${m[2]}-${m[3]}` : `${m[1]}-${m[2]}`;
  if ((m = s.match(/^(\d{1,2})\/(\d{4})$/)) && +m[1] >= 1 && +m[1] <= 12) return `${m[2]}-${two(m[1])}`;
  if ((m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/))) { const [x, y] = [+m[1], +m[2]]; if (x === y) return `${m[3]}-${two(x)}-${two(y)}`; return x > 12 && y <= 12 ? `${m[3]}-${two(y)}-${two(x)}` : y > 12 && x <= 12 ? `${m[3]}-${two(x)}-${two(y)}` : null; }
  if ((m = s.match(/^([a-z]{3,9}\.?)\s+(?:(\d{1,2}),?\s+)?(\d{4})$/i)) && month(m[1])) return `${m[3]}-${two(month(m[1]))}${m[2] ? `-${two(m[2])}` : ''}`;
  return null;
};
// The panel's check before Submit: which of these fields hold something other than their answer.
globalThis.studioDiffer = list => list.filter(f => !globalThis.studioSame(f.want, f.got, f)).map(f => f.id);
// What you changed on the page yourself, noted as you do it (a page's own script can't make a trusted event). A press on a
// tick box counts; Studio's presses don't. Fill, its repairs and its later passes leave these alone.
globalThis.__studioEdits ||= new WeakSet(); globalThis.__studioHad ||= new WeakSet(); // had: held something after a Fill
if (globalThis.__studioEditWatch) for (const t of ['input', 'change', 'click']) document.removeEventListener(t, globalThis.__studioEditWatch, true);
globalThis.__studioEditWatch = ev => {
  if (!ev.isTrusted) return;
  const at = ev.composedPath()[0]; if (!at?.closest) return;
  if (ev.type !== 'click') { if (!studioTick(at)) globalThis.__studioEdits.add(at.closest('[contenteditable="true"]') || at); return; }
  const own = studioTick(at) ? at : at.closest('label')?.control || at.closest('[role="radio"], [role="checkbox"], [role="switch"], button[data-option], button[aria-haspopup="listbox"], button[role="combobox"]');
  if (own && (studioTick(own) || own.tagName === 'BUTTON')) globalThis.__studioEdits.add(own);
  // A react-select's choice is a press on its menu: its text box stands for it.
  for (let a = at, i = 0; a && i < 9; a = a.parentElement, i++) { const box = a.querySelectorAll('input.select__input'); if (box.length) { if (box.length === 1) globalThis.__studioEdits.add(box[0]); break; } }
};
for (const t of ['input', 'change', 'click']) document.addEventListener(t, globalThis.__studioEditWatch, true);
const studioEdited = c => (c.members || [c]).some(m => globalThis.__studioEdits.has(m));
// The page shows a volunteer role's title without its "(Volunteer)" label (recipes.js uses it too).
globalThis.studioUnlabeled = (got, want) => {
  const plain = String(want).replace(/ \(Volunteer\)$/, '');
  return plain !== String(want) && studioNorm(got) === studioNorm(plain);
};
const STUDIO_SAME_JOB = company => `An entry for ${company} is already here with another title, so Studio didn't add a second one. Check it on the page.`;
globalThis.studioFillProfile = async function studioFillProfile({profile, wait = 4000}) {
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const norm = studioNorm;
  const set = (el, v) => { const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, v); el.dispatchEvent(new Event('input', {bubbles: true, composed: true})); el.dispatchEvent(new Event('change', {bubbles: true})); };
  const touch = el => { try { el.focus({preventScroll: true}); el.blur(); el.dispatchEvent(new FocusEvent('focusout', {bubbles: true, composed: true})); } catch {} };
  const until = async (f, ms = wait) => { for (let t = 0; t < ms; t += 100) { const v = f(); if (v) return v; await sleep(100); } return f(); };
  if (isGreenhouse && document.querySelector(GH_WORK)) return greenhouseWork(profile.work || [], {set, touch, until, sleep});
  if (isAshby && document.querySelector(ASHBY_EDU)) return ashbyEducation(document.querySelector(ASHBY_EDU), profile.education || [], {set, touch, until, sleep});
  if (!isKula) return {ok: false, sections: [], note: 'Repeatable sections are filled on Kula and Ashby forms so far; fill them on the page.'};
  const {form} = studioFields(); if (!form) return {ok: false, sections: [], note: 'No application form on this page.'};

  const field = (sec, i, name) => form.querySelector(`[name="profile.${sec}[${i}].${name}"]`);
  const indices = sec => [...new Set([...form.querySelectorAll(`[name^="profile.${sec}["]`)].map(e => Number(/\[(\d+)\]/.exec(e.name)?.[1])))].filter(n => n >= 0).sort((a, b) => a - b);
  // The entry's own box: the highest ancestor of its first field that holds no other entry's or section's fields
  // (Education's date pickers have no name, so a box that only excluded other Experience entries swallowed them).
  const box = (sec, i) => { let b = form.querySelector(`[name^="profile.${sec}[${i}]."]`); for (let up = b?.parentElement; up && up !== form; up = up.parentElement) { if ([...up.querySelectorAll('[name^="profile."]')].some(e => !e.name.startsWith(`profile.${sec}[${i}].`))) break; b = up; } return b; };
  const addButton = heading => [...form.querySelectorAll('button[type="button"]')].find(b => /^add/i.test(b.textContent.trim()) && b.previousElementSibling?.textContent.trim() === heading && studioVisible(b));

  // Search box + popup of <p> options (Kula): type, wait for the list, click the option whose exact text matches.
  const search = async (el, value, {match, allowAdd}) => {
    if (!el) return {status: 'needs_you', note: 'Field not found'};
    if (el.value.trim()) return {status: 'kept', value: el.value.trim()}; // you or the site's resume parsing filled it
    el.focus(); set(el, value);
    const group = el.closest('[role="group"]');
    const options = () => [...(group?.querySelectorAll('[role="dialog"] p, [role="option"]') || [])].filter(o => studioVisible(o));
    const txt = o => o.textContent.trim().replace(/[\u2018\u2019]/g, "'");
    const choose = () => { const os = options(); return os.find(o => txt(o) === value) || (match && os.find(o => match(txt(o)))) || (allowAdd && os.find(o => txt(o) === `Add and select "${value}"`)) || null; };
    const pick = await until(choose);
    if (!pick) { const seen = options().map(o => o.textContent.trim()).filter(t => !/^No options/i.test(t)).slice(0, 5); set(el, ''); el.dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape', bubbles: true, composed: true})); touch(el); return {status: 'needs_you', note: seen.length ? `Not in the site's list. It shows: ${seen.join(' / ')}` : 'No matching option; choose on the page'}; }
    const label = pick.textContent.trim(); studioPress(pick, 'option'); await sleep(150); touch(el);
    const shown = (await until(() => el.value && el.value, 1500)) || '';
    const want = label.startsWith('Add and select "') ? value : label;
    return shown.replace(/\s+/g, ' ').trim() === want.replace(/\s+/g, ' ').trim() ? {status: 'filled', value: want, note: label.startsWith('Add and select') ? 'Not in the site list; added as written' : undefined} : {status: 'changed', note: `Page shows "${shown}"`};
  };
  // react-datepicker month picker (Kula, dateFormat "MMM YYYY"): open, step the year, click "Choose <Month> <Year>".
  const date = async (trigger, ym) => {
    if (!trigger) return {status: 'needs_you', note: 'Date field not found'};
    const [y, m] = ym.split('-').map(Number), label = `Choose ${MONTH_NAMES[m - 1]} ${y}`, shownWant = `${MONTH_NAMES[m - 1].slice(0, 3)} ${y}`;
    if (trigger.value.trim()) return {status: 'kept', value: trigger.value.trim(), note: trigger.value.trim() === shownWant ? undefined : `Already set; your facts say ${shownWant}`};
    studioPress(trigger, 'option'); trigger.focus();
    const picker = await until(() => [...document.querySelectorAll('.react-datepicker')].find(p => studioVisible(p)), 2000);
    if (!picker) return {status: 'needs_you', note: 'The date picker did not open'};
    for (let n = 0; n < 80; n++) {
      const year = Number(picker.querySelector('.react-datepicker-year-header, .react-datepicker__current-month')?.textContent.match(/\d{4}/)?.[0]);
      if (year === y || !year) break;
      studioPress(picker.querySelector(`[aria-label="${year > y ? 'Previous' : 'Next'} Year"]`), 'option'); await sleep(30);
    }
    const opt = picker.querySelector(`[aria-label="${label}"]`);
    if (!opt || opt.getAttribute('aria-disabled') === 'true') { document.dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape', bubbles: true, composed: true})); return {status: 'needs_you', note: `${shownWant} can't be chosen in this picker`}; }
    studioPress(opt, 'option'); await sleep(120); touch(trigger);
    const shown = await until(() => trigger.value.trim() === shownWant && trigger.value, 1500);
    return shown ? {status: 'filled', value: shownWant} : {status: 'changed', note: `Page shows "${trigger.value}"`};
  };
  const dateIn = (b, which) => [...(b?.querySelectorAll('[role="group"]') || [])].find(g => new RegExp(`^${which}\\s*date`, 'i').test(g.querySelector('label')?.textContent.trim() || ''))?.querySelector('.kula-date-field-input-trigger');
  const city = loc => { const [c, r] = String(loc || '').split(',').map(x => x.trim()); const region = US_STATES[r] || r; return {c, region}; };
  const place = async (el, loc, missing) => { if (el?.value.trim()) return {status: 'kept', value: el.value.trim()}; const {c, region} = city(loc); return c ? search(el, c, {match: o => o.startsWith(`${c}, `) && (o.includes(`, ${region},`) || o.endsWith(`, ${region}`))}) : {status: 'needs_you', note: missing}; };

  const SECTIONS = [
    {sec: 'education', heading: 'Education', entries: profile.education || [], key: e => e.institution, keyField: 'institution',
     fields: async (i, e) => ({
       institution: await search(field('education', i, 'institution'), e.institution, {allowAdd: true}),
       degree: await search(field('education', i, 'degree'), e.degreeLevel, {match: t => new RegExp(`^${e.degreeLevel.replace("'", "'?")}s? degree or equivalent$`, 'i').test(t) || new RegExp(`^${e.degreeLevel.replace("'", "'?")} or equivalent$`, 'i').test(t)}),
       discipline: await search(field('education', i, 'discipline'), e.areaChoice || e.area, {allowAdd: true}),
       location: await place(field('education', i, 'location'), e.locationChoice || e.location, 'No school location in your facts (profile.json education.*.location)'),
     })},
    // "Software Engineer" on the page is your "Software Engineer (Volunteer)" entry: it gets the label, never a second
    // entry (a site reading the resume may drop it).
    {sec: 'experience', heading: 'Experience', entries: profile.work || [], key: e => `${e.company} ${e.title}`, keyField: 'company',
     fields: async (i, e) => {
       const t = field('experience', i, 'title'); const r = {};
       if (t.value.trim() && !studioUnlabeled(t.value, e.title)) r.title = {status: 'kept', value: t.value.trim()}; else { set(t, e.title); touch(t); r.title = t.value === e.title ? {status: 'filled', value: e.title} : {status: 'changed', note: `Page shows "${t.value}"`}; }
       r.company = await search(field('experience', i, 'company'), e.company, {allowAdd: true});
       r.location = await place(field('experience', i, 'location'), e.locationChoice || e.location, 'No location in your facts');
       const sm = field('experience', i, 'summary');
       if (sm && e.summary) { if (sm.value.trim()) r.summary = {status: 'kept', note: sm.value === e.summary ? undefined : 'Already had text; left as is'}; else { set(sm, e.summary); touch(sm); r.summary = sm.value === e.summary ? {status: 'filled', value: 'resume bullets'} : {status: 'needs_you', note: 'The page did not keep the text'}; } }
       return r;
     }},
  ];

  const sections = [];
  for (const S of SECTIONS) {
    const report = {section: S.heading, entries: []};
    // Entries already on the page (filled by you or by the site's resume parsing): matched by their key field, kept.
    const taken = new Map();
    for (const i of indices(S.sec)) { const v = norm(field(S.sec, i, S.keyField)?.value); const hit = S.entries.findIndex((e, k) => !taken.has(k) && v && norm(S.sec === 'experience' ? e.company : S.key(e)) === v && (S.sec !== 'experience' || norm(field(S.sec, i, 'title')?.value) === norm(e.title) || studioUnlabeled(field(S.sec, i, 'title')?.value, e.title))); if (hit >= 0) taken.set(hit, i); }
    for (let k = 0; k < S.entries.length; k++) {
      const e = S.entries[k], label = S.sec === 'education' ? `${e.institution} (${e.degreeLevel})` : `${e.title} · ${e.company}`;
      // A matched entry keeps every value already in it; only its empty fields are filled (e.g. after resume parsing).
      let i = taken.has(k) ? taken.get(k) : indices(S.sec).find(n => ![...taken.values()].includes(n) && !norm(field(S.sec, n, S.keyField)?.value)), added = false;
      // The same employer under another title, matching none of your roles: likely this one, read from your resume. Adding
      // it again would list it twice, so it's yours to check (6.4).
      if (!taken.has(k) && S.sec === 'experience') { const other = indices(S.sec).find(n => ![...taken.values()].includes(n) && norm(field(S.sec, n, 'company')?.value) === norm(e.company));
        if (other !== undefined) { taken.set(k, other); report.entries.push({label, status: 'needs_you', note: STUDIO_SAME_JOB(e.company), open: [STUDIO_SAME_JOB(e.company)], fields: {}}); continue; } }
      if (i === undefined && !taken.has(k)) {
        const before = indices(S.sec), btn = addButton(S.heading);
        if (!btn) { report.entries.push({label, status: 'needs_you', note: `No "Add" button for ${S.heading}`, fields: {}}); break; }
        studioPress(btn, 'add');
        i = await until(() => indices(S.sec).find(n => !before.includes(n)), 2500);
        if (i === undefined) { report.entries.push({label, status: 'needs_you', note: 'The new entry did not appear', fields: {}}); break; }
        added = true;
      }
      taken.set(k, i);
      const fields = await S.fields(i, e);
      const b = box(S.sec, i);
      fields.start = e.start ? await date(dateIn(b, 'start'), e.start) : {status: 'needs_you', note: 'No start date in your facts'};
      fields.end = e.end ? await date(dateIn(b, 'end'), e.end) : {status: 'skipped', note: 'Current role: no end date'};
      const open = Object.entries(fields).filter(([, f]) => f.status === 'needs_you' || f.status === 'changed');
      const all = Object.values(fields).filter(f => f.status !== 'skipped');
      // Values the site's list lacks: the panel asks once what to pick instead (saved as a "Site list choice").
      const choose = [['discipline', e.area], ['location', e.location]].filter(([n, v]) => v && fields[n]?.status === 'needs_you').map(([field, value]) => ({field, value}));
      report.entries.push({label, index: i, status: open.length ? 'partial' : all.every(f => f.status === 'kept') ? 'kept' : 'filled', open: open.map(([n, f]) => `${n}: ${f.note || f.status}`), fields, ...(choose.length ? {choose} : {})});
      if (!Object.values(fields).some(f => f.status === 'filled' || f.status === 'kept')) {
        // Nothing stuck: remove the entry we added so a blank entry can't block submission, and add no more.
        const rm = added && [...(b?.querySelectorAll('button') || [])].find(x => /remove|delete/i.test(`${x.getAttribute('aria-label') || ''} ${x.textContent}`));
        if (rm) { studioPress(rm, 'add'); report.entries[report.entries.length - 1].note = 'Removed the empty entry it added'; }
        break;
      }
    }
    sections.push(report);
  }
  return {ok: true, sections};
};
// Greenhouse employment dates belong to each role, never to the education date slots.
const greenhouseWork = async (entries, {set, touch, until, sleep}) => {
  const {form} = studioFields();
  const boxes = () => [...(form?.querySelectorAll(GH_WORK) || [])];
  // The control, never its label: Greenhouse's labels now carry ids too ("company-name-0-label"), and the label
  // came first, so every value went to a label and nothing was typed while each entry read as done.
  const field = (b, key) => b.querySelector(`:is(input, textarea, select)[id^="${key}-"]:not([type=hidden])`);
  const report = {section: 'Experience', entries: []}, used = new Set();
  const key = b => field(b, 'company-name')?.id;
  for (const e of entries) {
    const label = `${e.title} · ${e.company}`;
    const same = b => studioNorm(field(b, 'company-name')?.value) === studioNorm(e.company)
      && (!field(b, 'title')?.value || studioNorm(field(b, 'title').value) === studioNorm(e.title)
        || globalThis.studioUnlabeled(field(b, 'title').value, e.title));
    let b = boxes().find(b => !used.has(key(b)) && same(b));
    // An earlier Fill may already have put education dates in this otherwise unnamed entry.
    // Reuse it, preserve those values, and flag any mismatch with the role's dates below.
    if (!b) { const other = boxes().find(b => !used.has(key(b)) && studioNorm(field(b, 'company-name')?.value) === studioNorm(e.company)
        && !entries.some(o => o !== e && studioNorm(o.company) === studioNorm(e.company) && (studioNorm(field(b, 'title')?.value) === studioNorm(o.title) || globalThis.studioUnlabeled(field(b, 'title')?.value, o.title))));
      if (other) { used.add(key(other)); report.entries.push({label, status: 'needs_you', note: STUDIO_SAME_JOB(e.company), open: [STUDIO_SAME_JOB(e.company)], fields: {}}); continue; } }
    if (!b) b = boxes().find(b => !used.has(key(b)) && !field(b, 'company-name')?.value && !field(b, 'title')?.value);
    if (!b) {
      const before = boxes().length;
      const add = form?.querySelector('.employment--container button.add-another-button');
      if (add) {
        studioPress(add, 'add');
        await until(() => boxes().length > before);
        b = boxes()[before];
      }
    }
    if (!b) { report.entries.push({label, status: 'needs_you', note: 'Add an empty employment entry on the page', fields: {}}); continue; }
    used.add(key(b));
    const values = {}, missing = [];
    const put = (key, value) => {
      const el = field(b, key);
      if (!el) missing.push(`${key}: field not found`);
      else if (value) values[el.id] = value;
      else if (!el.value) missing.push(`${key}: not in your facts`);
    };
    const title = field(b, 'title');
    if (title && globalThis.studioUnlabeled(title.value, e.title)) { set(title, e.title); touch(title); }
    put('company-name', e.company); put('title', e.title);
    for (const [which, date] of [['start', e.start], ['end', e.end]]) {
      if (which === 'end' && e.current) continue;
      const [year, month] = (date || '').split('-');
      put(`${which}-date-year`, year);
      put(`${which}-date-month`, MONTH_NAMES[Number(month) - 1]);
    }
    const current = b.querySelector('input[name^="current-role-"]');
    if (current && e.current && !current.checked) { studioPress(current, 'option'); await sleep(60); }
    const r = await globalThis.studioFill({values, fieldIds: Object.keys(values), exact: Object.keys(values), skipFiles: true, settleMs: 60});
    if (!r?.ok) {
      report.entries.push({label, status: 'needs_you', note: r?.note || r?.error || 'The form changed; check the page', fields: {}});
      break;
    }
    for (const f of r.fields) if (f.status === 'kept' && studioNorm(f.value) !== studioNorm(values[f.id])) {
      f.status = 'needs_you'; f.note = `Kept your entry; your facts say "${values[f.id]}". Review this field.`;
    }
    if (current && current.checked !== !!e.current) missing.push('Current role: differs from your facts; review on the page');
    const fields = Object.fromEntries(r.fields.map(f => [f.id, f]));
    const open = [...missing, ...r.fields.filter(f => !['filled', 'kept'].includes(f.status)).map(f => `${f.label}: ${f.note || f.status}`)];
    report.entries.push({label, fields, open, status: open.length ? 'partial' : r.summary.filled ? 'filled' : 'kept'});
  }
  return {ok: true, sections: [report]};
};

// Ashby's Education History: one entry box per school, each with a school search, Degree and Field of Study boxes,
// and month + year selects for Start and End. The entries repeat the same element ids, so each is found by its box.
// Same rules as Kula's: an entry already naming the school is kept (only its empty parts filled), else an empty entry
// is reused, else "+ Add Education" is pressed once; so a second Fill adds nothing. The school is picked from Ashby's
// list (same name, and the country your facts give); not listed, it is left for you.
const ashbyEducation = async (widget, entries, {set, touch, until, sleep}) => {
  const norm = studioNorm, boxes = () => [...widget.querySelectorAll('.ashby-application-form-input-education-entry')];
  const schoolBox = i => boxes()[i]?.querySelector('input[role="combobox"]');
  const country = loc => { const last = String(loc || '').split(',').pop().trim(); return US_STATES[last] || Object.values(US_STATES).includes(last) ? 'United States' : last; };
  const school = async (el, e) => {
    if (!el) return {status: 'needs_you', note: 'Field not found'};
    if (el.value.trim()) return {status: 'kept', value: el.value.trim()};
    const name = e.institutionChoice || e.institution, where = country(e.location);
    el.focus(); set(el, name);
    const options = () => [...document.querySelectorAll('[role="listbox"] [role="option"]')].filter(studioVisible).map(o => { const [n = '', c = ''] = [...o.querySelectorAll('span')].map(s => s.textContent.trim()); return {o, n, c}; });
    const pick = await until(() => { const same = options().filter(x => norm(x.n) === norm(name)); return same.find(x => x.c === where) || (same.length === 1 ? same[0] : null); });
    if (!pick) { const seen = options().map(x => `${x.n} (${x.c})`).slice(0, 5); set(el, ''); el.dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape', bubbles: true, composed: true})); touch(el);
      return {status: 'needs_you', note: seen.length ? `Not in the site's list. It shows: ${seen.join(' / ')}` : 'No matching school; choose on the page'}; }
    studioPress(pick.o, 'option'); await sleep(150); touch(el);
    const shown = (await until(() => el.value, 1500)) || '';
    return norm(shown) === norm(pick.n) ? {status: 'filled', value: pick.n} : {status: 'changed', note: `Page shows "${shown}"`};
  };
  // Ashby saves an entry when a box loses focus, from its last render: the blur waits for the page to redraw.
  const text = async (el, v) => {
    if (!el) return {status: 'needs_you', note: 'Field not found'};
    if (el.value.trim()) return {status: 'kept', value: el.value.trim()};
    if (!v) return {status: 'needs_you', note: 'Not in your facts'};
    el.focus(); set(el, v); await sleep(60); touch(el);
    return el.value === v ? {status: 'filled', value: v} : {status: 'changed', note: `Page shows "${el.value}"`};
  };
  const choose = (sel, v) => { Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(sel, v); sel.dispatchEvent(new Event('change', {bubbles: true})); return sel.value === v; };
  const date = async (b, which, ym) => {
    const [m, y] = [...(b?.querySelector(`[id$="-${which}Date"]`)?.querySelectorAll('select') || [])];
    if (!m || !y) return {status: 'needs_you', note: 'Date field not found'};
    if (m.value || y.value) return {status: 'kept', value: `${m.selectedOptions[0]?.text || ''} ${y.value}`.trim()};
    if (!ym) return {status: 'needs_you', note: `No ${which} date in your facts`};
    const [yy, mm] = ym.split('-').map(Number), want = `${MONTH_NAMES[mm - 1]} ${yy}`;
    // Year first: a month chosen alone is saved with this year.
    const ok = choose(y, String(yy)); await sleep(60); const okM = choose(m, String(mm)); await sleep(60); touch(m);
    return ok && okM ? {status: 'filled', value: want} : {status: 'needs_you', note: `${want} can't be chosen here`};
  };
  const report = {section: 'Education', entries: []}, taken = new Map();
  // Entries already on the page (yours, or a Fill before this one), matched by school: kept.
  boxes().forEach((b, i) => { const v = norm(schoolBox(i)?.value); const k = v ? entries.findIndex((e, k) => !taken.has(k) && [e.institution, e.institutionChoice].some(n => n && norm(n) === v)) : -1; if (k >= 0) taken.set(k, i); });
  for (let k = 0; k < entries.length; k++) {
    const e = entries[k], label = `${e.institution} (${e.degreeLevel})`, used = () => [...taken.values()];
    let i = taken.has(k) ? taken.get(k) : boxes().findIndex((b, n) => !used().includes(n) && !schoolBox(n)?.value.trim()), added = false;
    if (i < 0) {
      const before = boxes().length, btn = [...widget.querySelectorAll('button')].find(b => /^\+?\s*add education$/i.test(b.textContent.trim()) && studioVisible(b));
      if (!btn) { report.entries.push({label, status: 'needs_you', note: 'No "Add Education" button', fields: {}}); break; }
      studioPress(btn, 'add');
      if (!(await until(() => boxes().length > before, 2500))) { report.entries.push({label, status: 'needs_you', note: 'The new entry did not appear', fields: {}}); break; }
      i = before; added = true;
    }
    taken.set(k, i);
    const b = () => boxes()[i];
    const fields = {school: await school(schoolBox(i), e)};
    fields.degree = await text(b()?.querySelector('input[id$="-degree"]'), e.degree);
    fields.major = await text(b()?.querySelector('input[id$="-major"]'), e.area);
    fields.start = await date(b(), 'start', e.start);
    fields.end = e.end ? await date(b(), 'end', e.end) : {status: 'skipped', note: 'No end date in your facts: tick "Still Student?" on the page if you are'};
    const open = Object.entries(fields).filter(([, f]) => f.status === 'needs_you' || f.status === 'changed'), all = Object.values(fields).filter(f => f.status !== 'skipped');
    report.entries.push({label, index: i, status: open.length ? 'partial' : all.every(f => f.status === 'kept') ? 'kept' : 'filled', open: open.map(([n, f]) => `${n}: ${f.note || f.status}`), fields});
    if (!Object.values(fields).some(f => f.status === 'filled' || f.status === 'kept')) {
      // Nothing stuck: an entry this Fill added is deleted again, so a blank entry can't block submitting; add no more.
      const rm = added && b()?.querySelector('.ashby-application-form-input-education-entry-delete');
      if (rm) { studioPress(rm, 'add'); report.entries[report.entries.length - 1].note = 'Removed the empty entry it added'; }
      break;
    }
  }
  return {ok: true, sections: [report]};
};
// ---- Step 10: sign-up walls. Workday's Sign In / Create Account (one account per company site), from the shared
// login in Keychain. Only the named fields are touched: never Workday's hidden "beecatcher" trap field. A CAPTCHA
// stops and hands to you. {} = look only; {find, want} = open that page of the two and check its button is there,
// typing nothing (so "create started" is saved between this and the press): {status: 'ready'}; {login, want} = sign in or
// create; {code} = type the emailed code and press Verify; {entered} = the code is already in, press Verify.
// A result says `did` only once its button was pressed: without it, nothing was.
// What a site's message after a press means, one reading for every site and for a page read again after it reloaded (
// the reloaded page had its own, which took Uline's "An email has been sent to you. Please verify your account." for an
// error). activated: the account is there and proven, so sign in; not "it already existed", which drops its password.
globalThis.studioAccountSays = p => /already (exists|in use|registered|have an account)|account with this e-?mail/i.test(p) ? 'exists'
  : /(wrong|incorrect|invalid|not valid|not recogni[sz]ed).{0,30}(e-?mail|password|credentials|sign ?in|login|user)|password.{0,20}(incorrect|invalid)|locked/i.test(p) ? 'bad_login'
  : /account (has been |was |is |has )?(already |now )?(been )?(activated|verified)|activated successfully/i.test(p) ? 'activated'
  : !/\breset\b/i.test(p) && /(e-?mail|link).{0,40}(has been |was )?sent|sent.{0,30}e-?mail|verify your (e-?mail|account)|check your (e-?mail|inbox)/i.test(p) ? 'verify_email' : '';
// Proof that you're signed in: the application itself, or a control only a signed-in page has. No password box isn't proof.
globalThis.studioSignedIn = () => !![...document.querySelectorAll('input[type="password"]')].every(p => !studioVisible(p)) && !studioEmailFirst()
  && (!!studioFields().form || studioDeep(document, 'a, button, [role="button"], [role="menuitem"]').some(e => studioVisible(e) && /^(sign ?out|log ?out|my (account|profile|applications)|candidate home)$/i.test(studioWords(e))));
// A sign-in that asks for the email first and the password on the next page: one box, a Next-like button, and words that
// say it's a sign-in. Never a page with an application, an upload or an Apply button, nor a newsletter's box.
const studioEmailFirst = () => {
  if ([...document.querySelectorAll('input[type="password"], input[type="file"]')].some(studioVisible) || studioCodeBoxes() || studioFields().form || studioApplyButton()) return null;
  const typed = i => studioVisible(i) && !['hidden', 'submit', 'button', 'image', 'reset', 'checkbox', 'radio'].includes(i.type);
  for (const el of [...document.querySelectorAll('input')].filter(typed)) {
    if (el.type !== 'email' && !/e-?mail|user ?name|login id/i.test(`${studioLabel(el)} ${el.name} ${el.id} ${el.placeholder} ${el.autocomplete}`)) continue;
    const box = el.form || el.closest('[role="dialog"], section, main') || document.body;
    if ([...box.querySelectorAll('input, select, textarea')].filter(typed).length !== 1 || (box.matches('form') && studioLookalike(box))) continue;
    const button = [...box.querySelectorAll('button, input[type="submit"]')].find(b => studioVisible(b) && /^(next|continue|sign in|log ?in|continue with e-?mail)$/i.test(studioWords(b)));
    const heads = [document.title, ...[...document.querySelectorAll('h1, h2, h3, legend')].filter(studioVisible).map(h => h.innerText), button ? studioWords(button) : ''].join(' ');
    if (button && /\b(sign[ -]?in|log[ -]?in|(create|your) (an |your |a )?(candidate |careers? )?(account|profile))\b/i.test(heads)) return {el, button, box};
  }
  return null;
};
// "By continuing, you agree to ..." with no box: pressing the button would be the agreement, so it's yours (plan §9, 2).
const studioImpliedTerms = box => { const around = box.parentElement && box.parentElement.innerText.length < 3000 ? box.parentElement : box;
  return /\bby\s+(clicking|pressing|selecting|tapping|continuing|proceeding|creating|signing up|registering|submitting)\b[^.\n]{0,120}\b(agree|accept|consent|acknowledge)/i.exec(around.innerText)?.[0].slice(0, 100) || ''; };
// The site's own password limits, read before a password is made: how long, and which symbols. unclear: they don't add up.
const studioPasswordRules = (box, inputs) => {
  const text = `${box.innerText} ${inputs.map(i => `${i.title} ${i.placeholder} ${(i.getAttribute('aria-describedby') || '').split(/\s+/).filter(Boolean).map(id => studioById(i, id)?.textContent || '').join(' ')}`).join(' ')}`;
  const n = re => Number(re.exec(text)?.[1]) || 0, range = /(\d{1,2})\s*(?:-|–|to|and)\s*(\d{1,3})\s*char/i.exec(text);
  const mins = [Number(range?.[1]) || 0, n(/(?:at least|min(?:imum)?(?: length)?(?: of)?:?)\s*(\d{1,2})\s*char/i), ...inputs.map(i => i.minLength)].filter(x => x > 0);
  const maxs = [Number(range?.[2]) || 0, n(/(?:max(?:imum)?(?: length)?(?: of)?:?|at most|no more than|up to|not exceed)\s*(\d{1,3})\s*char/i), ...inputs.map(i => i.maxLength)].filter(x => x > 0);
  const none = /\b(no|without|(?:not|cannot|can't|don't) (?:contain|include|use|have)(?: any)?) (?:special characters?|symbols?|punctuation)|(?:letters and numbers|alphanumeric)(?: characters)? only|only (?:letters and numbers|alphanumeric)/i.test(text);
  const listed = /(?:special characters?|symbols?)[^.\n]{0,40}?[:(]\s*((?:[^\w\s]\s*){2,})/i.exec(text)?.[1].replace(/[\s,()"'`\\]/g, '') || '';
  const min = Math.max(0, ...mins), max = maxs.length ? Math.min(...maxs) : 0;
  return {...(min ? {min} : {}), ...(max ? {max} : {}), ...(none ? {symbols: ''} : listed ? {symbols: [...new Set(listed)].join('').slice(0, 40)} : {}), ...(max && (max < 8 || min > max) ? {unclear: true} : {})};
};
globalThis.studioAccount = async function studioAccount({login, want = 'signIn', find = false, code, entered = false, email, wait = 10000} = {}) {
  if (!/(^|\.)myworkday(jobs|site)?\.com$/.test(location.hostname)) return studioSignup({login, want, find, code, entered, email, wait});
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const until = async (f, ms = wait) => { for (let t = 0; t < ms; t += 150) { const v = f(); if (v) return v; await sleep(150); } return f(); };
  const q = name => { const e = document.querySelector(`[data-automation-id="${name}"]`); return e && studioVisible(e) ? e : null; };
  const anyPassword = () => [...document.querySelectorAll('input[type="password"]')].some(studioVisible);
  const codeInput = () => [...document.querySelectorAll('input')].find(i => studioVisible(i) && i.type !== 'password' && (i.autocomplete === 'one-time-code' ||
    /verification code|one[- ]time|passcode|security code|enter (the )?code|^code$/i.test(`${studioLabel(i)} ${i.placeholder || ''} ${i.getAttribute('aria-label') || ''}`.trim())));
  const captcha = studioCaptcha;
  // Workday's submit buttons are aria-hidden under the click_filter overlay, so they're found by presence, not visibility.
  const has = name => !!document.querySelector(`[data-automation-id="${name}"]`);
  const view = () => q('verifyPassword') ? 'create' : q('email') && has('signInSubmitButton') ? 'signIn' : q('SignInWithEmailButton') ? 'chooser' : codeInput() || studioCodeBoxes() ? 'code' : anyPassword() ? 'other' : 'none';
  const text = () => (q('signInContent') || document.body).innerText;
  const problem = () => [...document.querySelectorAll('[data-automation-id="errorMessage"], [data-automation-id*="rrorMessage"], [role="alert"]')].filter(studioVisible).map(e => e.innerText.trim()).filter(Boolean).join(' ');
  const setv = (el, v) => { el.focus(); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, v); el.dispatchEvent(new Event('input', {bubbles: true, composed: true})); el.dispatchEvent(new Event('change', {bubbles: true})); el.blur(); el.dispatchEvent(new FocusEvent('focusout', {bubbles: true, composed: true})); };
  // Workday puts a transparent "click_filter" over its submit buttons; the click has to land there.
  // The guard checks the button itself; the events land on its click_filter overlay.
  const press = el => { const f = el.parentElement?.querySelector('[data-automation-id="click_filter"]') || el; studioPress(el, 'account', {target: {click: () => { for (const t of ['pointerdown', 'mousedown', 'pointerup', 'mouseup']) f.dispatchEvent(new MouseEvent(t, {bubbles: true})); f.click(); }}}); };
  const checkEmail = () => /(verify|verification|activate|confirm).{0,60}(e-?mail|account)|check your (e-?mail|inbox)|sent (you )?an? (verification )?e-?mail/i.test(text()) && !has('signInSubmitButton') && !has('createAccountSubmitButton');
  const outcome = async (codeSent = false, created = false) => {
    let back = 0;
    const r = await until(() => {
      if (captcha()) return 'captcha';
      const p = problem(), says = globalThis.studioAccountSays(p);
      if (says) return says;
      if (p) return `error:${p}`;
      if (codeInput() || studioCodeBoxes()) return codeSent ? null : studioNotEmail() ? 'phone_code' : 'code'; // after a code: wait for its box to go
      if (checkEmail()) return 'verify_email';
      if (view() === 'none') return 'done';
      // Create went through and Workday shows its Sign In, saying nothing (Clemson, MDT, Deluxe): 2 seconds for a message.
      if (created && view() === 'signIn' && (back += 150) > 2000) return 'signin_shown';
      return null;
    });
    return r ? (r.startsWith('error:') ? {status: 'error', note: r.slice(6).slice(0, 300)} : r === 'phone_code' ? {status: r, note: studioNotEmail()} : {status: r}) : {status: 'error', note: 'The page did not respond after the click.'};
  };

  if (captcha()) return {status: 'captcha'};
  if (code || entered) {
    const el = codeInput() || studioCodeBoxes()?.inputs[0];
    if (!el) return entered ? outcome(true) : {status: 'error', note: 'No code box on the page.'}; // the site took the code by itself
    if (studioNotEmail()) return {status: 'phone_code', entered: false, note: studioNotEmail()}; // never pressed for one either
    if (!entered) { const typed = await globalThis.studioCode({code}); if (typed.status !== 'filled') return typed; }
    const btn = [...(el.form || el.closest('section, [role="dialog"], main, body')).querySelectorAll('button')].find(b => studioVisible(b) && /verify|submit|continue|confirm|next/i.test(b.innerText));
    if (btn) press(btn);
    return outcome(true);
  }
  let v = view();
  if (!(login || find) || v === 'none' || v === 'other' || v === 'code') return {status: v === 'none' ? 'none' : 'wall', view: v, problem: problem(), ...(v === 'none' && checkEmail() ? {checkEmail: true} : {}),
    ...(v === 'code' && studioNotEmail() ? {notEmail: studioNotEmail()} : {})};
  if (v === 'chooser') { studioPress(q('SignInWithEmailButton'), 'account'); v = await until(() => view() !== 'chooser' && view(), 5000); }
  if (want === 'create' && v === 'signIn') { studioPress(q('createAccountLink'), 'account'); v = await until(() => view() === 'create' && 'create', 5000) || view(); }
  if (want === 'signIn' && v === 'create') { studioPress(q('signInLink'), 'account'); v = await until(() => view() === 'signIn' && 'signIn', 5000) || view(); }
  if (v !== 'create' && v !== 'signIn') return {status: 'error', note: `Unexpected sign-in page (${v}).`};
  // The other page of the pair didn't open (Lowe's: Create Account didn't switch, and the new password was then
  // tried as a sign-in, which the site refused): stop rather than try a password on the wrong page.
  if (v !== want) return {status: 'error', note: want === 'create' ? "The site's Create Account page didn't open. If you already have an account there, sign in yourself; otherwise create it, then press Fill." : "The site's Sign In page didn't open. Sign in yourself, then press Fill."};
  if (captcha()) return {status: 'captcha'};
  // Looked for before anything is typed, and again after (the page may redraw it).
  const button = () => document.querySelector(`[data-automation-id="${v === 'create' ? 'createAccountSubmitButton' : 'signInSubmitButton'}"]`);
  if (!button()) return {status: 'error', note: 'No submit button found.'};
  if (find) return {status: 'ready', view: v};
  setv(q('email'), login.email); setv(q('password'), login.password);
  if (v === 'create') {
    setv(q('verifyPassword'), login.password);
    const agree = document.querySelector('[data-automation-id="createAccountCheckbox"]'); // the site's own consent box for the account
    if (agree && !agree.checked) studioPress(agree, 'account');
  }
  const submit = button();
  if (!submit) return {status: 'error', note: 'No submit button found.'};
  press(submit);
  return {...(await outcome(false, v === 'create')), did: v};
};
// ---- Sign-up walls on any other site (owner's decision any site behind an email sign-up). A page is a sign-in or
// sign-up only while it shows a password box (or, after one, the code box). Filled: the email (and a confirm-email box),
// the password from Keychain (and its confirm box), and your first and last name from profile.json. Anything else it
// requires, a terms or consent box included, stops for you; so does a CAPTCHA, and a page that only offers Google,
// LinkedIn or Apple. Same answers as Workday's: {status, view}, then {status: done | code | verify_email | exists |
// bad_login | captcha | error, note}.
const studioSignup = async ({login, want = 'signIn', find = false, code, entered = false, email, wait = 10000} = {}) => {
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const until = async (f, ms = wait) => { for (let t = 0; t < ms; t += 150) { const v = f(); if (v) return v; await sleep(150); } return f(); };
  const pws = () => [...document.querySelectorAll('input[type="password"]')].filter(studioVisible);
  const codeEl = () => studioCodeBoxes()?.inputs[0];
  const area = () => { const p = pws()[0] || codeEl(); return p ? (p.form || p.closest('[role="dialog"], section, main') || document.body) : document.body; };
  const say = el => `${studioLabel(el)} ${el.name || ''} ${el.id || ''} ${el.placeholder || ''} ${el.getAttribute('aria-label') || ''} ${el.autocomplete || ''}`.toLowerCase();
  const inputs = c => [...c.querySelectorAll('input, select, textarea')].filter(i => studioVisible(i) && !['hidden', 'submit', 'button', 'image', 'reset'].includes(i.type));
  const buttons = c => [...c.querySelectorAll('button, input[type="submit"], [role="button"], a[href]')].filter(studioVisible);
  const words = b => (b.innerText || b.value || '').replace(/\s+/g, ' ').trim();
  const sso = () => buttons(document).some(b => /^(sign in|continue|log in|sign up) with (google|linkedin|apple|microsoft|facebook)$/i.test(words(b)));
  const view = () => {
    const p = pws(); if (!p.length) return codeEl() ? 'code' : studioEmailFirst() ? 'email' : sso() ? 'sso' : 'none';
    const heads = buttons(area()).concat([...area().querySelectorAll('h1, h2, h3, legend')]).map(words).join(' ').toLowerCase();
    return p.length >= 2 || /\b(create (an |your )?account|sign up|register)\b/.test(heads) && !/\b(sign in|log in)\b/.test(buttons(area()).filter(b => b.matches('button, input')).map(words).join(' ').toLowerCase()) ? 'create' : 'signIn';
  };
  const problem = () => [...document.querySelectorAll('[role="alert"], [aria-live="assertive"], [class*="error" i]:not(input):not(label)')].filter(studioVisible).map(e => e.innerText.trim()).filter(t => t && t.length < 300).join(' ');
  const setv = (el, v) => { el.focus(); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, v); el.dispatchEvent(new Event('input', {bubbles: true, composed: true})); el.dispatchEvent(new Event('change', {bubbles: true})); el.blur(); el.dispatchEvent(new FocusEvent('focusout', {bubbles: true, composed: true})); };
  const checkEmail = () => !pws().length && /(verify|verification|activate|confirm).{0,60}(e-?mail|account)|check your (e-?mail|inbox)|sent (you )?an? (verification |confirmation )?(e-?mail|link)/i.test(document.body.innerText);
  const outcome = async (before, codeSent = false, created = false) => {
    let back = 0;
    const r = await until(() => {
      if (studioCaptcha()) return 'captcha';
      const p = problem(); const fresh = p && p !== before ? p : '';
      const says = globalThis.studioAccountSays(fresh); if (says) return says;
      if (fresh) return `error:${fresh}`;
      if (codeEl()) return codeSent ? null : studioNotEmail() ? 'phone_code' : 'code';
      if (checkEmail()) return 'verify_email';
      if (!pws().length && !codeEl()) return 'done';
      if (created && view() === 'signIn' && (back += 150) > 2000) return 'signin_shown';
      return null;
    });
    return r ? (r.startsWith('error:') ? {status: 'error', note: r.slice(6).slice(0, 300)} : r === 'phone_code' ? {status: r, note: studioNotEmail()} : {status: r}) : {status: 'error', note: 'The page did not respond after the click.'};
  };
  if (studioCaptcha()) return {status: 'captcha'};
  if (code || entered) {
    if (entered && !codeEl()) return outcome(problem(), true); // the site took the code by itself
    if (studioNotEmail()) return {status: 'phone_code', entered: false, note: studioNotEmail()}; // never pressed for one either
    if (!entered) { const typed = await globalThis.studioCode({code}); if (typed.status !== 'filled') return typed; }
    // Found loosely and pressed through the guard, which refuses anything but a verify-like button (an application's
    // "Submit application" beside Greenhouse's code box comes back refused).
    const before = problem(), btn = buttons(area()).find(b => b.matches('button, input') && /verify|submit|continue|confirm|next/i.test(words(b)));
    if (!btn) return {status: 'error', note: 'No verify button beside the code box: press the page’s own button yourself.'};
    studioPress(btn, 'signup');
    return outcome(before, true);
  }
  let v = view();
  // Email first: only the email goes in and Next is pressed. The page that follows is checked from the start by Fill.
  if (v === 'email') {
    const {el, button: next, box} = studioEmailFirst(), words = box.innerText, implied = studioImpliedTerms(box);
    const passwordless = /(magic|sign-?in|log-?in) link|(e-?mail|send) you an? (link|code|one-time)|one-time (code|link|passcode)|without a password|no password/i.test(words);
    if (!email) return {status: 'wall', view: v, problem: problem(), ...(passwordless ? {passwordless: true} : {}), ...(implied ? {implied} : {})};
    if (studioCaptcha()) return {status: 'captcha'};
    setv(el, email);
    if (el.value !== email) return {status: 'error', note: 'The email did not stay in its box.'};
    const before = problem(); studioPress(next, 'signup');
    await until(() => pws().length || codeEl() || checkEmail() || (problem() && problem() !== before) || !studioVisible(el));
    if (studioCaptcha()) return {status: 'captcha'};
    const p = problem();
    return p && p !== before && !pws().length ? {status: 'error', note: p.slice(0, 300)} : {status: 'next'};
  }
  if (!(login || find) || v === 'none' || v === 'code' || v === 'sso') return {status: v === 'none' ? 'none' : 'wall', view: v, problem: problem(), ...(v === 'none' && checkEmail() ? {checkEmail: true} : {}),
    ...(v === 'code' && studioNotEmail() ? {notEmail: studioNotEmail()} : {})};
  // The other page of the pair: a "Create account" or "Sign in" link beside this form.
  const swap = re => { const b = buttons(document).find(x => re.test(words(x))); if (b) studioPress(b, 'signup'); return !!b; };
  if (want === 'create' && v === 'signIn' && swap(/^(create( an| your)? account|sign up|register|new user\??( create (an )?account| register| sign up)?)$/i)) v = await until(() => view() === 'create' && 'create', 6000) || view();
  if (want === 'signIn' && v === 'create' && swap(/^(sign in|log in|already have an account\??( sign in| log in)?)$/i)) v = await until(() => view() === 'signIn' && 'signIn', 6000) || view();
  // As on Workday: the other page didn't open, so never try a new password as a sign-in, or the other way round.
  if (v !== want) return {status: 'error', note: want === 'create' ? "The site's Create Account page didn't open. If you already have an account there, sign in yourself; otherwise create it, then press Fill." : "The site's Sign In page didn't open. Sign in yourself, then press Fill."};
  if (studioCaptcha()) return {status: 'captcha'};
  // The button comes first: with none, or one the guard would refuse, nothing is typed (optnation).
  const re = v === 'create' ? /^(create( an| my| your)? account|sign up|register|create|continue|next|submit)$/i : /^(sign in|log in|login|continue|next|submit)$/i;
  const button = () => buttons(area()).find(b => b.matches('button, input, [role="button"]') && re.test(words(b)));
  if (!button()) return {status: 'error', note: `No ${v === 'create' ? 'create-account' : 'sign-in'} button on this page.`};
  if ([...document.querySelectorAll('input[type="file"]')].some(studioVisible)) return {status: 'error', note: 'This page has an upload, so it may be an application: sign in on the page yourself, then press Fill.'};
  const c = area(), all = inputs(c), p = pws(), confirmish = /confirm|re-?enter|repeat|verify|again|retype/;
  const box = all.find(i => i.type !== 'password' && (i.type === 'email' || /e-?mail|user ?name|login id|username/.test(say(i))) && !confirmish.test(say(i)));
  // After an email-first page the email shows as text, or in a box that can't be changed: it has to be yours.
  const shown = mail => { const m = mail.toLowerCase(); return box && !box.disabled && !box.readOnly ? true : box ? box.value.trim().toLowerCase() === m
    : (c.innerText.toLowerCase().includes(m) || document.body.innerText.toLowerCase().includes(m) || [...c.querySelectorAll('input')].some(i => i.value.trim().toLowerCase() === m)); };
  if (!box && !p.length) return {status: 'error', note: 'No email or username box on this sign-in page.'};
  if (v === 'create') {
    const implied = studioImpliedTerms(c), ticked = all.find(i => i.type === 'checkbox' && i.checked && /\b(agree|accept|consent|terms)\b/i.test(studioLabel(i)));
    if (implied || ticked) return {status: 'terms', note: `Creating the account here means agreeing: "${implied || studioLabel(ticked).slice(0, 80)}". Read it, create the account on the page if you agree, then press Fill.`};
  }
  if (find) return {status: 'ready', view: v, ...(v === 'create' ? {rules: studioPasswordRules(c, p)} : {}), ...(box ? {} : {emailShown: true})};
  if (!shown(login.email)) return {status: 'error', note: box ? 'The email on this page isn’t the one of your saved account, so nothing was typed.' : 'No email or username box on this sign-in page.'};
  if (box && !box.disabled && !box.readOnly) setv(box, login.email);
  for (const i of all) if (i !== box && i.type !== 'password' && /e-?mail/.test(say(i)) && confirmish.test(say(i))) setv(i, login.email);
  setv(p[0], login.password); if (v === 'create') for (const x of p.slice(1)) setv(x, login.password);
  const cut = p.find(x => x.value !== login.password || x.validity.patternMismatch || x.validity.tooLong || x.validity.tooShort);
  if (cut) return {status: 'error', note: 'The password box here doesn’t take the saved password as it is, so nothing was pressed. Sign in or create the account on the page yourself, then press Fill.'};
  if (v === 'create') for (const i of all) { if (i.type === 'password' || i.type === 'checkbox' || i === box) continue;
    // A country the page chose by itself (often the first in its list) isn't your answer.
    if (i.tagName === 'SELECT' && /country/.test(say(i)) && !/code/.test(say(i)) && login.country) {
      const us = /^(us|usa|united states( of america)?)$/i, o = [...i.options].find(o => us.test(login.country) ? us.test(o.text.trim()) : o.text.trim().toLowerCase() === login.country.toLowerCase());
      if (o && i.value !== o.value) { i.value = o.value; i.dispatchEvent(new Event('input', {bubbles: true})); i.dispatchEvent(new Event('change', {bubbles: true})); }
      continue; }
    if (i.value || i.tagName === 'SELECT') continue;
    if (/first.?name|given.?name|fname/.test(say(i)) && login.firstName) setv(i, login.firstName);
    else if (/last.?name|surname|family.?name|lname/.test(say(i)) && login.lastName) setv(i, login.lastName);
    else if ((i.type === 'tel' || /\b(phone|mobile)\b/.test(say(i))) && !/code|ext/.test(say(i)) && login.phone) setv(i, login.phone.replace(/^\+?1[\s.-]*(?=\(?\d{3})/, '')); }
  // Anything else the form requires is yours: a terms or consent box is never ticked here.
  // A security question is open even with its first choice showing: the page picked that, not you.
  const must = i => i.required || i.getAttribute('aria-required') === 'true' || [...(i.labels || [])].some(l => /\*\s*$/.test(l.innerText.trim())); // studioLabel drops the star
  const open = inputs(c).filter(i => (must(i) && (i.type === 'checkbox' ? !i.checked : !i.value)) || (v === 'create' && /security question|secret question/.test(say(i))));
  if (open.length) return {status: open.some(i => i.type === 'checkbox') ? 'terms' : 'error', note: open.some(i => i.type === 'checkbox')
    ? `The sign-up asks you to accept "${(studioLabel(open.find(i => i.type === 'checkbox')) || 'its terms').slice(0, 80)}". Tick it on the page if you agree, press its button, then press Fill.`
    : `The sign-up also asks for ${open.map(i => `"${(studioLabel(i) || i.name || 'a field').slice(0, 40)}"`).join(', ')}. Fill ${open.length === 1 ? 'it' : 'them'} on the page, then press Fill.`};
  const btn = button();
  if (!btn) return {status: 'error', note: `No ${v === 'create' ? 'create-account' : 'sign-in'} button on this page.`};
  const before = problem(); studioPress(btn, 'signup');
  return {...(await outcome(before, false, v === 'create')), did: v};
};
globalThis.studioSignup = studioSignup;
globalThis.studioCaptchaShows = () => !!studioCaptcha();
globalThis.studioHasForm = () => !!studioFields().form; // is an application on this page?
// ---- Emailed codes. One box (autocomplete=one-time-code, or labelled code / passcode / OTP), or a row of one-character
// boxes (Greenhouse's 8 "security-input-N" boxes appear in the application form after Submit). {} = look only:
// {found, length}; {code} = type it, one character per box, and check it stuck. Never presses a button: on an
// application the next press is Submit, which is yours (studioAccount presses Verify on an account page itself).
const studioCodeBoxes = () => {
  const ok = i => studioVisible(i) && !i.disabled && !i.readOnly && ['text', 'tel', 'number', ''].includes(i.type);
  // Split boxes: 4–12 one-character inputs sharing a container, in page order.
  // Oracle's pin inputs trim to one digit in JavaScript and omit maxlength.
  const singles = [...document.querySelectorAll('input[maxlength="1"], input.pin-code-input__input')].filter(ok);
  // Climb from the first box (up to 4 levels: some sites wrap each box in its own div) to the container holding the row.
  if (singles.length >= 4) for (let host = singles[0].parentElement, up = 0; host && up < 4; host = host.parentElement, up++) {
    const row = singles.filter(i => host.contains(i));
    if (row.length >= 4 && row.length <= 12) return {kind: 'split', inputs: row, length: row.length};
  }
  const one = [...document.querySelectorAll('input')].find(i => ok(i) && (i.autocomplete === 'one-time-code' ||
    /verification code|security code|one[- ]time|passcode|enter (the )?code|^code$/i.test(`${studioLabel(i)} ${i.placeholder || ''} ${i.getAttribute('aria-label') || ''}`.trim())));
  if (one) { const n = Number(one.getAttribute('maxlength')); return {kind: 'single', inputs: [one], length: n >= 4 && n <= 12 ? n : null}; }
  return null;
};
// Why this page's code isn't (or may not be) an emailed one, as what to tell you; '' when it can be. A text message, a
// phone or an authenticator app is always yours, and so is a page offering one of them beside email. Read: the box's own
// words and what is around it. On an application, only as far as its other fields (a phone box and "you may text me" are
// on many); elsewhere, up to 1500 characters, so a job description on the page doesn't count.
const CODE_PHONE = new RegExp(['\\bsms\\b', '\\bwhatsapp\\b', '\\btext messages?\\b', '\\btexted\\b', '\\btext (me|you|this|your|it to)\\b', '\\bphone call\\b', '\\bcall me\\b',
  '\\b(phone|mobile|cell|number)\\b[^.]{0,20}\\bending\\b', '\\b(sent|send|sending|code)\\b[^.]{0,60}\\b(phone|mobile|cell)\\b',
  '([*•●]{2,}[\\s().-]*)+\\d{2,4}(?![\\w@]|\\.\\w)', '\\bx{3}[ .-]x{3}[ .-]\\d{4}\\b'].join('|'), 'i');
const CODE_APP = /\bauthenticator\b|\b(authentication|2fa|two[- ]factor|totp|verification) app(lication)?\b|\bauthy\b|\bduo\b|\bokta verify\b|\b(backup|recovery) codes?\b|\b(security|hardware) (key|token)\b/i;
const CODE_TWO = /\b(two|2|multi)[- ]?(factor|step)\b|\b(2fa|mfa)\b/i;
const studioNotEmail = (boxes = studioCodeBoxes()) => {
  const el = boxes?.inputs[0]; if (!el) return '';
  const refs = `${el.getAttribute('aria-labelledby') || ''} ${el.getAttribute('aria-describedby') || ''}`.split(/\s+/).filter(Boolean);
  let words = [studioLabel(el), el.placeholder, el.getAttribute('aria-label'), ...refs.map(id => studioById(el, id)?.textContent)].join(' '), around = '';
  const form = studioFields().form, application = !!form?.contains(el);
  for (let box = el.parentElement; box; box = box.parentElement) {
    if (application && [...box.querySelectorAll('input:not([type=hidden]), select, textarea')].some(x => !boxes.inputs.includes(x))) break;
    if ((box.innerText || '').length > 1500) break;
    around = box.innerText || '';
  }
  words = `${words} ${around}`.replace(/\s+/g, ' ');
  const from = CODE_PHONE.test(words) ? 'a text message or phone' : CODE_APP.test(words) ? 'an authenticator app'
    : CODE_TWO.test(words) && !/e-?mail|inbox/i.test(words) ? 'a text message or an authenticator app' : '';
  return from && `The code here comes (or may come) from ${from}, so it is yours. Enter it on the page, then press Fill.`;
};
globalThis.studioCodeIds = () => (studioCodeBoxes()?.inputs || []).map(el => studioKey(el, studioLabel(el)));
globalThis.studioCode = async function studioCode({code} = {}) {
  const boxes = studioCodeBoxes(), notEmail = studioNotEmail(boxes);
  if (!code) return boxes ? {found: true, kind: boxes.kind, length: boxes.length, ...(notEmail ? {notEmail} : {})} : {found: false};
  // entered: false = nothing was typed, so the emailed code isn't used up.
  if (!boxes) return {status: 'error', entered: false, note: 'No code box on the page.'};
  if (notEmail) return {status: 'error', entered: false, note: notEmail};
  const setv = (el, v) => { el.focus(); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, v); el.dispatchEvent(new Event('input', {bubbles: true, composed: true})); el.dispatchEvent(new Event('change', {bubbles: true})); };
  const chars = String(code).trim();
  if (boxes.length && chars.length !== boxes.length) return {status: 'error', entered: false, note: `The emailed code has ${chars.length} characters but the page has ${boxes.length} boxes.`};
  if (boxes.kind === 'split') boxes.inputs.forEach((el, i) => setv(el, chars[i])); else setv(boxes.inputs[0], chars);
  boxes.inputs.at(-1).blur();
  await new Promise(r => setTimeout(r, 150));
  const now = boxes.inputs.map(i => i.value).join('');
  return now === chars ? {status: 'filled', length: chars.length} : {status: 'error', note: 'The code did not stay in the boxes. Paste it on the page.'};
};
// Workday's job page: Apply, then "Apply Manually" in its Start Your Application box (not Autofill with Resume,
// whose parsed values the fill would then keep). Only opens the next page; returns {clicked}.
globalThis.studioWorkdayStart = async function studioWorkdayStart(wait = 8000) {
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const find = (id, re) => [...document.querySelectorAll(`[data-automation-id="${id}"], a, button`)].find(e => studioVisible(e) && (e.dataset.automationId === id || re.test(e.innerText.trim())));
  const manual = () => find('applyManually', /^apply manually$/i);
  const ahead = () => document.querySelector('[data-automation-id="signInContent"], [data-automation-id="applyFlowPage"], [data-automation-id="SignInWithEmailButton"]');
  if (ahead()) return {clicked: false}; // already past the job page
  if (!manual()) { const apply = find('adventureButton', /^apply$/i); if (!apply) return {clicked: false}; studioPress(apply, 'start'); for (let t = 0; t < 5000 && !manual(); t += 150) await sleep(150); }
  const m = manual(); if (!m) return {clicked: false};
  studioPress(m, 'start');
  for (let t = 0; t < wait && !ahead(); t += 150) await sleep(150);
  return {clicked: true};
};
// A Workday dropdown's options. The list is the one the button names (aria-controls) or a list that appeared after
// opening; items may be role=option or plain li rows; long lists (50 states) may draw only part, so the list is
// scrolled to collect the rest. If a click doesn't open it, a full pointer sequence, then the keyboard, are tried.
// When nothing works, `diag` says what the page did, for the fill log (State, Phone Device Type on one employer and WGU).
const wdOptions = async btn => {
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const LISTS = '[role="listbox"], [data-automation-id="activeListContainer"], [data-automation-id="popUpDialog"] ul, ul[tabindex="-1"]';
  const before = new Set([...document.querySelectorAll(LISTS)].filter(studioVisible));
  const rowsOf = l => { const r = [...l.querySelectorAll('[role="option"], [data-automation-id="promptOption"], [data-automation-id="menuItem"]')]; return (r.length ? r : [...l.querySelectorAll('li')]).filter(studioVisible); };
  const listNow = () => { const own = btn.getAttribute('aria-controls') && studioById(btn, btn.getAttribute('aria-controls'));
    if (own && studioVisible(own) && rowsOf(own).length) return own;
    return [...document.querySelectorAll(LISTS)].find(l => studioVisible(l) && rowsOf(l).length && (!before.has(l) || btn.getAttribute('aria-expanded') === 'true')); };
  const wait = async ms => { for (let t = 0; t < ms; t += 100) { const l = listNow(); if (l) return l; await sleep(100); } return listNow(); };
  const tried = [];
  studioPress(btn, 'option'); tried.push('click');
  let list = await wait(1200);
  if (!list) { studioPress(btn, 'option', {target: {click: () => { for (const t of ['pointerdown', 'mousedown', 'pointerup', 'mouseup']) btn.dispatchEvent(new MouseEvent(t, {bubbles: true, cancelable: true, view: window})); btn.click(); }}}); tried.push('pointer'); list = await wait(1200); }
  if (!list) { btn.focus(); for (const key of ['ArrowDown', 'Enter', ' ']) { btn.dispatchEvent(new KeyboardEvent('keydown', {key, code: key === ' ' ? 'Space' : key, bubbles: true, composed: true, cancelable: true})); list = await wait(600); if (list) break; } tried.push('keys'); }
  const seen = new Map();
  let box = null;
  const collect = () => { for (const o of rowsOf(list)) { const label = o.innerText.trim(); if (label && !wdEmpty(label) && !seen.has(label)) seen.set(label, {el: o, top: box ? box.scrollTop : 0}); } };
  if (list) {
    collect();
    // A list longer than its box may draw rows only as they scroll into view.
    box = [list, ...list.querySelectorAll('*')].find(e => e.scrollHeight > e.clientHeight + 4 && getComputedStyle(e).overflowY !== 'visible') || null;
    for (let i = 0; box && i < 40 && box.scrollTop + box.clientHeight < box.scrollHeight - 2; i++) { box.scrollTop += Math.max(40, box.clientHeight - 20); await sleep(80); collect(); }
    if (box) { box.scrollTop = 0; await sleep(50); }
  }
  const rowNow = label => list && rowsOf(list).find(o => o.innerText.trim() === label);
  const options = [...seen.entries()].map(([label, s]) => ({label, get el() { return rowNow(label) || s.el; }}));
  // A long list draws only what's in view: scroll back to where the option was seen, then use the row drawn there.
  const reveal = async label => { const s = seen.get(label); if (!s) return null; if (!rowNow(label) && box) { box.scrollTop = s.top; for (let t = 0; t < 10 && !rowNow(label); t++) await sleep(50); } return rowNow(label) || s.el; };
  const diag = list ? '' : `the list did not open (tried ${tried.join(', ')}; aria-expanded=${btn.getAttribute('aria-expanded')}, aria-controls=${btn.getAttribute('aria-controls') || 'none'})`;
  return {options, diag, reveal, close: () => { document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape', bubbles: true, composed: true})); btn.dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape', bubbles: true, composed: true})); }};
};
// The page's current value, read without opening anything (a Workday list shows its choice on the button).
// Workday's search box holds its choices as pills beside it, never in the box itself.
const studioPrompt = el => isWorkday && el.getAttribute?.('data-uxi-widget-type') === 'selectinput';
const studioPills = el => [...(el.closest('[data-automation-id="multiSelectContainer"]')?.querySelectorAll('[data-automation-id="selectedItem"]') || [])].map(p => (p.innerText || p.getAttribute('aria-label')?.replace(/, press delete.*$/, '') || '').trim()).filter(Boolean).join('; ');
// Press a result of Workday's search box, and say what the box then holds. A result is an outer row around the part that
// seems to take the click: two saved pages (Entrust and Rocket) show Example State University in the open list
// and still not chosen after a press on the row. The words first, then the row's own round button; the pill is the proof.
const studioPickRow = async (el, row) => {
  const outer = row.closest('[data-automation-id="menuItem"]') || row, inside = s => outer.matches(s) ? outer : outer.querySelector(s);
  for (const at of [inside('[data-automation-id="promptOption"]') || row, inside('[data-automation-id="radioBtn"], input[type="radio"], input[type="checkbox"]')]) {
    if (!at?.isConnected || studioPills(el)) continue;
    studioPress(at, 'option');
    for (let t = 0; t < 10 && !studioPills(el); t++) await new Promise(r => setTimeout(r, 100));
  }
  return studioPills(el);
};
const studioValue = el => studioPrompt(el) ? studioPills(el) : studioDrawn(el) ? (studioOn(el) ? 'Ticked' : '') : studioRich(el) ? el.innerText.trim()
  : el.type === 'range' && !globalThis.__studioEdits.has(el) && !el.__studioSet ? '' // a slider nobody moved is at its default, not an answer
  : studioListButton(el) ? (wdEmpty(el.innerText) ? '' : el.innerText.trim())
  : el.classList.contains('select__input') ? (() => { const v = studioSelect(el)?.props?.value; return Array.isArray(v) ? v.map(o => o.label).join(', ') : v?.label || ''; })()
  : el.tagName === 'SELECT' ? (el.value ? el.selectedOptions[0]?.text || '' : '') : el.type === 'checkbox' ? (el.checked ? 'Ticked' : '') : el.type === 'radio' ? '' : el.value;
// Learn from your edits: what the form holds right now, synchronously (it runs inside your click on Save and Continue).
globalThis.studioSnapshot = function studioSnapshot() {
  const {form, els} = studioFields(); if (!form) return {url: location.href, fields: []};
  const fields = [];
  for (const el of els) {
    if (el.type === 'file') continue;
    const label = studioLabel(el); if (!label || /^search\b/i.test(label)) continue;
    fields.push({id: studioKey(el, label), elId: el.id || '', label, type: studioListButton(el) || el.tagName === 'SELECT' || el.classList.contains('select__input') ? 'select' : el.tagName === 'TEXTAREA' ? 'textarea' : el.type, value: studioValue(el)});
  }
  return {url: location.href, fields};
};
// A page's structure for a run that stopped unexpectedly (2.4): which controls it has, how they nest and what they are
// called. Built up from a short list of allowed things, never by cutting a copy down, so a script, a style, a typed or
// chosen value, a ticked box or an attribute nobody thought of can't be in it. Words are kept only from labels, headings
// and buttons, without anything the page's fields hold (or `hide`, what Fill had to type).
globalThis.studioStructure = function studioStructure(hide = []) {
  const roots = [], walkRoots = r => { roots.push(r); for (const e of r.querySelectorAll('*')) if (e.shadowRoot) walkRoots(e.shadowRoot); }; walkRoots(document);
  const held = roots.flatMap(r => [...r.querySelectorAll('input, textarea, select, [contenteditable="true"], [aria-haspopup="listbox"], [class*="singleValue" i], [class*="multiValue" i]')])
    .flatMap(e => e.type === 'radio' || e.type === 'checkbox' ? [] : e.tagName === 'SELECT' ? [...e.selectedOptions].map(o => o.text) : e.type === 'file' ? [...e.files].map(f => f.name) : [e.value ?? e.innerText]);
  const secret = [...new Set([...held, ...hide].map(v => String(v ?? '').replace(/\s+/g, ' ').trim()).filter(v => v.length > 2))].sort((a, b) => b.length - a.length);
  const clean = t => { let s = String(t || '').replace(/\s+/g, ' ');
    for (const v of secret) for (let i; (i = s.toLowerCase().indexOf(v.toLowerCase())) >= 0;) s = `${s.slice(0, i)}\u0000${s.slice(i + v.length)}`;
    return s.replace(/\u0000/g, '[value]').replace(/\S+@\S+/g, '(email)').replace(/[0-9a-f]{8}[0-9a-f-]{8,}|\d{4,}/gi, '#').trim().slice(0, 100); };
  const KEEP = ['id', 'name', 'type', 'role', 'for', 'required', 'aria-required', 'aria-haspopup', 'aria-autocomplete', 'aria-controls', 'aria-invalid', 'data-automation-id', 'data-test', 'data-testid', 'data-field-path'];
  const WORDS = 'label, legend, h1, h2, h3, button, [role="button"], a[href]', SKIP = /^(script|style|link|meta|noscript|template|svg|img|video|audio|canvas|object|embed)$/i;
  const lines = [];
  const walk = (node, depth) => { for (const e of node.children) {
    if (lines.length >= 3000) return;
    const tag = e.tagName.toLowerCase(); if (SKIP.test(tag)) continue;
    const attrs = KEEP.filter(a => e.hasAttribute(a)).map(a => `${a}="${clean(e.getAttribute(a)).replace(/"/g, "'")}"`);
    // A list button shows the choice made on it, and a label may wrap its own control: neither's words are taken.
    const words = e.matches(WORDS) && !e.matches('[aria-haspopup], [role="combobox"]') && !e.querySelector('input, select, textarea, [aria-haspopup], [role="combobox"], script, style') ? clean(e.innerText) : '';
    const shown = attrs.length || words || /^(form|fieldset|input|select|textarea|button|iframe)$/.test(tag);
    if (shown) lines.push(`${'  '.repeat(Math.min(depth, 20))}${tag}${attrs.length ? ` ${attrs.join(' ')}` : ''}${tag === 'select' ? ` (${e.options.length} choices)` : ''}${studioVisible(e) ? '' : ' (hidden)'}${words ? ` | ${words}` : ''}`);
    if (e.shadowRoot) { lines.push(`${'  '.repeat(Math.min(depth + 1, 20))}#shadow`); walk(e.shadowRoot, depth + 2); }
    if (tag !== 'select') walk(e, depth + (shown ? 1 : 0));
  } };
  if (document.body) walk(document.body, 0);
  return {host: location.hostname, lines};
};
// When you press the page's own Save and Continue / Next / Review / Submit, the form as you left it is handed to the
// side panel (through an event its relay listens for). It only reads; the press is yours and goes ahead untouched.
const STUDIO_ADVANCE = /^(save (and|&) continue|next|continue|review|submit( application)?)$/i;
globalThis.studioWatchEdits = function studioWatchEdits() {
  if (globalThis.__studioWatch) document.removeEventListener('click', globalThis.__studioWatch, true); // re-injected: use the new code
  globalThis.__studioWatch = ev => {
    const b = ev.target?.closest?.('button, [role="button"], input[type="submit"]');
    if (!b || !STUDIO_ADVANCE.test((b.innerText || b.value || b.getAttribute('aria-label') || '').trim())) return;
    try { document.dispatchEvent(new CustomEvent('studio-edits', {detail: JSON.stringify(globalThis.studioSnapshot())})); } catch {}
  };
  document.addEventListener('click', globalThis.__studioWatch, true);
  return true;
};
globalThis.studioScan = async function studioScan({forSubmit = false} = {}) {
  globalThis.__studioEntryJobs = new WeakMap(); // an entry's company may have changed since the last look
  const {form, els, score} = studioFields();
  if (!form) return {ok: false, error: 'No application form on this page.', fields: [], score: 0};
  const fields = [];
  for (const el of els) {
    if (isAshby && manualProfileField(el)) continue; // every Ashby education entry repeats the same ids: one entry, read by studioFillProfile
    const g = studioGroup(el);
    if (g) {
      if (el === (g.anchor || g.members[0])) fields.push({id: g.id, label: g.label, type: g.multi ? 'multiselect' : 'select',
        required: g.required, value: studioGroupValue(g), options: g.options,
        ...(forSubmit ? {control: g.members.map(m => [m.type, m.name, m.value, m.disabled])} : {})});
      continue;
    }
    const label = studioLabel(el); if (!label && el.type !== 'file') continue;
    if (/^search\b/i.test(label)) continue; // the phone field's country-picker search box ("Search by country/region or code"), not a question
    const required = el.required || el.getAttribute('aria-required') === 'true' || /[*✱]\s*$/.test(el.labels?.[0]?.innerText || '') || ashbyRequired(el) || studioStarred(el);
    const formLanguage = isWorkday && /selfIdentifiedDisabilityData.*--language$/i.test(el.id);
    if (el.type === 'file') continue; // the resume is attached from the linked PDF, not answered
    if (studioListButton(el)) {
      const o = !forSubmit && wdEmpty(el.innerText) ? await wdOptions(el) : null; if (o) { o.close(); await new Promise(r => setTimeout(r, 100)); }
      fields.push({id: studioKey(el, label), label, type: 'select', required, value: wdEmpty(el.innerText) ? '' : el.innerText.trim(), ...(formLanguage ? {pageOnly:true} : {}), ...(o ? {options: o.options.map(x => x.label)} : {})});
      continue;
    }
    const type = el.classList.contains('select__input') ? 'select' : el.tagName === 'SELECT' ? 'select' : el.tagName === 'TEXTAREA' || studioRich(el) ? 'textarea' : studioTick(el) || 'text';
    const options = el.classList.contains('select__input') ? (studioSelect(el)?.props?.options || []).map(o => o.label) : el.tagName === 'SELECT' ? [...el.options].map(o => o.text).filter(t => t.trim() && !/^select/i.test(t)) : undefined;
    // The page's current value, so the panel can see what you changed by hand after Fill (step 7e).
    const value = studioValue(el);
    const maxLength = el.maxLength >= 0 ? el.maxLength : undefined;
    fields.push({id: studioKey(el, label), label, type, required, value, ...(maxLength === undefined ? {} : {maxLength}), ...(manualProfileField(el) || formLanguage ? {pageOnly:true} : {}), ...(options ? {options} : {})});
    if (forSubmit) fields.at(-1).control = [el.type, el.name, el.disabled, el.readOnly, maxLength,
      el.tagName === 'SELECT' ? [...el.options].map(o => [o.text, o.value, o.disabled]) : null];
  }
  // An answer choice is at most 300 characters, the most the server keeps (Crest's Lever form had a longer one and the
  // Fill was refused); cut like labels (studioCapLabel), so the server and page agree on the same words.
  for (const f of fields) if (f.options) f.options = f.options.map(studioCapOption);
  return {ok: true, url: location.href, fields, score};
};
// Check what the employer asks and what the controls will send. Redraws with the same fields and values are fine.
globalThis.studioFormMoved = function studioFormMoved(was, now) {
  if (!was?.ok || !now?.ok) return 'the application form could not be read';
  const val = f => String(f?.value ?? '').replace(/\s+/g, ' ').trim();
  const question = f => JSON.stringify([f.label, f.type, !!f.required, f.options, f.control]);
  const before = new Map((was?.fields || []).map(f => [f.id, f])), after = new Map((now?.fields || []).map(f => [f.id, f]));
  if (before.size !== was.fields.length || after.size !== now.fields.length) return 'the form has ambiguous field identifiers';
  for (const [id, f] of after) {
    const b = before.get(id);
    if (!b) return `a new field appeared: "${f.label || id}"`;
    if (question(b) !== question(f)) return `the question or choices for "${b.label || id}" changed`;
    if (val(b) !== val(f)) return `"${f.label || id}" changed`;
  }
  for (const [id, f] of before) if (!after.has(id)) return `"${f.label || id}" disappeared`;
  return '';
};
// exact: the sensitive and demographic questions, by id and by normalised label, from the server's rows (the page never
// decides which they are). Their answers are chosen only as that exact option (plan 0.2).
// skipFiles: a repeat pass for fields that appeared.
const studioKind = c => c.members ? c.multi ? 'checkboxes' : 'choice' : c.type === 'file' ? 'file' : studioListButton(c) ? 'list button' : c.classList.contains('select__input') ? 'search list'
  : c.tagName === 'SELECT' ? 'list' : c.tagName === 'TEXTAREA' ? 'long text' : studioRich(c) ? 'rich text' : studioPrompt(c) ? 'search list' : studioTick(c) ? studioTick(c) : ['date', 'month', 'range'].includes(c.type) ? c.type
  : c.getAttribute('role') === 'combobox' || /^(list|both)$/.test(c.getAttribute('aria-autocomplete') || '') ? 'suggestions' : 'text';
// Empty and invalid are different: one waits for an answer, the other has one the page refuses. Never what the field
// holds: the page's message is kept without it, without quotes, addresses or numbers, and not at all for a sensitive one.
const studioFieldState = (c, row, sensitive) => {
  const el = c.members ? c.members[0] : c, all = c.members || [c], value = c.members ? studioGroupValue(c) : c.type === 'file' ? '' : studioValue(c);
  if (c.type === 'file' ? row.read !== 'held' && row.status !== 'kept' : !value) return {state: 'empty'};
  const native = !c.members && c.type !== 'file' && !c.classList.contains('select__input') && c.validity;
  const rule = native && !c.validity.valid ? ['typeMismatch', 'patternMismatch', 'tooLong', 'tooShort', 'rangeUnderflow', 'rangeOverflow', 'stepMismatch', 'badInput', 'customError'].find(k => c.validity[k]) : '';
  if (!rule && !all.some(m => m.getAttribute('aria-invalid') === 'true')) return {state: 'ok'};
  const says = sensitive ? '' : ['aria-errormessage', 'aria-describedby'].flatMap(a => (el.getAttribute(a) || '').split(/\s+/)).filter(Boolean)
    .map(id => studioById(el, id)).filter(x => x && studioVisible(x)).map(x => x.innerText).join(' ').replace(/\s+/g, ' ');
  const error = String(value).length > 1 ? says.split(String(value)).join('') : says;
  return {state: 'invalid', ...(rule ? {rule} : {}), ...(error ? {error: error.replace(/["“'‘][^"”'’]*["”'’]/g, '(…)').replace(/\S+@\S+/g, '(email)').replace(/\d+/g, '#').trim().slice(0, 120)} : {})};
};
globalThis.studioFill = async function studioFill({answers = {}, values = {}, exact = [], resume, docs = [], settleMs = 2500, skipFiles = false, fieldIds, place = ''}) {
  if (!skipFiles) globalThis.__studioUploads = [];
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const norm = studioNorm;
  let {form, els} = studioFields();
  if (!form) return {ok: false, error: 'No application form on this page.', fields: []};
  // Greenhouse "Add another" education: answers for a second school (school--1) get their own entry, added once.
  const addedEdu = [];
  for (let n = 1; values[`school--${n}`] && !document.getElementById(`school--${n}`); n++) {
    const add = [...form.querySelectorAll('.education--container button')].find(b => b.textContent.trim() === 'Add another');
    if (!add) break;
    studioPress(add, 'add'); for (let t = 0; t < 30 && !document.getElementById(`school--${n}`); t++) await sleep(100);
    if (document.getElementById(`school--${n}`)) addedEdu.push(n);
    ({els} = studioFields());
  }
  const labelOf = studioLabel, home = place && studioSamePlace(place, place) ? place : '';
  // What each question held before the resume went on: a value in a blank one afterwards, or in place of your own answer
  // from an earlier Fill, is the site's reading of the resume, unless you typed it. Only those are ever replaced, and only
  // by an answer you have (plan 3.4).
  const keyOf = el => { const g = studioGroup(el); return g ? g.id : studioKey(el, studioLabel(el)); }, holds = el => { const g = studioGroup(el); return g ? studioGroupValue(g) : studioValue(el); };
  const before = new Map(skipFiles ? [] : els.filter(el => el.type !== 'file').map(el => [keyOf(el), holds(el)])); let resumeSent = false;
  const attach = (el, file) => {
    const area = el.parentElement?.closest('[role="group"], fieldset, .file-upload, [class*="upload" i]');
    const slot = el.parentElement?.closest('[role="group"], fieldset, .file-upload');
    const key = el.id || el.name, transfer = new DataTransfer();
    transfer.items.add(file);
    el.files = transfer.files;
    const placed = el.files[0];
    el.dispatchEvent(new Event('change', {bubbles: true}));
    return {area, slot, key, file: placed};
  };
  // SmartRecruiters' Easy Apply box reads your approved resume and makes the Experience and Education entries itself.
  // Done first and waited for (up to 20 s), so the fields filled below, from your answers, win over what it read.
  const srBox = isSmartRecruiters ? srEasyApply() : null;
  if (srBox && resume?.base64 && !skipFiles && Object.keys(SR_SECTIONS).some(srEmpty)) {
    resumeSent = true; attach(srBox, new File([Uint8Array.from(atob(resume.base64), c => c.charCodeAt(0))], resume.name, {type: 'application/pdf'}));
    for (let t = 0; t < 100 && Object.keys(SR_SECTIONS).some(srEmpty); t++) await sleep(200);
    await sleep(800); ({els} = studioFields());
  }
  const isRequired = el => el.required || el.getAttribute('aria-required') === 'true' || /[*✱]\s*$/.test(el.labels?.[0]?.innerText || '') || ashbyRequired(el) || studioStarred(el);
  // By label only for first entries: a second education entry's "Degree" is not your latest degree.
  const answerFor = (label, el) => { const k = studioKey(el, label); return values[k] ?? (/--[1-9]\d*$/.test(k) ? undefined : answers[norm(label)]); };
  // Greenhouse (React) re-validates a field when focus leaves it; React listens for focusout, not a synthetic
  // 'blur', so a filled field kept its old "This field is required." Move real focus in and out once filled.
  const touch = el => { try { el.focus({preventScroll: true}); el.blur(); el.dispatchEvent(new FocusEvent('focusout', {bubbles: true, composed: true})); } catch {} };
  const setNative = (el, v) => {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, v);
    el.dispatchEvent(new Event('input', {bubbles: true, composed: true})); el.dispatchEvent(new Event('change', {bubbles: true})); el.dispatchEvent(new Event('blur', {bubbles: true, composed: true}));
  };
  // One handler for every search-as-you-type box. The suggestions are the list the box names (aria-controls / aria-owns),
  // else options that appeared on the page. A box that never shows any keeps what was typed (it takes free text).
  const typeahead = async (el, v, lever, only) => {
    // "Boston" alone is any Boston: with your own place known, only that one is chosen.
    if (home && !String(v).includes(',') && norm(home.split(',')[0]) === norm(v)) v = home;
    const others = new Set([...document.querySelectorAll('[role="option"]')].filter(studioVisible)); // another box's choices, there before this one was typed in
    const region = String(v).split(',')[1]?.trim();
    const usPlace = !only && region && (US_STATES[region.toUpperCase()] || Object.values(US_STATES).includes(region)) && studioSamePlace(v, v);
    el.focus();
    if (lever) { el.value = v; el.dispatchEvent(new Event('input', {bubbles: true, composed: true})); el.dispatchEvent(new KeyboardEvent('keydown', {bubbles: true, composed: true, key: 'Unidentified'})); }
    else { setNative(el, v); el.dispatchEvent(new KeyboardEvent('keydown', {bubbles: true, composed: true, key: 'ArrowDown'})); }
    const rows = () => {
      const own = (el.getAttribute('aria-controls') || el.getAttribute('aria-owns') || '').split(/\s+/).map(id => id && studioById(el, id)).find(Boolean);
      const found = lever ? [...document.querySelectorAll('.dropdown-location')] : own ? [...own.querySelectorAll('[role="option"]')] : [...document.querySelectorAll('[role="option"]'), ...(el.getRootNode() === document ? [] : el.getRootNode().querySelectorAll('[role="option"]'))].filter(o => !others.has(o));
      return found.filter(studioVisible).map(o => ({label: o.innerText.trim(), el: o})).filter(o => o.label && !/^(no (options|results)|loading|searching)/i.test(o.label));
    };
    let opt = null, seen = [];
    for (let t = 0; t < 25 && !opt; t++) {
      await sleep(200); seen = rows();
      opt = usPlace ? seen.find(o => studioSamePlace(v, o.label)) : pickOption(seen, v, only) ||
        (!only && seen.find(o => norm(o.label).startsWith(norm(v).split(' ')[0] + ' ')));
      if (!opt && !usPlace && seen.length && t >= 10) break;
    }
    if (!opt) return seen.length ? {none: true, seen: seen.slice(0, 6).map(o => o.label)} : {unlisted: true};
    studioPress(opt.el, 'option'); await sleep(200); touch(el);
    return {label: opt.label};
  };
  // Workday's search box ("How Did You Hear About Us?"): opened, searched with Enter, and its result pressed. Its choices
  // show as pills, which are options too: the phone country's was once taken for a result (8 fills).
  const promptPick = async (el, v, only) => {
    const box = el.closest('[data-automation-id="multiselectInputContainer"]'), key = (type, k) => el.dispatchEvent(new KeyboardEvent(type, {key: k, code: k, keyCode: k === 'Enter' ? 13 : 27, bubbles: true, composed: true, cancelable: true}));
    if (box) { studioPress(box, 'option'); await sleep(200); }
    el.focus(); setNative(el, v); key('keydown', 'Enter'); key('keyup', 'Enter');
    const rows = () => [...document.querySelectorAll('[data-automation-id="promptOption"], [role="option"]')].filter(o => studioVisible(o) && !o.closest('[data-automation-id="selectedItemList"]'))
      .map(o => ({label: (o.innerText.trim() || o.getAttribute('aria-label') || '').trim(), el: o})).filter(o => o.label && !/^(no (items|options|results)|loading|searching)/i.test(o.label));
    let opt = null, seen = [];
    for (let t = 0; t < 25 && !opt; t++) { await sleep(200); seen = rows(); opt = pickOption(seen, v, only); if (!opt && seen.length && t >= 10) break; }
    if (!opt) { setNative(el, ''); key('keydown', 'Escape'); return {none: true, seen: seen.slice(0, 6).map(o => o.label)}; }
    await studioPickRow(el, opt.el); // one result is chosen by Enter itself
    touch(el); return {label: opt.label};
  };
  // react-select: synthetic clicks don't open it, so call the component's own selectOption (what a click does).
  const selectFor = el => {
    let f = el[Object.keys(el).find(k => k.startsWith('__reactFiber'))];
    for (let i = 0; f && i < 40; i++, f = f.return) if (typeof f.stateNode?.selectOption === 'function') return f.stateNode;
    return null;
  };
  const selectedLabel = el => { const s = selectFor(el); const v = s?.props?.value; return Array.isArray(v) ? v.map(o => o.label).join(', ') : v?.label || ''; };
  // Exact, then prefix, then containment, then 2+ shared words ("Data Analytics and Policy" ~ "Data Analytics").
  // Never a looser guess: a near-miss like "Engineering" for your discipline is left for you to choose.
  // Exact (above): the same words, apart from spaces and capitals, and only one such option. "Male" is never "Female".
  // Options are cut to what the server keeps (studioScan), so one of those is compared as cut.
  const exactly = new Set(exact), isExact = (k, label) => exactly.has(k) || exactly.has(norm(label));
  const plain = t => String(t ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
  const pickOption = (options, answer, only = false) => {
    if (only) { const hits = options.filter(o => plain(o.label) === plain(answer) || plain(studioCapOption(o.label)) === plain(answer)); return hits.length === 1 ? hits[0] : null; }
    const a = norm(answer), aw = new Set(a.split(' ').filter(w => w.length > 2 && !['degree', 'the', 'and', 'of'].includes(w)));
    const exact = options.find(o => norm(o.label) === a) || options.find(o => norm(o.label).startsWith(a)) || options.find(o => norm(o.label).includes(a)) || options.find(o => a.includes(norm(o.label)) && norm(o.label).length > 4);
    if (exact) return exact;
    const scored = options.map(o => ({o, n: norm(o.label).split(' ').filter(w => aw.has(w)).length})).filter(x => x.n >= 2).sort((x, y) => y.n - x.n);
    return scored[0]?.o || null;
  };
  // Search-as-you-type dropdowns (Greenhouse school, degree, discipline) have no options until you type: type a
  // search term, wait for the options to load, then pick.
  const searchSelect = async (el, s, answer, only) => {
    const term = (norm(answer).split(' ').find(w => w.length >= 3) || norm(answer)).replace(/^(\w)/, c => c.toUpperCase());
    // Greenhouse's school/degree/discipline use an async-paginate select: loadOptions(term, loaded, {page}) resolves
    // {options, hasMore} straight from Greenhouse, and those options never reach props.options. Ask it directly.
    if (typeof s.props.loadOptions === 'function') {
      const load = term => new Promise(res => { try { const r = s.props.loadOptions(term, res, {page: 1}); if (r && typeof r.then === 'function') r.then(res, () => res([])); else if (r) res(r); } catch { res([]); } setTimeout(() => res([]), 8000); });
      const seen = [];
      for (const t of [term, answer]) {
        const r = await load(t), opts = Array.isArray(r) ? r : r?.options || [];
        seen.push(...opts.map(o => o.label));
        const opt = pickOption(opts, answer, only); if (opt) return opt;
      }
      return {none: true, seen: [...new Set(seen)].slice(0, 6)};
    }
    el.focus(); setNative(el, term);
    for (let t = 0; t < 25; t++) { await sleep(200); const opt = pickOption(s.props.options || [], answer, only); if (opt) return opt; }
    const seen = (s.props.options || []).slice(0, 6).map(o => o.label);
    setNative(el, '');
    return {none: true, seen};
  };

  const fields = [], intended = [], controls = new Map(); // controls: each row's control, for what the page made of it
  // Files first (plan 3.4): a site that reads the resume writes over what is already filled. Wait for the files to show and
  // the form to go quiet, then answer what is on the page by then.
  const failedUpload = it => /upload (has )?failed|failed to upload|could ?n[o'’]t (be )?upload|file (is )?too large|(file type|format) (is )?not supported/i.test(studioShownText((it.attachment.area?.isConnected ? it.attachment.area : it.attachment.slot) || document.createElement('i')));
  const accepted = ({el, row, value, attachment: {area, slot}}) => {
    if (!isKula) return showsFile((area?.isConnected ? area : slot) || form, value); // Lever shows the filename in capitals
    const text = (row.label === 'Resume' ? form.querySelector('#resume') : el)?.closest('[role="group"]')?.innerText || '';
    return text.includes(value) && /\bUploaded\b/i.test(text) && !/\b(failed|uploading)\b/i.test(text);
  };
  // A plain form shows nothing when a file goes on: with no word changed on it, 3 seconds is enough.
  const untouched = form.innerText;
  const settle = async () => {
    const all = () => JSON.stringify(studioFields().els.filter(el => el.type !== 'file').map(el => [keyOf(el), holds(el)]));
    const end = Date.now() + Math.min(8000, settleMs * 4), still = Date.now() + Math.min(3000, settleMs * 2), quiet = Math.min(1500, settleMs);
    for (let last = all(), since = Date.now(); Date.now() < end;) {
      await sleep(Math.min(250, quiet || 1)); const now = all(); if (now !== last) { last = now; since = Date.now(); }
      if (Date.now() - since >= quiet && (intended.every(it => accepted(it) || failedUpload(it)) || (Date.now() > still && form.isConnected && form.innerText === untouched))) return;
    }
  };
  // Is this question done already? What it holds is kept, except the site's own reading of your resume where you have an
  // answer. One you emptied yourself stays empty.
  const swapped = new Set();
  const done = (row, c, now, ans, type) => {
    const mine = studioEdited(c), first = c.members ? c.members[0] : c;
    if (!now) { if (!mine || !globalThis.__studioHad.has(first)) return false; row.note = 'You cleared this field, so Fill leaves it empty: type your answer on the page.'; return true; }
    const was = before.get(row.id), site = resumeSent && !mine && was !== undefined && was !== now && (!was || (ans !== undefined && globalThis.studioSame(ans, was, {label: row.label, type})));
    if (site && ans !== undefined && !c.multi && !globalThis.studioSame(ans, now, {label: row.label, type})) { swapped.add(row); return false; }
    row.status = 'kept'; row.value = now; if (site && ans === undefined) row.note = 'The site filled this from your resume: check it.';
    return true;
  };
  const queue = [...els.filter(el => el.type === 'file'), null];
  for (const el of queue) {
    if (!el) { if (intended.length) { await settle(); ({form = form} = studioFields()); } if (!form) return {ok: false, error: 'The form changed. Scan it again.', fields: []}; queue.push(...studioFields().els.filter(x => x.type !== 'file')); continue; }
    if (fieldIds && !fieldIds.includes(studioKey(el, studioLabel(el)))) continue;
    // Let the page re-render between fields: Greenhouse's Education section saves each change onto its last render,
    // so two changes in one tick keep only the second (Degree shown but "Degree is required" on submit).
    if (intended.length) await sleep(60);
    if ((isAshby || isGreenhouse) && manualProfileField(el) && !fieldIds) continue; // studioFillProfile fills and reports these
    // A checkbox / radio group: your answer (several picks as "A; B") ticks the matching options; already ticked is kept.
    const g = studioGroup(el);
    if (g) {
      if (el !== (g.anchor || g.members[0])) continue; // one row per question (Ashby's Yes/No: its hidden checkbox)
      const row = {id: g.id, label: g.label, required: g.required, status: 'needs_you'}, ans = values[g.id] ?? answers[norm(g.label)], now = studioGroupValue(g);
      controls.set(row, g);
      if (done(row, g, now, ans, 'choice')) { /* kept, or yours */ }
      else if (ans === undefined) row.note = 'No answer yet';
      else {
        const opts = g.options.map((label, i) => ({label, value: i})), only = isExact(g.id, g.label);
        const several = g.multi && !(only && pickOption(opts, ans, only)); // an exact option can have a ";" of its own
        const picks = (several ? String(ans).split(/\s*;\s*/).filter(Boolean) : [String(ans)]).map(w => pickOption(opts, w, only));
        if (!picks.length || picks.some(p => !p)) row.note = `Your answer "${ans}" is not an option here`;
        else { for (const p of picks) if (!studioOn(g.members[p.value])) studioPress(g.members[p.value], 'option'); touch(g.members[0]); row.status = 'filled'; row.value = picks.map(p => p.label).join('; '); const pressAll = c => { for (const p of picks) if (!studioOn(c.members[p.value])) studioPress(c.members[p.value], 'option'); touch(c.members[0]); }; intended.push({el: g, row, kind: 'group', value: row.value, again: pressAll}); }
      }
      fields.push(row); continue;
    }
    const label = labelOf(el); if (!label && el.type !== 'file') continue;
    const row = {id: studioKey(el, label), label: label || 'Resume', required: isRequired(el), status: 'needs_you'}, only = isExact(row.id, label);
    controls.set(row, el);
    try {
      if (el.type === 'file') {
        if (skipFiles) continue;
        // SmartRecruiters' "apply with resume" box rewrites the form from the file: left alone.
        if (studioClosestDeep(el, '[data-test="apply-with-resume-container"]')) continue;
        row.file = true;
        // The resume input: Greenhouse #resume, Ashby #_systemfield_resume, Lever #resume-upload-input (behind "Attach resume/CV"),
        // or any site's upload labelled Resume / CV / Resume/CV (the server's isResumeUpload reads the sheet the same way).
        if (el.id !== 'resume' && el.id !== '_systemfield_resume' && el.id !== 'resume-upload-input' && !studioClosestDeep(el, '[data-test="resume-upload"]') && !/^\s*((upload|attach|submit|add)\s+)?(your\s+|a\s+)?(resume|cv|curriculum vitae)(\s*(\/|or|&)\s*(cv|resume))?(\s+here)?\s*\*?\s*$/i.test(label || '') && !(isWorkday && el.getAttribute('data-automation-id') === 'file-upload-input-ref' && /resume|cv/i.test(el.closest('section, [role="group"], [data-automation-id*="ection"]')?.innerText || document.body.innerText))) {
          // Another upload (a transcript, a cover letter): the document from data/documents/ whose name's words are all in the label.
          // Greenhouse's upload buttons label the input "Attach"; the field's name is its group's heading ("Cover Letter").
          const heading = /^(attach|upload|browse|choose( a)? file|select( a)? file|add file)$/i.test((label || '').trim()) || !label
            ? (el.closest('[role="group"], fieldset, .file-upload')?.querySelector('legend, .label, [class*="label"], h3, h4')?.textContent || el.closest('[role="group"], fieldset')?.innerText.split('\n')[0] || '').replace(/\*/g, '').trim() : '';
          if (heading) row.label = heading;
          const words = new Set(((heading || label) || '').toLowerCase().match(/[a-z]+/g) || []);
          const doc = docs.find(d => d.name.split('-').every(w => words.has(w)));
          // A cover letter field with no approved letter for this job: say that, not that a document is misnamed.
          if (!doc && /cover/i.test(heading || label)) { row.status = 'skipped'; row.note = `No approved cover letter for this job${row.required ? ' (this form requires one)' : ' (optional here)'}: write one in the studio's Cover letter tab and Fill attaches it, or attach your own.`; fields.push(row); continue; }
          if (!doc) { row.status = 'skipped'; row.note = docs.length ? `None of your documents (${docs.map(d => d.name).join(', ')}) is named for this upload. Attach it by hand.` : 'Only the resume upload is automatic. Put other PDFs in data/documents/, named like transcript-undergraduate.pdf'; fields.push(row); continue; }
          if (uploaded(el)) { row.status = 'kept'; row.note = 'A file is already attached'; fields.push(row); continue; }
          const attachment = attach(el, new File([Uint8Array.from(atob(doc.base64), c => c.charCodeAt(0))], doc.file, {type: 'application/pdf'}));
          row.status = 'filled'; row.value = doc.file; row.note = doc.note || `From data/documents/${doc.name}.pdf`;
          fields.push(row); intended.push({el, row, kind: 'file', value: doc.file, attachment}); continue;
        }
        if (srBox && el === srBox) continue; // read above, for the entries; the Resume field is its own
        if (!resume && uploaded(el)) { row.note = 'Existing file present; linked version could not be verified'; fields.push(row); continue; }
        if (!resume) { row.note = 'No approved resume for this job'; fields.push(row); continue; }
        const bytes = Uint8Array.from(atob(resume.base64), c => c.charCodeAt(0));
        const replacing = isKula && uploaded(el);
        const name = replacing ? resume.name.replace(/\.pdf$/i, '-' + crypto.randomUUID().slice(0,8) + '.pdf') : resume.name;
        resumeSent = true; const attachment = attach(el, new File([bytes], name, {type: 'application/pdf'}));
        row.label = 'Resume'; row.required = true; row.status = 'filled'; row.value = name;
        intended.push({el, row, kind: 'file', value: name, attachment});
      } else if (studioListButton(el)) {
        const ans = answerFor(label, el);
        if (done(row, el, studioValue(el), ans, 'choice')) { /* kept, or yours */ }
        else if (ans === undefined) row.note = 'No answer yet';
        else {
          const o = await wdOptions(el), opt = pickOption(o.options, ans, only);
          if (!opt) { o.close(); row.note = o.diag ? `Couldn't open the list: ${o.diag}. Choose on the page.` : `No option matches "${ans}". The list shows: ${o.options.slice(0, 6).map(x => x.label).join(' / ') || 'nothing'}. Choose on the page.`; }
          else { studioPress(await o.reveal(opt.label) || opt.el, 'option'); await sleep(150); touch(el); row.status = 'filled'; row.value = opt.label; intended.push({el, row, kind: 'listbox', value: opt.label, again: async c => { const l = await wdOptions(c), x = pickOption(l.options, opt.label, true); if (x) studioPress(await l.reveal(x.label) || x.el, 'option'); else l.close(); await sleep(150); touch(c); }}); }
        }
      } else if (manualProfileField(el) && !fieldIds) { continue; /* studioFillProfile fills and reports these */ } else if (el.classList.contains('select__input')) {
        const current = selectedLabel(el), ans = answerFor(label, el), s = selectFor(el);
        if (s?.props?.isMulti && current ? (row.status = 'kept', row.value = current) : done(row, el, current, ans, 'select')) { /* kept, or yours */ }
        else if (ans === undefined) row.note = 'No answer yet';
        else if (!s) { row.status = 'failed'; row.note = 'Dropdown not recognised'; }
        else {
          let opt = pickOption(s.props.options || [], ans, only);
          // Only dropdowns that start empty are search-as-you-type; a full list without a match needs you, not a search.
          if (!opt && (!(s.props.options || []).length || typeof s.props.loadOptions === 'function')) { const found = await searchSelect(el, s, ans, only); if (!found.none) opt = found; else row.note = found.seen.length ? `No option matches "${ans}". The list shows: ${found.seen.join(' / ')}. Choose on the page.` : `No option matches "${ans}". Choose on the page.`; }
          else if (!opt) row.note = `No option matches "${ans}". The list shows: ${(s.props.options || []).slice(0, 6).map(o => o.label).join(' / ')}. Choose on the page.`;
          if (opt) { s.selectOption(opt); touch(el); row.status = 'filled'; row.value = opt.label; intended.push({el, row, kind: 'select', value: opt.label, again: c => { selectFor(c)?.selectOption(opt); touch(c); }}); }
        }
      } else if (el.tagName === 'SELECT') {
        const ans = answerFor(label, el);
        if (done(row, el, studioValue(el), ans, 'select')) { /* kept, or yours */ }
        else if (ans === undefined) row.note = 'No answer yet';
        else {
          const opt = pickOption([...el.options].map(o => ({label: o.text, value: o.value})), ans, only);
          if (!opt) row.note = `Your answer "${ans}" is not an option`;
          else { const choose = c => { c.value = opt.value; c.dispatchEvent(new Event('change', {bubbles: true})); touch(c); }; choose(el); row.status = 'filled'; row.value = opt.label; intended.push({el, row, kind: 'list', value: opt.value, again: choose}); }
        }
      } else if (studioTick(el) === 'checkbox' && row.required && studioConsent(label)) {
        // A required consent or acknowledgement (owner's decision AGENTS.md): ticked, and named in What will be
        // sent ("Ticked by Studio"), so you see every one before Submit. Never one that states a fact about you.
        if (studioOn(el)) { row.status = 'kept'; row.value = 'Ticked'; }
        else { studioPress(el, 'option'); touch(el); await sleep(0); row.status = studioOn(el) ? 'filled' : 'failed'; row.value = 'Ticked by Studio (consent)'; row.consent = true; }
      } else if (studioTick(el)) {
        row.note = 'Checkboxes and radio buttons are left to you'; // attestations live here; never guessed
      } else {
        let ans = answerFor(label, el);
        if (studioPrompt(el)) {
          if (done(row, el, studioPills(el), ans, 'choice')) { /* kept, or yours */ }
          else if (ans === undefined) row.note = 'No answer yet';
          else { const r = await promptPick(el, String(ans), only);
            if (r.none) row.note = `No option matches "${ans}". The list shows: ${r.seen.join(' / ') || 'nothing'}. Choose on the page.`;
            else { row.status = 'filled'; row.value = r.label; intended.push({el, row, kind: 'prompt', value: r.label, again: c => studioPills(c) ? null : promptPick(c, r.label, true)}); } }
          fields.push(row); continue;
        }
        // A date or month box takes only its own form (2025-09-01, 2025-09); SmartRecruiters' month picker read "09/2025" as
        // one employer. A date that could be read two ways, or without the day this box needs, is yours.
        const picker = studioClosestDeep(el, 'spl-date-field'), dated = ['date', 'month'].includes(el.type) || !!picker;
        if (dated || el.type === 'range' || studioRich(el)) {
          if (done(row, el, studioValue(el), ans, el.type)) { fields.push(row); continue; }
          if (ans === undefined) { row.note = 'No answer yet'; fields.push(row); continue; }
          const day = dated ? studioDay(String(ans).trim()) : null; let v = String(ans).trim(), bad = '';
          if (dated) { v = !day ? '' : el.type === 'month' ? day.slice(0, 7) : day.length === 10 ? day : picker?.getAttribute('type') === 'month-year' ? `${day}-01` : ''; if (!v) bad = 'This box needs a full date that reads only one way. Choose it on the page.'; }
          if (el.type === 'range') { const n = Number(v), min = Number(el.min || 0), max = Number(el.max || 100); if (!Number.isFinite(n) || n < min || n > max) bad = 'Your answer is not on this slider. Set it on the page.'; }
          if (bad) { row.note = bad; fields.push(row); continue; }
          const put = c => {
            if (studioRich(c)) { c.focus(); const r = document.createRange(); r.selectNodeContents(c); const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r); if (!document.execCommand('insertText', false, v)) { c.textContent = v; c.dispatchEvent(new InputEvent('input', {bubbles: true, composed: true})); } }
            else if (picker && c._flatpickr) c._flatpickr.setDate(v, true, 'Y-m-d');
            else { if (c.type === 'range') c.__studioSet = true; setNative(c, v); }
            touch(c);
          };
          put(el); row.status = 'filled'; row.value = String(ans); intended.push({el, row, kind: el.type === 'range' ? 'range' : 'text', value: v, again: put}); fields.push(row); continue;
        }
        if (el.maxLength >= 0 && String(el.value || ans || '').length > el.maxLength) {
          row.note = `This field allows ${el.maxLength} characters. Shorten the answer before continuing.`;
          fields.push(row);
          continue;
        }
        if (done(row, el, el.value, ans, el.type)) { /* kept, or yours */ }
        else if (ans === undefined) row.note = 'No answer yet';
        else {
          // Phone next to a country picker ("+1"): type the national number, or the page reads "+1 555…" as "1 (555) 010-010".
          let v = ans; const digits = String(ans).replace(/\D/g, '');
          const picker = /phone|mobile|tel/i.test(`${label} ${el.type} ${el.name}`) && [...(el.closest('div')?.parentElement || el.parentElement).querySelectorAll('select, button, [role=combobox], [class*="country" i], [class*="flag" i]')].some(x => x !== el && /\+\d{1,3}|country|flag/i.test(`${x.innerText || ''} ${x.className || ''} ${x.getAttribute('aria-label') || ''}`));
          // Workday puts "Country Phone Code" in its own field above the number (one employer): the number is national too.
          const codeField = /phone|mobile|tel/i.test(label) && !/extension|\bext\b/i.test(label) && [...document.querySelectorAll('label, legend')].some(l => /country (phone )?code|dial(l)?ing code|phone code/i.test(l.textContent || ''));
          if ((picker || codeField) && digits.length === 11 && digits.startsWith('1')) v = digits.slice(1);
          // A search-as-you-type box on any site (ARIA combobox: Ashby's Location, Lever's location, MUI and downshift
          // autocompletes): type it, then choose the matching suggestion (same city first). Lever's box has no role and
          // searches on keydown; it empties itself on blur unless a suggestion was chosen, so it gets no blur.
          const leverPlace = isLever && el.matches('input.location-input');
          if (leverPlace || el.getAttribute('role') === 'combobox' || /^(list|both)$/.test(el.getAttribute('aria-autocomplete') || '')) {
            const r = await typeahead(el, v, leverPlace, only);
            if (r.none) { setNative(el, ''); row.note = `No suggestion matches "${v}". The list shows: ${r.seen.join(' / ')}. Choose on the page.`; fields.push(row); continue; }
            row.status = 'filled'; row.value = el.value || r.label || v; row.samePlace = !r.unlisted && [v, home].some(x => x && studioSamePlace(x, row.value)); if (r.unlisted) row.note = 'No suggestions appeared, so it was typed as written: check the page took it.';
            intended.push({el, row, kind: r.unlisted ? 'text' : 'suggestion', value: row.value, place: row.samePlace, again: async c => { await typeahead(c, v, leverPlace, only); }}); fields.push(row); continue;
          }
          setNative(el, v); touch(el);
          if (/phone|mobile|tel/i.test(label) && el.value.replace(/\D/g, '') !== v.replace(/\D/g, '') && digits.length === 11 && digits.startsWith('1')) { v = digits.slice(1); setNative(el, v); touch(el); }
          ans = v; row.status = 'filled'; row.value = ans; intended.push({el, row, kind: 'text', value: ans, again: c => { setNative(c, ans); touch(c); }}); }
      }
    } catch (e) { row.status = 'failed'; row.note = String(e.message || e); }
    fields.push(row);
  }

  // Uploading a resume can make the site parse it and overwrite fields: wait, then reread everything we set.
  await sleep(settleMs);
  for (const it of intended.filter(x => x.kind === 'file')) {
    const {el, row, value, attachment} = it, group = attachment.area;
    // Greenhouse uploads the file itself and swaps the input for the filename, so success = filename on the page.
    if (isKula) for (let i = 0; i < 20 && !accepted(it); i++) await sleep(250);
    row.read = accepted(it) ? 'held' : failedUpload(it) ? 'failed' : 'waiting';
    if (row.read !== 'held') {
      row.status = 'needs_you';
      row.note = row.read === 'failed' ? `The page says the upload failed: attach your ${row.label === 'Attach' ? 'resume' : row.label.toLowerCase()} by hand`
        : `The page has not confirmed the upload: check the ${row.label === 'Resume' || row.label === 'Attach' ? 'resume' : row.label} field, attach by hand if needed`;
      continue;
    }
    // The box that shows the file. Ashby and Greenhouse's older embed have none Studio recognises (Tenex and
    // Otter.ai filled completely, then stopped on "Fill did not see the page accept the resume"): the nearest
    // container around the input that shows the file's name, else the form.
    let area = group; for (let a = el.parentElement; !area && a && a !== form.parentElement; a = a.parentElement) if (showsFile(a, value)) area = a;
    uploads().push({...attachment, el, area: area || form, name: value, resume: row.label === 'Resume'});
  }
  // Read back, then repair (plan 3.7): the same answer put back with its own control's steps, twice at most, and never
  // over something you changed. One that comes back the same both times is named for you, not tried again.
  const answersNow = intended.filter(x => x.kind !== 'file');
  const current = it => { // the page may have redrawn the control
    if (it.kind === 'group' ? !it.el.members[0].isConnected : !it.el.isConnected) { const c = studioFields().els.find(x => keyOf(x) === it.row.id); if (c) it.el = studioGroup(c) || c; }
    return it.el; };
  const now = it => { const c = current(it); return it.kind === 'group' ? studioGroupValue(c) : it.kind === 'select' ? selectedLabel(c) : it.kind === 'listbox' ? c.innerText.trim() : it.kind === 'list' || it.kind === 'range' ? c.value : studioValue(c); };
  const held = it => { const shows = now(it), parts = s => String(s).split(/\s*;\s*/).sort().join('; ');
    if (it.kind === 'list') return shows === it.value;
    if (it.kind === 'range') return Number(shows) === Number(it.value);
    if (it.place && [home, it.value].some(p => p && studioSamePlace(p, shows))) { it.row.value = shows; return true; }
    return globalThis.studioSame(it.kind === 'group' ? parts(it.value) : it.value, it.kind === 'group' ? parts(shows) : shows, {label: it.row.label, type: it.kind === 'text' ? it.el.type : 'choice'}); };
  const yours = it => studioEdited(current(it)), stuck = new Set();
  for (let round = 1; round <= 2; round++) {
    const bad = answersNow.filter(it => !held(it) && !yours(it) && !stuck.has(it)); if (!bad.length) break;
    const before = new Map(bad.map(it => [it, now(it)]));
    for (const it of bad) { it.row.attempts = round + 1; try { await it.again(it.el); } catch (e) { stuck.add(it); it.row.note = String(e.message || e); } await sleep(60); }
    await sleep(400);
    for (const it of bad) if (!held(it) && now(it) === before.get(it)) stuck.add(it);
  }
  for (const it of answersNow) {
    const {row} = it;
    if (held(it)) { row.read = 'held'; if (row.attempts > 1) row.note = 'The page cleared it once; Studio typed it again and it held.'; else if (swapped.has(row) && !row.note) row.note = 'The site had read something else from your resume; your answer replaced it.'; }
    else if (yours(it)) { row.read = 'changed'; row.status = now(it) ? 'kept' : 'needs_you'; row.value = now(it); row.note = 'You changed this while Fill was working, so it stays as you left it.'; }
    else { row.read = 'changed'; row.status = 'changed'; row.note = `Didn't hold: the page shows "${now(it) || ''}", Studio filled "${it.value}"`; }
  }
  // A phone the page refuses in one form is offered in the two others it may want: the same number, never another.
  for (const it of answersNow) {
    const {row} = it, c = it.el, refused = () => studioFieldState(c, row, true).state === 'invalid';
    if (it.kind !== 'text' || row.read !== 'held' || !/phone|mobile|\btel/i.test(`${row.label} ${c.type}`) || yours(it) || !refused()) continue;
    const digits = String(it.value).replace(/\D/g, '').replace(/^1(?=\d{10}$)/, ''), was = c.value; if (digits.length !== 10) continue;
    const forms = [digits, `+1${digits}`, `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}`].filter(x => x !== was).slice(0, 2);
    for (const x of forms) { setNative(c, x); touch(c); await sleep(200); row.attempts = (row.attempts || 1) + 1; if (!refused()) { row.value = c.value; break; } }
    if (refused()) { setNative(c, was); touch(c); }
  }
  for (const c of controls.values()) if (c.type !== 'file' && (c.members ? studioGroupValue(c) : studioValue(c))) globalThis.__studioHad.add(c.members ? c.members[0] : c);
  // An education entry this Fill added whose school didn't stick is removed again: an empty entry blocks submitting.
  for (const n of addedEdu.reverse()) {
    const school = document.getElementById(`school--${n}`); if (!school || selectedLabel(school)) continue;
    let rm = null;
    for (let up = school.parentElement; up && up !== form && !rm; up = up.parentElement) { if (up.querySelector('#school--0') && n !== 0) break; rm = up.querySelector('button[aria-label="Remove education"]'); }
    if (rm) { studioPress(rm, 'add'); await sleep(150); }
    for (const f of fields) if (new RegExp(`--${n}$`).test(f.id)) { f.status = 'skipped'; f.required = false; f.note = rm ? 'Your previous school is not in the site\'s list, so the extra education entry was removed' : 'Your previous school is not in the site\'s list: remove this education entry on the page'; }
  }
  // An entry that is complete but not saved yet isn't an empty section: Next saves it first (studioNextStep).
  const unsaved = k => studioDeep(srSection(k), `[data-test="${k}-edit-form"]`).some(f => { const must = studioDeep(f, 'input, textarea').filter(isRequired); return must.length > 0 && must.every(i => i.value.trim()); });
  if (isSmartRecruiters) for (const [k, name] of Object.entries(SR_SECTIONS)) if (srEmpty(k)) // an optional one is shown too, but never holds up the application
    fields.push(unsaved(k) ? {id: `sr-${k}`, label: `${name}: entry not saved yet`, type: 'entries', required: false, status: 'skipped', value: null, note: 'Complete: press its Save, or let Fill press it before Next'} : {id: `sr-${k}`, label: `${name}: add at least one entry`, type: 'entries', required: srRequired(k), status: 'needs_you', value: null,
      note: srBox ? 'The resume box did not add one: press + Add on the page' : 'Press + Add on the page, or drop your resume into Easy Apply at the top'});
  // For the run's record (2.3): the kind of control, how often it was tried, whether it held and what the page says.
  for (const [row, c] of controls) Object.assign(row, {kind: studioKind(c), attempts: row.attempts || (row.status === 'filled' || row.read ? 1 : 0), read: row.read || 'none',
    ...studioFieldState(c, row, isExact(row.id, row.label))});
  const blocking = fields.filter(f => f.required && !['filled', 'kept'].includes(f.status));
  return {ok: true, url: location.href, fields, summary: {
    filled: fields.filter(f => f.status === 'filled').length, kept: fields.filter(f => f.status === 'kept').length,
    needsYou: fields.filter(f => ['needs_you', 'failed', 'changed'].includes(f.status)).length, requiredOpen: blocking.length}};
};
// ---- Page states: what this page is, from one table, first match wins. The side panel decides from this (and the
// server checks receipts with the same confirmation wording: tests/integration/states.test.ts fails if they drift).
// Every state is tested against saved real pages, including the traps (a job description ending "Thank you for
// applying!", Greenhouse's code step inside a still-present form).
const STUDIO_CONFIRMATION = /\b(?:your application (?:has been |was )?(?:successfully )?(?:submitted|received)|application (?:has been |was )(?:successfully )?(?:submitted|received)|thanks? (?:you )?for applying|application submitted|thanks? (?:you )?for submitting your application|we(?:'ve| have) received your application)\b/i;
const STUDIO_CLOSED = /\b(?:page (?:you requested )?(?:was |is )?not found|job not found|page (?:you are|you['’]re) looking for (?:doesn['’]t|does not|no longer) exists?|no longer (?:accepting applications|available|open|active|exists)|(?:job|position|posting|page) (?:does not|doesn['’]t) exist|couldn['’]t find this job|hiring for this position has been put on hold|(?:don['’]t|do not) (?:currently )?have any open positions|there['’]s nothing here|position has been filled|(?:job|posting|position) (?:has )?(?:expired|closed)|this job is closed|job (?:you are looking for|you're looking for) (?:is|was) (?:not found|no longer))\b/i;
// Other bot checks showing (plan 1.9): Cloudflare Turnstile, Arkose / FunCaptcha, DataDome, PerimeterX ("press and
// hold"), and a page that only asks if you're human. Read, never touched: each is a stop, and yours. One that shows
// nothing (no size, or hidden until it's needed) has nothing to solve. A Turnstile you can see that has already passed
// still stops an automatic run. Only a Fill you pressed goes on past it (the panel says so each time it adds this file,
// in __studioPressed; a page where it hasn't is treated as a run's).
const BOT_HOST = /(^|\.)(challenges\.cloudflare\.com|arkoselabs\.com|funcaptcha\.com|captcha-delivery\.com|perimeterx\.net|px-cdn\.net|px-cloud\.net|px-captcha\.com|hsprotect\.net)$/i;
const BOT_FRAME = /cloudflare security challenge|arkose|funcaptcha|datadome|(human )?verification challenge/i;
const BOT_BOX = '.cf-turnstile, #FunCaptcha, .funcaptcha, [id^="px-captcha"], #challenge-running, #challenge-stage, #challenge-form';
const BOT_WORDS = new RegExp(['\\b(verify|verifying|confirm|prove|check|checking|make sure|ensure)( that| if)? (you are|you[\'’]re)( an?( actual)?)? human\\b',
  '\\bpress (&|and) hold\\b', '\\b(are you|you are not|you[\'’]re not|i[\'’]?m not|i am not) a (robot|bot)\\b', '\\bare you (a )?human\\b',
  '\\bchecking (your browser|if the site connection is secure)\\b', '\\breview the security of your connection\\b', '\\bperforming security verification\\b'].join('|'), 'i');
const studioBotCheck = () => {
  // A check's own frame can't tell whether it shows: the page around it does.
  if (window !== window.top && BOT_HOST.test(location.hostname)) return false;
  const shown = el => { const r = el.getBoundingClientRect();
    return r.width > 2 && r.height > 2 && r.right > 0 && r.bottom + scrollY > 0 && el.checkVisibility({opacityProperty: true, visibilityProperty: true}); };
  const theirs = f => BOT_FRAME.test(f.title) || (URL.canParse(f.src) && BOT_HOST.test(new URL(f.src).hostname));
  const ANSWER = '[name="cf-turnstile-response"]', typed = 'input:not([type=hidden]), select, textarea, button';
  // Only a Turnstile, and only by its own answer: another check beside a passed one is still yours.
  const passed = el => { const turnstile = el.closest('.cf-turnstile') || (el.matches('iframe') ? /cloudflare/i.test(el.title + el.src) && el.parentElement : el.querySelector(ANSWER) && el);
    const answers = turnstile ? [...turnstile.querySelectorAll(ANSWER)] : []; return answers.length > 0 && answers.every(x => x.value); };
  // Turnstile's frame can be in a closed shadow root, where only the element it was drawn in is seen. Its hidden answer
  // box sits in that element (a page's own copy of the answer sits in its form, with the fields).
  const boxes = studioDeep(document, `iframe, ${BOT_BOX}, ${ANSWER}`).map(el => el.matches('iframe') ? (theirs(el) ? el : null)
    : el.matches(ANSWER) ? (el.parentElement?.querySelector(typed) || el.parentElement?.matches('form, body') ? null : el.parentElement) : el);
  if (boxes.some(el => el && shown(el) && !(globalThis.__studioPressed === true && passed(el)))) return true;
  // A page of only such words, with nothing to fill in: beside a form they are a note about an invisible check.
  if (window !== window.top || studioDeep(document, 'input:not([type=hidden]), select, textarea').some(shown)) return false;
  const words = document.body?.innerText || '';
  return /^just a moment/i.test(document.title) || (words.length < 1500 && BOT_WORDS.test(words));
};
// A CAPTCHA you have to solve: reCAPTCHA's checkbox or its challenge popup, hCaptcha's, or Workday's. Not Google's
// invisible reCAPTCHA (Greenhouse loads it on every form: only the small badge shows, with nothing to solve).
const studioCaptcha = () => studioBotCheck() || [...document.querySelectorAll('iframe[src*="recaptcha" i], iframe[src*="hcaptcha" i], [data-automation-id="captcha"]')].some(el => {
  if (!studioVisible(el) || el.closest('.grecaptcha-badge')) return false;
  if (el.tagName !== 'IFRAME') return true;
  const src = el.getAttribute('src') || '';
  if (/[?&]size=invisible\b/i.test(src)) return false;
  return /\/(anchor|bframe)\b|hcaptcha\.com\/captcha|checkbox/i.test(src);
});
const STUDIO_SIGNUP_WORDS = /^(sign in|sign-in|log in|login|create( an| my| your)? account|sign up|register|create|continue|next|submit|verify|verify code|confirm|continue with e-?mail|already have an account\??( sign in| log in)?|new user\??( create (an )?account| register| sign up)?)$/i;
// Which step of how many a multi-page form says it is on: "Step 2 of 5", "2 of 5", or a step list marking the current one.
const studioStepOf = () => {
  const m = /\b(?:step|page)\s*(\d{1,2})\s*(?:of|\/)\s*(\d{1,2})\b/i.exec(document.body.innerText) || /\b(\d{1,2})\s+of\s+(\d{1,2})\s+steps?\b/i.exec(document.body.innerText);
  if (m) return {at: Number(m[1]), of: Number(m[2])};
  const cur = document.querySelector('[aria-current="step"]'), list = cur?.closest('ol, ul');
  if (cur && list) { const items = [...list.children]; return {at: items.findIndex(li => li === cur || li.contains(cur)) + 1, of: items.length}; }
  return null;
};
globalThis.studioStepOf = studioStepOf;
// An Auto-apply run on another site's multi-page form: press this page's Next (the guard decides if it may).
globalThis.studioNextStep = async function studioNextStep() {
  // An entry still open is saved first, as you would: Next would lose it or refuse.
  const open = () => isSmartRecruiters ? studioDeep(document, '[data-test="experience-edit-form"], [data-test="education-edit-form"]').filter(studioVisible) : [];
  for (const form of open()) {
    const save = studioDeep(form, '[data-test="experience-save"], [data-test="education-save"]').flatMap(x => studioDeep(x, 'button'))[0];
    try { if (save && !save.disabled) studioPress(save, 'entry'); } catch { /* still open: said below */ }
    for (let t = 0; t < 20 && form.isConnected && studioVisible(form); t++) await new Promise(r => setTimeout(r, 100));
  }
  if (open().length) return {pressed: false, note: 'an Experience or Education entry is still open: finish it and press its Save'};
  const b = studioNextButton();
  if (!b) return {pressed: false, note: "the page doesn't show it is a step before the last, or has no Next button"};
  if (b.disabled || b.getAttribute('aria-disabled') === 'true') return {pressed: false, note: 'its Next is greyed out, so the page still wants something'};
  const was = globalThis.__studioStep; globalThis.__studioNextOk = globalThis.__studioStep = true;
  try { studioPress(b, 'next'); return {pressed: true}; } catch (e) { globalThis.__studioStep = was; return {pressed: false, note: String(e.message || e)}; } finally { globalThis.__studioNextOk = false; }
};
// What a step shows, for telling whether Next went on: its number, its questions by name, and what the page still wants.
// Never what a field holds. After a Fill, your own press of Next counts as Studio's, so the next page can be read.
globalThis.studioStepNow = function studioStepNow() {
  const {form, els} = studioFields(), name = el => String(studioGroup(el)?.label || studioLabel(el) || el.name || el.id).replace(/\s+/g, ' ').trim().slice(0, 120);
  if (!globalThis.__studioStepWatch) { globalThis.__studioStepWatch = true;
    document.addEventListener('click', ev => { const b = ev.composedPath?.().find(x => x.matches?.('button, [role="button"], input')); if (ev.isTrusted && b && (STUDIO_NEXT.test(studioWords(b)) || STUDIO_NEXT_CLEAR.test(studioWords(b)))) globalThis.__studioStep = true; }, true); }
  const seen = els.filter(studioVisible), unique = list => [...new Set(list.map(name).filter(Boolean))];
  return {form: !!form, step: studioStepOf(), names: unique(els), next: !!studioNextButton(), last: studioSubmitShows(null), state: globalThis.studioState().state,
    wants: form ? [...new Set([...globalThis.studioSubmissionCheck().invalidFields, ...unique(seen.filter(el => el.getAttribute('aria-invalid') === 'true'))])].slice(0, 20) : [],
    says: studioDeep(document, '[role="alert"], [aria-live="assertive"]').filter(studioVisible).map(e => e.innerText.trim()).filter(Boolean).length};
};
globalThis.studioShows = name => showsFile(document.body, name); // does the page show this file's name?
// Next, without its arrow or "&" (studioWords). CLEAR says by itself that another step follows.
const STUDIO_NEXT = /^(next|continue|save( and)? continue)$/i;
const STUDIO_NEXT_CLEAR = /^(next( (step|page|section))?|save( and)? next|save and continue|save continue|(save and )?continue to (the )?next (step|page|section))$/i;
const studioSubmitShows = but => studioDeep(document, 'button, input[type="submit"]').some(b => b !== but && studioVisible(b) && STUDIO_IRREVERSIBLE.test(studioPressText(b)));
const studioNextButton = () => { const {form} = studioFields(), step = studioStepOf();
  const all = root => studioDeep(root, 'button, input[type="submit"], input[type="button"], [role="button"]').filter(x => studioVisible(x) && (STUDIO_NEXT_CLEAR.test(studioWords(x)) || (step && STUDIO_NEXT.test(studioWords(x)))));
  return (form && all(form)[0]) || all(document)[0] || null; };
const STUDIO_OPEN = /^(apply( now| here| online| today| manually| for (this|the) (job|role|position|opening)( now| online)?)?|i'?m interested|(start|begin) (your |my |an |the )?application|apply (on|at|via) (the )?(company|employer)('s)? (site|website))$/i;
// A button's words without curly quotes, arrows, icons or a closing "!" ("I’m interested", "Apply now →").
const studioWords = el => (studioText(el) || el.value || el.getAttribute?.('aria-label') || '').replace(/[\u2018\u2019]/g, "'").replace(/[^\p{L}\p{N}'\s]+/gu, ' ').replace(/\s+/g, ' ').trim();
// Another job's Apply: one in a list or block of other openings, or a link to LinkedIn, Google and the like.
const STUDIO_OTHER_JOBS = '[class*="related" i], [class*="similar" i], [class*="recommended" i], [class*="other-jobs" i], [id*="related" i], [id*="similar" i], aside';
const studioApplyButtons = () => studioDeep(document, 'a, button, [role="button"], input[type="button"]').filter(e => {
  if (!STUDIO_OPEN.test(studioWords(e)) || !studioVisible(e) || studioClosestDeep(e, 'form') || studioClosestDeep(e, STUDIO_OTHER_JOBS)) return false;
  try { return !e.matches('a[href]') || !NAV_OFFSITE.test(new URL(e.getAttribute('href'), location.href).hostname); } catch { return true; }
});
// The page's own Apply comes before one in a list. Two that lead to different places in a list are other jobs': none.
const studioApplyButton = () => { const all = studioApplyButtons(), own = all.find(e => !studioClosestDeep(e, 'li, article, tr'));
  return own || (new Set(all.map(e => e.href || studioWords(e))).size === 1 ? all[0] : undefined); };
// Apply opened a small menu instead of a form: by hand, never through LinkedIn, Google or a resume reader.
const studioApplyMenu = () => studioDeep(document, '[role="menu"] a, [role="menu"] button, [role="menuitem"], [role="dialog"] a, [role="dialog"] button').find(e => studioVisible(e) && !studioClosestDeep(e, 'form')
  && /^(apply (manually|by hand|without (a )?(resume|account|signing in)|as (a )?guest)|continue (manually|as (a )?guest)|fill (it )?(in|out) manually|enter manually)$/i.test(studioWords(e)));
// Nothing on the page to press about applying, only an address to write to. A line about help or an accommodation is not
// that ("If you need help to apply, email ...").
const studioMailOnly = () => {
  if (studioDeep(document, 'a:not([href^="mailto:"]), button, [role="button"], input[type="button"]').some(e => studioVisible(e) && /\bappl(y|ication)\b|\binterested\b/i.test(studioWords(e)))) return false;
  const how = /\b(to apply|apply by|(send|email) (us )?(your |a )?(resume|résumé|cv))\b/i, help = /accommodat|assist|disabilit|\bhelp\b|question/i;
  return document.body.innerText.split(/\n|(?<=[.!?])\s/).some(line => how.test(line) && !help.test(line) && /[\w.+-]+@[\w-]+\.\w{2,}/.test(line))
    || studioDeep(document, 'a[href^="mailto:"]').some(a => studioVisible(a) && /^(apply( now| by email| via email)?|(send|email) (us )?your (resume|résumé|cv))$/i.test(studioWords(a)));
};
// (Closed wordings measured on Recruitee, Teamtailor, Jobvite, JazzHR, Breezy and Paylocity.)
// Fill on a posting page whose form is one Apply away: press it (a link opens the form's page, ending this script).
// With wait 0 it answers right after the press, before a link can end this script.
globalThis.studioOpenApplication = async function studioOpenApplication(wait = 8000) {
  if (studioFields().form) return {clicked: false};
  const a = studioApplyButton(); if (!a) return {clicked: false};
  studioPress(a, 'open');
  for (let t = 0; t < wait && !studioFields().form; t += 200) { await new Promise(r => setTimeout(r, 200)); if (globalThis.studioOpenByHand()) break; }
  return {clicked: true};
};
// One menu level, when Apply opened one: the choice to fill it in by hand.
globalThis.studioOpenByHand = () => { const m = !studioFields().form && studioApplyMenu(); if (!m) return false; try { studioPress(m, 'menu'); return true; } catch { return false; } };
// The navigator's view of a page (phase 5): its visible links and buttons outside forms, numbered, with their words and
// where a link goes. Only links on this site or a job site's (an employer's ATS); never mail, phone, scripts, social
// media or job boards. No form values: there is no form on such a page, and nothing typed is read.
const NAV_OFFSITE = /(^|\.)(linkedin|facebook|twitter|x|instagram|youtube|tiktok|glassdoor|indeed|ziprecruiter|google|apple)\.com$/i;
const NAV_ATS = /(^|\.)(greenhouse\.io|lever\.co|ashbyhq\.com|myworkday(jobs|site)?\.com|smartrecruiters\.com|icims\.com|jobvite\.com|workable\.com|recruitee\.com|bamboohr\.com|taleo\.net|successfactors\.(com|eu)|oraclecloud\.com|rippling\.com|breezy\.hr|applytojob\.com|paylocity\.com|ultipro\.com|ukg\.net|dayforcehcm\.com|kula\.ai)$/i;
// Never the way to a form, whatever a page or the model says.
const NAV_NEVER = /\b(sign in|log ?in|sign up|create (an |my )?account|register|share|save( this)? job|job alerts?|cookies?|privacy|(with|via|using) (linkedin|google|facebook|indeed|apple|seek))\b/i;
const navSite = h => h.split('.').slice(-2).join('.');
globalThis.studioNavCandidates = function studioNavCandidates() {
  const found = [], here = navSite(location.hostname);
  for (const el of studioDeep(document, 'a[href], button, [role="button"], input[type="button"]')) {
    if (!studioVisible(el) || studioClosestDeep(el, 'form, nav[aria-label*="cookie" i], [id*="cookie" i], footer')) continue;
    const text = (el.innerText || el.value || el.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim();
    if (!text || text.length > 80 || NAV_NEVER.test(text) || STUDIO_IRREVERSIBLE.test(text.replace(/\bapply now\b/ig, ''))) continue;
    let href;
    if (el.matches('a[href]')) { try { const u = new URL(el.getAttribute('href'), location.href);
      if (!/^https?:$/.test(u.protocol) || NAV_OFFSITE.test(u.hostname) || (navSite(u.hostname) !== here && !NAV_ATS.test(u.hostname))) continue;
      if (u.href.split('#')[0] === location.href.split('#')[0]) continue; href = u.href; } catch { continue; } }
    found.push({el, row: href ? {text, href} : {text}});
  }
  // The model is given 60 at most: the ones about applying first, then page order (a long menu used to push Apply out).
  const near = x => /\b(apply|application|interested)\b/i.test(x.row.text) ? 0 : /\/(apply|jobs?|careers?|positions?)\b/i.test(x.row.href || '') ? 1 : 2;
  const kept = found.map((x, i) => ({...x, i})).sort((a, b) => near(a) - near(b) || a.i - b.i).slice(0, 60);
  globalThis.__studioNav = kept.map(x => x.el);
  return {candidates: kept.map(x => x.row), title: document.title.slice(0, 200), heading: (document.querySelector('h1')?.innerText || '').trim().slice(0, 200)};
};
// Press the navigator's choice, if it is still the control it was (same words), through the guard. A link that would
// open a new tab opens here, so the run follows it.
globalThis.studioNavPress = function studioNavPress(i, text) {
  const el = globalThis.__studioNav?.[i];
  if (!el?.isConnected || (el.innerText || el.value || el.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim() !== text) return {refused: true, note: 'The page changed before the press. Fill again.'};
  try { if (el.matches('a[target]')) el.target = '_self'; studioPress(el, 'navigate'); return {pressed: true}; }
  catch (e) { return {refused: true, note: String(e.message || e)}; }
};
const STUDIO_STATES = [
  {state: 'captcha', test: () => studioCaptcha() && 'a CAPTCHA is showing'},
  {state: 'code_step', test: () => { const b = studioCodeBoxes(); return b && `a ${b.kind === 'split' ? `${b.length}-box` : 'one-box'} code entry`; }},
  {state: 'sign_in_wall', test: () => (document.querySelector('[data-automation-id="signInContent"], [data-automation-id="SignInWithEmailButton"]') && 'Workday sign-in')
    || ([...document.querySelectorAll('input[type="password"]')].some(studioVisible) && !document.querySelector('#application-form') && 'a password box')
    || (studioEmailFirst() && 'a sign-in that asks for the email first')},
  {state: 'application_form', test: () => { const {form, score} = studioFields(); return form && score >= 5 && `an application form (${form.id ? '#' + form.id : form.dataset?.automationId || 'form'})`; }},
  // A refusal, by the answer the site gave the page itself or a page that says only that: left alone, never tried another way.
  {state: 'refused', test: () => { if (window !== window.top) return false; const n = performance.getEntriesByType('navigation')[0]?.responseStatus, words = document.body.innerText.trim();
    return !studioApplyButton() && (([401, 403, 429, 503].includes(n) && `the site answered ${n}`) || (words.length < 600 && /^(access denied|403 forbidden|forbidden|429|too many requests|request blocked|you have been blocked|sorry, you have been blocked)\b/im.test(words) && 'the site refused this page')); }},
  // A job description can end "Thank you for applying!": a page still offering Apply is not a confirmation.
  {state: 'confirmation', test: () => { const m = !studioApplyButton() && STUDIO_CONFIRMATION.exec(document.body.innerText); return m && `"${m[0]}"`; }},
  {state: 'closed', test: () => { const m = STUDIO_CLOSED.exec(document.body.innerText); return m && `"${m[0]}"`; }},
  {state: 'job_page', test: () => { const a = studioApplyButton(); return a && `an "${studioWords(a)}" button`; }},
  {state: 'error_page', test: () => { const e = isWorkday && document.querySelector('[data-automation-id="errorContainer"]'); return e && studioVisible(e) && `"${(e.querySelector('[data-automation-id="errorMessage"]')?.innerText || 'no message').replace(/\s+/g, ' ').trim().slice(0, 160)}"`; }},
  // Still drawing: Workday's own loading step, or a page with nothing on it to see yet (Meta's, behind a progress bar).
  {state: 'loading', test: () => (isWorkday && document.querySelector('[data-automation-id="applyFlowLoadingPage"]') && "Workday's step is loading")
    || (window === window.top && !studioDeep(document, 'h1, h2, p, a, button, input, iframe').some(studioVisible) && 'nothing shows on the page yet')},
  {state: 'apply_by_email', test: () => studioMailOnly() && 'applications go to an email address'},
];
// F13 auto-apply: press the application form's Submit, once. The grant comes from the dashboard, which issues it only
// after its readiness check passed (every required field, approved resume, pre-approved sensitive answers, Tested site).
// F13 Workday steps: where the application is (My Information, My Experience, …, Review) and any errors it shows.
globalThis.studioWorkdayStep = function studioWorkdayStep() {
  const active = document.querySelector('[data-automation-id="progressBarActiveStep"]');
  const step = (active ? [...active.querySelectorAll('label')].map(l => l.innerText.trim()).filter(t => t && !/^current step/i.test(t)).pop() || active.innerText : document.querySelector('[data-automation-id="pageHeading"]')?.innerText || '').trim();
  const errors = [...document.querySelectorAll('[data-automation-id="errorMessage"], [data-automation-id="errorBanner"], [role="alert"]')].filter(studioVisible).map(e => e.innerText.trim()).filter(Boolean).slice(0, 5);
  return {step, review: /^review$/i.test(step), errors, hasNext: [...document.querySelectorAll('button')].some(b => STUDIO_NEXT_IDS.has(b.dataset?.automationId || '') && studioVisible(b))};
};
// Press Save and Continue once (an auto-apply run on Workday). Review's Submit is never pressed here.
globalThis.studioWorkdayNext = async function studioWorkdayNext() {
  const btn = [...document.querySelectorAll('button')].find(b => STUDIO_NEXT_IDS.has(b.dataset?.automationId || '') && studioVisible(b));
  if (!btn) return {ok: false, error: 'no Save and Continue button'};
  globalThis.__studioNextOk = 'workday';
  try { studioPress(btn, 'next'); return {ok: true}; } finally { globalThis.__studioNextOk = false; }
};
// pressed: false only where it stopped before the click (a refused press is thrown before it too). After the click it is
// true. If the click itself fails, there's no answer at all, and the panel treats that as maybe pressed.
globalThis.studioSubmit = async function studioSubmit({grant} = {}) {
  const no = error => ({ok: false, pressed: false, error});
  if (!grant) return no('no grant');
  const {form} = studioFields(); if (!form) return no('no application form on this page');
  // Ashby keeps Submit beside the form Studio reads, not in it (every saved page). A required question out there
  // (its survey sits between the two) was never read or checked, so then Submit is yours.
  const root = isAshby ? form.parentElement : form;
  if ([...root.querySelectorAll('[class*="_required"], [required], [aria-required="true"]')].some(x => !form.contains(x))) return no('a required question is outside the form Studio reads: answer it and submit on the page yourself');
  // One Submit only (7.2): with two, which one sends this application isn't sure.
  const all = [...root.querySelectorAll('button, input[type="submit"]')].filter(b => studioVisible(b) && studioSaysSubmit(b)), btn = all[0];
  if (!btn) return no('no Submit button on the form');
  if (all.length > 1) return no(`the form has ${all.length} Submit buttons, so which one is right is yours to say`);
  if (btn.disabled || btn.getAttribute('aria-disabled') === 'true') return no('its Submit button is greyed out');
  globalThis.__studioSubmitOk = true;
  try { studioPress(btn, 'submit'); return {ok: true, pressed: true}; } finally { globalThis.__studioSubmitOk = false; }
};
// What the page says after Submit, short of a confirmation (7.3): the fields it marks, by name, and whether it says the
// application didn't go through. Never its own words, which may quote an answer, and never proof that nothing was sent.
globalThis.studioAfterSubmit = () => ({marked: studioFields().form ? globalThis.studioSubmissionCheck().invalidFields : [],
  refused: /\b(couldn['’]t|could not|unable to|failed to) (be )?(submit|submitted|process|send)\b|\b(submission|application) (has )?(failed|was not submitted|wasn['’]t submitted)\b|\bflagged as (possible |potential )?spam\b/i.test(document.body.innerText)});
globalThis.studioState = function studioState() {
  for (const {state, test} of STUDIO_STATES) { const why = test(); if (why) return {state, why}; }
  return {state: 'unknown', why: 'none of the known page states'};
};
globalThis.studioState.confirmation = STUDIO_CONFIRMATION.source;

// Read-only handle for extension/recipes.js: the same guard, visibility and label rules, never a second copy of them.
globalThis.studioKit = Object.freeze({press: studioPress, pills: studioPills, pickRow: studioPickRow, visible: studioVisible, label: studioLabel, state: () => globalThis.studioState(), Refused: StudioRefused});

// A refused press comes back as a result, not a thrown error (an exception in an injected script doesn't reliably
// reach the side panel): {ok: false, status: 'error', refused: true, note} — the panel shows the note and stops.
for (const name of ['studioFill', 'studioFillProfile', 'studioPrepareProfile', 'studioAccount', 'studioWorkdayStart', 'studioOpenApplication', 'studioCode', 'studioSubmit', 'studioWorkdayNext']) {
  const fn = globalThis[name]; if (!fn || fn.__guarded) continue;
  const guarded = async (...args) => { try { return await fn(...args); } catch (e) { if (e instanceof StudioRefused) return {ok: false, status: 'error', refused: true, clicked: false, ...(name === 'studioSubmit' ? {pressed: false} : {}), error: e.message, note: e.message}; throw e; } };
  guarded.__guarded = true; globalThis[name] = guarded;
}
})();

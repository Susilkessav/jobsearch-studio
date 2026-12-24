// Forms with several pages (docs/UNIVERSAL-APPLYING.md, phase 6): your own Fill goes page by page with the page's Next and
// stops at the one with Submit; an answer refused after Next is put back at most twice; a page it was on before, a sign-in,
// or a button that may send the application stops it; the approved resume counts only while the page shows it; Workday
// goes on to Review; a job already on the page is never added twice.
import test, {describe} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {chromium} from 'playwright';
import {world, SHA, THANKS, type World} from './panel-fixture.ts';
import {expandRecipe, type Recipe} from '../../apps/server/src/recipes.ts';

const URL1 = 'https://jobs.lever.co/acme/11111111-1111-4111-8111-111111111111/apply';
const box = (id: string, label: string, more = '') => `<label for="${id}">${label}</label><input id="${id}" ${more}>`;
const who = box('first_name', 'First Name') + box('last_name', 'Last Name') + box('email', 'Email')
  + '<fieldset><label for="resume">Resume</label><input id="resume" type="file" onchange="file = this.files[0].name; up.textContent = file"><span id="up"></span></fieldset>';
const ask = box('phone', 'Phone') + box('li', 'LinkedIn Profile');
const next = '<button type="button" onclick="next()">Next</button>', submit = '<button type="submit">Submit application</button>';
// Pages drawn in place, one after another. `on` runs before each move with n, the page being left; true keeps it there.
const steps = (pages: string[], on = '') => `<form id="f"></form><div id="err"></div><script>var file = '', n = 0, tries = 0, up; const pages = ${JSON.stringify(pages)};
  const show = i => { n = i; f.innerHTML = pages[i].replace('FILE', file); up = document.getElementById('up'); err.innerHTML = ''; };
  const alertIt = t => { err.innerHTML = '<p role="alert">' + t + '</p>'; };
  function next() { tries++; did('NEXT ' + (n + 1)); if ((() => { ${on} })()) return; show(n + 1); }
  f.onsubmit = e => { e.preventDefault(); pressedSubmit(); document.body.innerHTML = ${JSON.stringify(THANKS)}; }; show(0);</script>`;
// Four at a time: each has its own browser and server, and most of a page's time is waiting.
describe('pages', {concurrency: 4}, () => {
const nexts = (w: World) => w.log.filter(x => x.startsWith('NEXT')).map(x => x.slice(5)).join();

const fills = (name: string, pages: Record<string, string>, check: (w: World, page: import('playwright').Page, msg: string) => Promise<void>, url = URL1) => test(name, async () => {
  const b = await chromium.launch(), w = await world(b, {pages});
  try {
    await w.add('Acme', url); const {page} = await w.tab(url), panel = await w.panel();
    await panel.waitForFunction(() => /Acme/.test(document.getElementById('job')!.textContent!));
    await panel.click('#fill');
    await panel.waitForFunction(() => !(document.getElementById('fill') as HTMLButtonElement).disabled, null, {timeout: 60000});
    await check(w, page, await panel.locator('#msg').innerText());
    assert.equal(w.submits, 0, 'Submit is never pressed');
  } finally { await w.close(); await b.close(); }
});
const lastLog = (w: World) => w.of('/fill-log$').at(-1)!.body;

fills('Three pages: a page of questions only is read after Next, and it stops at Submit with the resume shown', {
  [URL1]: steps([who + next, ask + next, `<p>FILE</p>${box('city', 'City')}${submit}`]),
}, async (w, page, msg) => {
  assert.equal(nexts(w), '1,2'); assert.match(msg, /Page 3 is filled, and it's the last one/); assert.doesNotMatch(msg, /doesn't show/);
  assert.equal(await page.locator('#city').count(), 1);
  assert.deepEqual([lastLog(w).uploadedSha, lastLog(w).summary.step, lastLog(w).summary.resumeStep], [SHA, 3, 1]);
});
fills("A last page that doesn't show the resume says so, and no resume is counted for it", {
  [URL1]: steps([who + next, box('city', 'City') + submit]),
}, async (w, _page, msg) => { assert.match(msg, /doesn't show .*_Resume\.pdf, attached on step 1/); assert.equal(lastLog(w).uploadedSha, undefined); });
fills('An answer the page clears after Next is put back, then Next goes on', {
  [URL1]: steps([who + next, ask + next, box('city', 'City') + submit], "if (n === 1 && tries < 3) { phone.value = ''; phone.setAttribute('aria-invalid', 'true'); phone.oninput = () => phone.removeAttribute('aria-invalid'); alertIt('Enter your phone'); return true; }"),
}, async (w, _page, msg) => { assert.equal(nexts(w), '1,2,2'); assert.match(msg, /last one/); });
fills('An error it cannot fix stops by name, without pressing Next over and over', {
  [URL1]: steps([who + next, ask + next, submit], "if (n === 1) { phone.setAttribute('aria-invalid', 'true'); alertIt('Not accepted'); return true; }"),
}, async (w, _page, msg) => { assert.equal(nexts(w), '1,2,2'); assert.match(msg, /still wants "Phone"/); });
fills('A question that appears only after Next is answered on the same page', {
  [URL1]: steps([who + next, box('phone', 'Phone') + '<div id="more"></div>' + next, box('city', 'City') + submit], `if (n === 1 && tries < 3) { more.innerHTML = '${box('li', 'LinkedIn Profile', 'required')}'; return true; } if (n === 1) did('LI ' + !!li.value);`),
}, async (w, _page, msg) => { assert.equal(nexts(w), '1,2,2'); assert.ok(w.log.includes('LI true')); assert.match(msg, /last one/); });
fills('Next that leads back to an earlier page stops', {
  [URL1]: steps([who + next, ask + next], 'if (n === 1) { show(0); return true; }'),
}, async (w, _page, msg) => { assert.equal(nexts(w), '1,2'); assert.match(msg, /back to a page/); });
fills('A sign-in that comes back after Next is yours', {
  [URL1]: steps([who + next, '<h2>Sign in</h2><label for="pw">Password</label><input id="pw" type="password"><button type="button">Sign in</button>']),
}, async (_w, page, msg) => { assert.match(msg, /sign in again/); assert.equal(await page.inputValue('#pw'), ''); });
for (const [what, button] of [['may send the form', '<button type="submit">Continue</button>'], ["doesn't say another page follows", '<button type="button" onclick="pressedSubmit()">Continue</button>'],
  ['says it submits', '<button type="button" onclick="pressedSubmit()" aria-label="Next: submit application">Next</button>']] as const) fills(`A button that ${what} is never pressed`, {
  [URL1]: steps([`${what.startsWith('may') ? '<p>Step 1 of 2</p>' : ''}${who}${button}`]),
}, async (w, page) => { assert.equal(nexts(w), ''); assert.equal(await page.inputValue('#first_name'), 'Alex', 'the page is still filled'); });
fills('A next page that loads by itself is read; opened on its own it is not an application', {
  [URL1]: `<form id="f">${who}</form><script>var file, up = document.getElementById('up');</script><button type="button" onclick="location.href='${URL1}?step=2'">Next</button>`,
  [`${URL1}?step=2`]: `<form>${ask}${submit}</form>`,
}, async (w, page, msg) => {
  assert.match(page.url(), /step=2/); assert.notEqual(await page.inputValue('#phone'), ''); assert.match(msg, /last one/);
  await page.reload(); await page.addScriptTag({content: readFileSync('extension/filler.js', 'utf8')});
  assert.equal(await page.evaluate(() => (window as any).studioHasForm()), false, 'after a reload nothing says it belongs to the form before it');
});
const EMBED = 'https://job-boards.greenhouse.io/embed/job_app?for=acme&token=8402093', PAGE = 'https://careers.acme.example/job/8402093/apply?gh_jid=8402093';
fills('Steps inside a frame go on in that frame', {
  [PAGE]: `<h1>Data Engineer</h1><iframe style="width:600px;height:500px" src="${EMBED}"></iframe>`, [EMBED]: steps([who + next, ask + submit]),
}, async (w, page, msg) => { assert.equal(nexts(w), '1'); assert.match(msg, /last one/); assert.notEqual(await page.frames()[1].inputValue('#phone'), ''); }, PAGE);

// Workday: its own step names, Save and Continue, and Review, where it stops.
const WD = 'https://acme.wd1.myworkdayjobs.com/en-US/Ext/job/Boston/Data-Engineer_R1/apply/applyManually';
const wd = (on = '', review = '<p>FILE</p>') => steps([['My Information', who], ['Application Questions', ask], ['Review', review]].map(([name, html], i) =>
  `<div data-automation-id="applyFlowPage"><ol><li data-automation-id="progressBarActiveStep"><label>current step ${i + 1} of 3</label><label>${name}</label></li></ol>${html}
  <button type="button" data-automation-id="pageFooterNextButton" onclick="${name === 'Review' ? 'pressedSubmit()' : 'next()'}">${name === 'Review' ? 'Submit' : 'Save and Continue'}</button></div>`), on);
fills('Workday: an answer refused after Save and Continue is put back, and it stops at Review', {
  [WD]: wd("if (n === 1 && tries < 3) { phone.value = ''; err.innerHTML = '<p data-automation-id=errorMessage>Phone is required</p>'; return true; }"),
}, async (w, _page, msg) => { assert.equal(nexts(w), '1,2,2'); assert.match(msg, /at Review: check it and press Submit\.$/); }, WD);
fills('Workday: the same refusal twice stops with its words; a Review without the resume says so', {
  [WD]: wd("if (n === 1) { err.innerHTML = '<p data-automation-id=errorMessage>Phone is not accepted</p>'; return true; }"),
}, async (w, _page, msg) => { assert.equal(nexts(w), '1,2,2'); assert.match(msg, /the page says Phone is not accepted/); }, WD);
fills("Workday: Review that doesn't show the resume says so", {[WD]: wd('', '<p>Nothing attached</p>')},
  async (_w, _page, msg) => { assert.match(msg, /at Review.*doesn't show .*_Resume\.pdf/); }, WD);

test('Entries already on Workday: the same title elsewhere is another job; the same employer under another title is yours to check', async () => {
  const wd: Recipe = JSON.parse(readFileSync('extension/recipes/workday-my-experience.json', 'utf8'));
  const job = (title: string, company: string) => ({title, company, location: 'Boston, MA', start: '2024-01', end: '2024-06', current: false, summary: '• A'});
  const at = 'https://wgu.wd5.myworkdayjobs.com/en-US/External/job/X/Y_1/apply/applyManually', browser = await chromium.launch();
  const run = async (there: [string, string][], work: any[]) => {
    const p = await browser.newPage(); await p.route(at, r => r.fulfill({contentType: 'text/html', body: readFileSync('tests/fixtures/workday-experience-stand-in.html', 'utf8')})); await p.goto(at);
    for (const f of ['extension/filler.js', 'extension/recipes.js']) await p.addScriptTag({content: readFileSync(f, 'utf8')});
    for (const [i, [title, company]] of there.entries()) { await p.click('[aria-label="Add Work Experience"]');
      await p.locator('[id$="--jobTitle"]').nth(i).fill(title); await p.locator('[id$="--companyName"]').nth(i).fill(company); }
    const r = await p.evaluate(s => (window as any).studioRecipe.run(s, {}), expandRecipe(wd, {work, education: []}).steps);
    const read = (k: string) => p.locator(`[id$="--${k}"]`).evaluateAll(els => els.map((e: any) => e.value)), t = await read('jobTitle'), c = await read('companyName');
    await p.close(); return {r, entries: t.map((x, i) => `${x} @ ${c[i]}`)};
  };
  try {
    let {r, entries} = await run([['Software Engineer', 'Globex']], [job('Software Engineer', 'Acme')]);
    assert.deepEqual(entries, ['Software Engineer @ Globex', 'Software Engineer @ Acme'], 'your own entry stays as it is; this job gets its own');
    ({r, entries} = await run([['Software Engineer II', 'Acme']], [job('Software Engineer', 'Acme'), job('Data Engineer', 'Initech')]));
    assert.deepEqual(entries, ['Software Engineer II @ Acme', 'Data Engineer @ Initech'], 'not added twice, and the next job still goes in');
    assert.equal(r.results.filter((x: any) => x.status === 'needs_you' && /already here with another title/.test(x.note)).length, 1);
    ({entries} = await run([['Data Engineer', 'Acme']], [job('Software Engineer', 'Acme'), job('Data Engineer', 'Acme')]));
    assert.deepEqual(entries.sort(), ['Data Engineer @ Acme', 'Software Engineer @ Acme'], 'two roles at one employer: each its own');
  } finally { await browser.close(); }
});
});

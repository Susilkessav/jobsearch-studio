// Fill, read back and repair (docs/UNIVERSAL-APPLYING.md phase 3). Each page here does what a real one did: reads the
// resume over the answers, drops a choice once, or shows another box's choice as an option. Playwright's typing and
// clicks are trusted events, as yours are.
import test, {after, before} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {chromium, type Browser, type Page} from 'playwright';
import {FIELDS_MAX, OPTIONS_MAX} from '../../packages/contracts/src/run-codes.ts';

const js = readFileSync('extension/filler.js', 'utf8'), pdf = Buffer.from('%PDF-1.4 test').toString('base64');
let browser: Browser; before(async () => { browser = await chromium.launch(); }); after(() => browser.close());
const BASE = '<label for="fn">First name</label><input id="fn"><label for="ln">Last name</label><input id="ln"><label for="em">Email</label><input id="em">';
async function open(body: string, script = '', url = 'https://jobs.example.com/apply') {
  const c = await browser.newContext(), p = await c.newPage();
  await c.route('**/*', r => r.request().url() === url ? r.fulfill({contentType: 'text/html; charset=utf-8', body: `<!doctype html><form>${BASE}${body}</form><script>${script}</script>`}) : r.abort());
  await p.goto(url); await p.addScriptTag({content: js}); return p;
}
const fill = async (p: Page, a: any) => { const r: any = await p.evaluate(a => (window as any).studioFill(a), {settleMs: 100, ...a}); assert.ok(r.ok, r.error); return Object.assign(r, {by: Object.fromEntries(r.fields.map((f: any) => [f.id, f]))}); };
const val = (p: Page, id: string) => p.evaluate(id => (document.getElementById(id) as HTMLInputElement).value, id);
const RESUME = '<div class="file-upload"><label for="resume">Resume</label><input type="file" id="resume"><span id="name"></span></div>';

test('one comparison: the same answer in another form, and never a different answer', async () => {
  const p = await open(''), same = (list: [string, string, any?][]) => p.evaluate(list => list.map(([a, b, o]: any) => (window as any).studioSame(a, b, o)), list as any);
  const phone = {label: 'Phone'}, link = {label: 'Website'}, pick = {type: 'select'};
  const yes: [string, string, any?][] = [['Ana  Lee', 'Ana\u00a0Lee'], ['617-555-0100', '(617) 555-0100', phone], ['6175550100', '+16175550100', phone], ['https://www.linkedin.com/in/x/', 'linkedin.com/in/x', link],
    ['https://GitHub.com/x', 'http://github.com/x', link], ['120000', '$120,000'], ['3.80', '3.8'], ['09/2025', '2025-09-01'], ['May 1, 2026', '2026-05-01'], ['United States +1', 'United States', pick], ['Yes', 'YES', pick], ['A; B', 'B; A', {type: 'multiselect'}], ['A@b.co', 'a@b.co']];
  const no: [string, string, any?][] = [['3.8', '38'], ['github.com/x', 'github.io/x', link], ['https://www.example.com', 'https://example.com', link], ['Male', 'Female', pick], ['Boston, MA', 'Boston, Lincolnshire, UK', pick], ['05/06/2025', '2025-05-06'],
    ['09/2025', '2025-01-01'], ['$100', '€100'], ['Yes', '', pick], ['6175550100', '6175550101', phone], ['12', '1-2'], ['C', 'C++', pick], ['US Citizen', 'us citizen']];
  assert.deepEqual(await same(yes), yes.map(() => true), JSON.stringify(yes)); assert.deepEqual(await same(no), no.map(() => false), JSON.stringify(no));
});

test('the resume is read first: its wrong values give way to your answers, but never what you typed', async () => {
  const p = await open(`${RESUME}<label for="web">Website</label><input id="web"><label for="co">Current company</label><input id="co"><label for="nick">Preferred name</label><input id="nick"><label for="zip">Zip code</label><input id="zip">`, `
    document.getElementById('resume').addEventListener('change', e => { document.getElementById('name').textContent = 'reading';
      setTimeout(() => { for (const [k, v] of Object.entries({web: 'https://wrong.example', co: 'Wrong Co', nick: 'Zed', zip: '99999'})) document.getElementById(k).value = v; document.getElementById('name').textContent = e.target.files[0].name.toUpperCase(); }, 250); });`);
  await p.locator('#co').fill('My own words'); await p.locator('#zip').pressSequentially('43004');
  const values = {fn: 'Ana', web: 'https://ana.example', co: 'Studio Co', zip: '02110'};
  const r = await fill(p, {settleMs: 400, resume: {name: 'Ana_Resume.pdf', base64: pdf}, values});
  assert.equal(r.by.resume.read, 'held', 'shown in capitals, and waited for');
  assert.deepEqual([await val(p, 'web'), r.by.web.status], ['https://ana.example', 'filled']); assert.match(r.by.web.note, /your answer replaced it/);
  assert.deepEqual([r.by.nick.status, await val(p, 'nick')], ['kept', 'Zed']); assert.match(r.by.nick.note, /from your resume: check it/);
  assert.equal(r.by.co.status, 'kept'); assert.notEqual(await val(p, 'co'), 'Studio Co', 'a field you had filled is never replaced');
  const again = await fill(p, {resume: {name: 'Ana_Resume.pdf', base64: pdf}, values});
  assert.equal(await val(p, 'web'), 'https://ana.example', 'the site read it again over the right answer: put back'); assert.equal(again.by.fn.status, 'kept');
});

test('a failed upload is said as one, and is never counted as attached', async () => {
  const p = await open(RESUME, `document.getElementById('resume').addEventListener('change', e => { document.getElementById('name').textContent = e.target.files[0].name.slice(0, 3) + '… Upload failed'; });`);
  const r = await fill(p, {resume: {name: 'Ana_Resume.pdf', base64: pdf}, values: {fn: 'Ana'}});
  assert.deepEqual([r.by.resume.read, r.by.resume.status], ['failed', 'needs_you']); assert.match(r.by.resume.note, /upload failed/);
});

test('an answer the page drops is put back with its own control, twice at most; yours is left alone', async () => {
  const p = await open(`<label for="lvl">Level</label><select id="lvl"><option value="">Select</option><option value="1">Junior</option><option value="2">Senior</option></select>
    <fieldset id="yrs"><legend>Years of experience</legend><label><input type="radio" name="y" value="a">1 to 2</label><label><input type="radio" name="y" value="b">3 to 5</label></fieldset>
    <label for="bad">City</label><input id="bad"><label for="mine">Zip code</label><input id="mine">`, `
    let n = 0, m = 0; window.tries = 0;
    lvl.addEventListener('change', () => { if (!n++) setTimeout(() => lvl.value = '', 10); });
    document.querySelectorAll('[name=y]').forEach(x => x.addEventListener('change', () => { if (!m++) setTimeout(() => x.checked = false, 10); }));
    bad.addEventListener('input', () => { window.tries++; setTimeout(() => bad.value = '', 5); });`);
  await p.locator('#mine').fill('1'); await p.locator('#mine').fill('');
  const r = await fill(p, {values: {lvl: 'Junior', yrs: '1 to 2', bad: 'Boston', mine: '43004'}});
  assert.deepEqual([await val(p, 'lvl'), r.by.lvl.status, r.by.lvl.attempts], ['1', 'filled', 2]); assert.deepEqual([r.by.yrs.status, r.by.yrs.read], ['filled', 'held']);
  assert.deepEqual([r.by.bad.status, await p.evaluate(() => (window as any).tries)], ['changed', 2], 'no better the second time: named, not tried on');
  assert.equal(await val(p, 'mine'), '43004', 'empty since before any Fill: still filled');
  await p.locator('#mine').fill(''); const again = await fill(p, {values: {lvl: 'Senior', mine: '43004'}});
  assert.equal(await val(p, 'mine'), '', 'a field you emptied after Fill stays empty'); assert.match(again.by.mine.note, /You cleared this/);
  assert.equal(await val(p, 'lvl'), '1', 'kept, not changed to another answer');
});

test('what you type while Fill works stays', async () => {
  const p = await open('<label for="t">Pronunciation</label><input id="t">');
  const going = fill(p, {settleMs: 1200, values: {fn: 'Ana', t: 'AH-nah'}}); await p.waitForFunction(() => (document.getElementById('t') as HTMLInputElement).value === 'AH-nah');
  await p.locator('#t').fill('mine'); const r = await going;
  assert.equal(await val(p, 't'), 'mine'); assert.match(r.by.t.note, /You changed this while Fill was working/);
});

test('a phone the page refuses in one form is offered in another, the same number', async () => {
  const p = await open('<label for="ph">Phone</label><input id="ph" type="tel" pattern="[0-9]{10}">');
  const r = await fill(p, {values: {ph: '+1 617-555-0100'}}); assert.equal(await val(p, 'ph'), '6175550100'); assert.equal(r.by.ph.state, 'ok');
  const q = await open('<label for="ph">Phone</label><input id="ph" type="tel" pattern="X">'), s = await fill(q, {values: {ph: '617-555-0100'}});
  assert.equal(await val(q, 'ph'), '617-555-0100', 'nothing fits: as it was'); assert.equal(s.by.ph.state, 'invalid');
});

test('dates, sliders, formatted text and drawn choices each have their own way in', async () => {
  const p = await open(`<label for="d">Start date</label><input id="d" type="date"><label for="d2">Other date</label><input id="d2" type="date"><label for="m">Graduated</label><input id="m" type="month">
    <label for="s">Confidence</label><input id="s" type="range" min="1" max="10"><label for="s2">Another scale</label><input id="s2" type="range">
    <span id="rl">About you</span><div id="rich" contenteditable="true" role="textbox" aria-labelledby="rl" style="min-height:20px"></div>
    <span id="ql">Do you own a car?</span><div id="q" role="radiogroup" aria-labelledby="ql"><button type="button" role="radio" aria-checked="false">Yes</button><button type="button" role="radio" aria-checked="false">No</button></div>`,
    `q.addEventListener('click', e => { if (e.target.matches('[role=radio]')) for (const b of q.children) b.setAttribute('aria-checked', String(b === e.target)); });`);
  const r = await fill(p, {values: {d: 'May 1, 2026', d2: '05/06/2026', m: '05/2026', s: '7', rich: 'I build things.', q: 'No'}});
  assert.deepEqual([await val(p, 'd'), await val(p, 'd2'), await val(p, 'm'), await val(p, 's')], ['2026-05-01', '', '2026-05', '7']); assert.match(r.by.d2.note, /reads only one way/);
  assert.equal(r.by.s2.status, 'needs_you', "a slider's default is not an answer");
  assert.equal(await p.locator('#rich').innerText(), 'I build things.'); assert.equal(await p.locator('#q [aria-checked=true]').innerText(), 'No');
  assert.deepEqual(r.fields.filter((f: any) => f.status === 'filled' && f.read !== 'held'), []);
});

test("Workday's search box takes its own result, never another box's choice", async () => {
  const box = (id: string, label: string, pill = '') => `<div><label for="${id}">${label}</label><div data-automation-id="multiSelectContainer"><div data-automation-id="multiselectInputContainer"><input id="${id}" data-uxi-widget-type="selectinput" autocomplete="off">
    <ul role="listbox" data-automation-id="selectedItemList">${pill && `<li><div role="option" data-automation-id="selectedItem">${pill}</div></li>`}</ul></div></div></div>`;
  const p = await open(`<div data-automation-id="applyFlowPage">${box('src', 'How Did You Hear About Us?')}${box('code', 'Country Phone Code', 'United States of America (+1)')}</div>`, `
    src.addEventListener('keydown', e => { if (e.key !== 'Enter' || !src.value) return; const l = document.createElement('div'); l.innerHTML = '<div role="option" data-automation-id="promptOption">LinkedIn</div>'; document.body.append(l);
      l.onclick = () => { src.value = ''; src.closest('[data-automation-id=multiSelectContainer]').querySelector('ul').innerHTML = '<li><div role="option" data-automation-id="selectedItem">LinkedIn</div></li>'; l.remove(); }; });`,
    'https://acme.wd1.myworkdayjobs.com/apply');
  const r = await fill(p, {values: {src: 'linkedin', code: 'Canada (+1)'}});
  assert.deepEqual([r.by.src.status, r.by.src.value, r.by.src.read], ['filled', 'LinkedIn', 'held']); assert.deepEqual([r.by.code.status, r.by.code.value], ['kept', 'United States of America (+1)']);
});

test('your own city, not another of the same name; and one set of limits everywhere', async () => {
  const list = `ct.addEventListener('input', () => { l.innerHTML = ''; setTimeout(() => { l.innerHTML = ['Boston, Lincolnshire, UK', 'Boston, MA, US'].map(x => '<li role="option">' + x + '</li>').join(''); }, 50); }); l.addEventListener('click', e => { const t = e.target.textContent; l.innerHTML = ''; setTimeout(() => ct.value = t, 300); });`;
  const p = await open('<label for="ct">City</label><input id="ct" role="combobox" aria-controls="l"><ul id="l" role="listbox"></ul>', list);
  const r = await fill(p, {settleMs: 600, values: {ct: 'Boston'}, place: 'Boston, MA'});
  assert.equal(await val(p, 'ct'), 'Boston, MA, US'); assert.deepEqual([r.by.ct.status, r.by.ct.value, r.by.ct.samePlace], ['filled', 'Boston, MA, US', true]);
  assert.match(readFileSync('extension/sidepanel.js', 'utf8'), new RegExp(`OPTIONS_MAX = ${OPTIONS_MAX};`)); assert.ok(FIELDS_MAX > 120);
});

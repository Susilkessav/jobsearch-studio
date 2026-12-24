// Workday's search boxes as its saved pages draw them (Entrust, Rocket;): a result is an outer row whose inside
// takes the click, one lone result is chosen by the site itself, and a pick shows as a pill. "Filled" is what the box
// holds afterwards; a major the list lacks is offered near choices, never picked, and doesn't stop the application.
import test, {describe} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {chromium, type Page} from 'playwright';
import {world} from './panel-fixture.ts';
import {expandRecipe, type Recipe} from '../../apps/server/src/recipes.ts';

const WD = 'https://acme.wd1.myworkdayjobs.com/en-US/Ext/job/Boston/Data-Engineer_R1/apply/applyManually';
const LISTS = {school: ['Neusoft Institute of Information, Example State University (东北大学东软信息学院)', 'Example State University (东北大学)', 'Example State Illinois University', 'Example State University', 'Example Institute of Technology'],
  fieldOfStudy: ['Accounting', 'Actuarial Science', 'Data Analytics', 'Data Science', 'Computer Engineering', 'Electrical Engineering'], source: ['LinkedIn', 'LinkedIn Ad']};
// `dead`: presses on a result do nothing at all. One education entry, or What My Information asks.
const lists = (dead = false, all: object = LISTS) => `<script>
const LISTS = ${JSON.stringify(all)}, box = (id, label, req) => '<div data-automation-id="formField-' + id.split('--')[1] + '"><label for="' + id + '">' + label + '</label><div data-automation-id="multiSelectContainer"><div data-automation-id="multiselectInputContainer"><input id="' + id + '" data-automation-id="searchBox" data-uxi-widget-type="selectinput" aria-required="' + !!req + '" placeholder="Search"></div><ul role="listbox" data-automation-id="selectedItemList"></ul></div></div>';
let n = 170; const addEdu = () => { n += 9; const p = 'education-' + n; edu.insertAdjacentHTML('beforeend', '<div><h5>Education</h5>' + box(p + '--school', 'School or University*', true) + '<div><label for="' + p + '--degree">Degree*</label><button type="button" aria-haspopup="listbox" id="' + p + '--degree">Select One</button><ul role="listbox" hidden><li role="option">Masters</li><li role="option">Bachelors</li></ul></div>' + box(p + '--fieldOfStudy', 'Field of Study') + '</div>'); };
const choose = (input, v) => { document.querySelector('[data-automation-id=activeListContainer]')?.remove(); input.value = ''; const c = input.closest('[data-automation-id=multiSelectContainer]');
  c.querySelector('ul').innerHTML = '<li data-automation-id="menuItem"><div role="option" data-automation-id="selectedItem" aria-label="' + v + ', press delete to clear value."><div data-automation-id="DELETE_charm" style="width:9px;height:9px"></div><p data-automation-id="promptOption">' + v + '</p></div></li>'; };
document.addEventListener('keydown', e => { const i = e.target; if (e.key !== 'Enter' || i.dataset.automationId !== 'searchBox' || !i.value) return; const q = i.value.toLowerCase().split(' '); setTimeout(() => {
  document.querySelector('[data-automation-id=activeListContainer]')?.remove(); const hits = LISTS[i.id.split('--')[1]].filter(o => q.every(w => o.toLowerCase().includes(w)));
  if (hits.length === 1) return choose(i, hits[0]);
  const l = document.createElement('div'); l.setAttribute('role', 'listbox'); l.dataset.automationId = 'activeListContainer';
  l.innerHTML = hits.map(o => '<div role="option" data-automation-id="menuItem" aria-label="' + o + ' not checked"><div data-automation-id="promptLeafNode"><input type="radio" data-automation-id="radioBtn"><div data-automation-id="promptOption">' + o + '</div></div></div>').join('') || 'No Items.';
  l.onclick = ev => { const leaf = ev.target.closest('[data-automation-id=promptLeafNode]'); if (leaf && !${dead}) choose(i, leaf.innerText.trim()); }; document.body.append(l); }, 150); });
document.addEventListener('click', e => { const d = e.target.closest('[data-automation-id=DELETE_charm]'); if (d) d.closest('ul').innerHTML = '';
  const b = e.target.closest('[id$="--degree"]'); if (b) b.nextElementSibling.hidden = false; const o = e.target.closest('li[role=option]'); if (o) { o.parentElement.previousElementSibling.textContent = o.textContent; o.parentElement.hidden = true; } });
</script>`;
const step = (name: string, i: number, html: string, press: string) => `<div data-automation-id="applyFlowPage"><ol><li data-automation-id="progressBarActiveStep"><label>current step ${i} of 3</label><label>${name}</label></li></ol>${html}
  <button type="button" data-automation-id="pageFooterNextButton" onclick="${press}">${name === 'Review' ? 'Submit' : 'Save and Continue'}</button></div>`;
const EDU = '<div role="group" aria-labelledby="eh"><h4 id="eh">Education</h4><div id="edu"></div><button type="button" aria-label="Add Education" onclick="addEdu()">Add</button></div>';
const pills = (p: Page) => p.evaluate(() => Object.fromEntries([...document.querySelectorAll<HTMLElement>('[data-automation-id="searchBox"]')].map((e, i) => [`${e.id.split('--')[1]}${i > 1 ? 2 : ''}`, (e.closest('[data-automation-id=multiSelectContainer]')!.querySelector('p') as HTMLElement)?.innerText || ''])));
const wd: Recipe = JSON.parse(readFileSync('extension/recipes/workday-my-experience.json', 'utf8'));
const ms = {institution: 'Example State University', degree: 'Master of Science', degreeLevel: "Master's", degreeNames: ['Master of Science', 'Masters'], area: 'Data Analytics and Policy'} as any;
const bt = {institution: 'Example Institute of Technology', degree: 'Bachelor of Applied Science', degreeLevel: "Bachelor's", degreeNames: ['Bachelors'], area: 'Electrical and Systems Engineering'} as any;

describe('lists', {concurrency: 3}, () => {
const on = (name: string, dead: boolean, check: (p: Page, run: (edu: any[]) => Promise<any[]>) => Promise<void>) => test(name, async () => {
  const b = await chromium.launch(), p = await b.newPage();
  try {
    await p.route(WD, r => r.fulfill({contentType: 'text/html', body: `<!doctype html><meta charset="utf-8"><body>${step('My Experience', 1, EDU, '')}${lists(dead)}</body>`})); await p.goto(WD);
    for (const f of ['extension/filler.js', 'extension/recipes.js']) await p.addScriptTag({content: readFileSync(f, 'utf8')});
    await check(p, async education => (await p.evaluate(s => (window as any).studioRecipe.run(s, {}), expandRecipe(wd, {work: [], education}).steps)).results);
  } finally { await b.close(); }
});
const of = (r: any[], what: string) => r.filter(x => x.say.includes(`· ${what}`));

on('your own school is chosen, not its namesake; a major the list lacks is offered near ones and never chosen', false, async (p, run) => {
  const r = await run([ms, bt]);
  assert.deepEqual(await pills(p), {school: 'Example State University', fieldOfStudy: '', school2: 'Example Institute of Technology', fieldOfStudy2: ''});
  assert.deepEqual(of(r, 'School').map(x => x.status), ['filled', 'filled']);
  const [a, b] = of(r, 'Field of Study');
  assert.deepEqual([a.status, a.may, [...a.options].sort()], ['needs_you', true, ['Data Analytics', 'Data Science']], 'the lone "Data Analytics" result was taken out again');
  assert.deepEqual([b.status, b.options], ['needs_you', ['Electrical Engineering']]);
  await run([ms, bt]); assert.equal(await p.locator('[id$="--school"]').count(), 2, 'a second Fill knows both entries');
});
on('a pick you made once is used on the next form', false, async (p, run) => {
  const r = await run([{...ms, areaChoices: ['Data Science']}]);
  assert.equal((await pills(p)).fieldOfStudy, 'Data Science'); assert.equal(of(r, 'Field of Study')[0].status, 'filled');
});
on("a press the page doesn't take is yours, never reported as filled", true, async (p, run) => {
  const [school] = of(await run([ms]), 'School');
  assert.deepEqual([school.status, !!school.may], ['needs_you', false]); assert.match(school.note, /didn't take the press/); assert.equal((await pills(p)).school, '');
});

test('Workday from My Information to Review: "How Did You Hear" holds, a missing major is said at Review, Submit stays yours', async () => {
  const b = await chromium.launch();
  const who = '<label for="first_name">First Name</label><input id="first_name"><label for="last_name">Last Name</label><input id="last_name"><label for="email">Email</label><input id="email">';
  const pages = [['My Information', `${who}<div id="src"></div>`], ['My Experience', EDU + '<fieldset><label for="resume">Resume</label><input id="resume" type="file" onchange="file = this.files[0].name; up.textContent = file"><span id="up"></span></fieldset>'], ['Review', '<p>FILE</p>']]
    .map(([name, html], i) => step(name, i + 1, html, name === 'Review' ? 'pressedSubmit()' : 'go()'));
  const w = await world(b, {recipes: true, pages: {[WD]: `<div id="f"></div>${lists(false, {...LISTS, school: ['Example State University', 'Sample College', 'Other'], fieldOfStudy: ['Accounting', 'Applied Mathematics', 'Applied Physics']})}<script>var file = '', at = 0, held = ''; const pages = ${JSON.stringify(pages)};
    const show = i => { at = i; f.innerHTML = pages[i].replace('FILE', file); if (!i) src.innerHTML = box('source--source', 'How Did You Hear About Us?*', true); };
    const go = () => { if (!at) did('SOURCE ' + (document.querySelector('[data-automation-id=selectedItem] p')?.innerText || 'none')); show(at + 1); }; show(0);</script>`}});
  w.hooks['my-experience/plan$'] = async ({reply}) => { const r = await reply(); r.body.steps = r.body.steps.filter((s: any) => /^education/.test(s.group)); return r; }; // only Education is on this page
  try {
    await w.add('Acme', WD); await w.tab(WD); const panel = await w.panel();
    await panel.waitForFunction(() => /Acme/.test(document.getElementById('job')!.textContent!)); await panel.click('#fill');
    await panel.waitForFunction(() => !(document.getElementById('fill') as HTMLButtonElement).disabled, null, {timeout: 90000});
    const msg = await panel.locator('#msg').innerText();
    assert.ok(w.log.includes('SOURCE LinkedIn'), w.log.filter(x => /SOURCE/.test(x)).join() || msg);
    assert.match(msg, /at Review/); assert.match(msg, /Left empty.*Field of Study/); assert.ok(await panel.locator('[data-recipe-remember]').count(), 'the choice is still offered at Review');
    assert.equal(w.submits, 0);
  } finally { await w.close(); await b.close(); }
});
});

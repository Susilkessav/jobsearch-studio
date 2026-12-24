// SmartRecruiters' form as its saved pages draw it: every button is a web component whose word sits outside
// the real <button>, Easy Apply leaves an entry open with its Title missing, and the questions come on a second page
// (…/screening). Next was never found, that page "had no form", and the entry got the latest job's title whatever its company.
import './../fixtures/answers/use-profile.ts';
import test, {describe} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {chromium, type Page} from 'playwright';
import {world} from './panel-fixture.ts';
import {resolve} from '../../apps/server/src/answers.ts';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';

const SR = 'https://jobs.smartrecruiters.com/oneclick-ui/company/Acme/publication/4ed905c2-8609-42f6-a38d-85693e13a0f1';
// <spl-button><template shadow><button><slot></button></template><span>Next</span></spl-button>
const button = (word: string, press: string, test_ = '') => `<oc-button data-test="${test_}" onclick="${press}"><spl-button><template shadowrootmode="open"><button type="button"><slot></slot></button></template><span>${word}</span></spl-button></oc-button>`;
const box = (id: string, label: string, v = '', more = '') => `<div><label for="${id}">${label}</label><input id="${id}" value="${v}" ${more}></div>`;
const entry = (company: string, start: string) => `<section data-test="experience"><h3>Experience</h3><div data-test="experience-entry"><div data-test="experience-edit-form">
  <div data-test="job-title-autocomplete">${box('t1', 'Title*', '', 'required')}</div><div data-test="company-autocomplete">${box('c1', 'Company', company)}</div>
  <div data-test="experience-date-from"><label for="f1">From*</label><input id="f1" value="${start}" required></div>
  ${button('Cancel', 'did(\'CANCEL\')', 'experience-cancel')}${button('Save', "if (t1.value) { did('SAVED ' + t1.value + ' at ' + c1.value); document.querySelector('[data-test=experience-edit-form]').remove() }", 'experience-save')}</div></div></section>`;
const one = (company: string, start: string) => `<div id="app"><form onsubmit="return false">${box('first-name-input', 'First name*', '', 'required')}${box('last-name-input', 'Last name*', '', 'required')}${box('email-input', 'Email*', '', 'required')}
  ${entry(company, start)}<label for="resume">Resume*</label><input id="resume" type="file" required onchange="up.textContent = this.files[0].name"><span id="up"></span></form>${button('Next', 'go()', 'footer-next')}</div>`;
const two = (question: string) => `<form onsubmit="return false">${box('q1', question + '*', '', 'required')}</form>${button('Submit', 'pressedSubmit()', 'footer-submit')}`;
const script = (question: string) => `<script>const go = () => { if (document.querySelector('[data-test=experience-edit-form]')) return did('NEXT WITH AN OPEN ENTRY'); did('NEXT'); history.pushState({}, '', location.pathname + '/screening');
  app.setHTMLUnsafe(${JSON.stringify(two(question)).replace(/<\//g, '<\\/')}); };</script>`;

describe('SmartRecruiters', {concurrency: 3}, () => {
test('an entry is answered from the one job of yours that fits it, else it is yours', () => {
  const db = database(':memory:'), store = new Store(db), roles = Object.values(JSON.parse(readFileSync('tests/fixtures/kb/facts.json', 'utf8')).roles) as any[];
  const ask = (label: string) => resolve(store, [{id: 'x', label, type: 'text', required: true}] as any, {company: 'Acme', title: 'Engineer'} as any)[0];
  const month = (s: string) => `${String('JanFebMarAprMayJunJulAugSepOctNovDec'.indexOf(s.slice(0, 3)) / 3 + 1).padStart(2, '0')}/${s.slice(4, 8)}`;
  for (const r of roles) {
    const at = `Experience at ${r.employer} (${month(r.dates)})`;
    assert.equal(ask(`${at}: Title`).value, r.volunteer ? `${r.title} (Volunteer)` : r.title, at);
    assert.equal(ask(`${at}: From`).value, month(r.dates));
  }
  const twice = roles.find((r, i) => roles.findIndex(x => x.employer === r.employer) !== i);
  for (const label of [`Experience at ${twice.employer}: Title`, `Experience at ${twice.employer} (start not read): Title`, 'Experience at Someone Else (01/2020): Title', `Experience at ${twice.employer} (01/1999): Title`])
    assert.deepEqual([ask(label).value, ask(label).status], [null, 'ask'], label);
  assert.equal(ask('Experience: Title').value, roles.find(r => !r.volunteer).title, 'a blank entry is still your latest job');
  db.prepare("INSERT INTO profile_answers VALUES ('1','experience title','Experience: Title','Chief of Another Job','user',1,1)").run();
  assert.notEqual(ask(`Experience at ${roles.at(-1).employer} (${month(roles.at(-1).dates)}): Title`).value, 'Chief of Another Job', "one entry's saved title never answers another");
  db.close();
});

test('the guard reads the word a web component shows: Submit is never pressed as something else, nor Next beside it', async () => {
  const b = await chromium.launch(), p = await b.newPage();
  try {
    await p.route(SR, r => r.fulfill({contentType: 'text/html', body: `<!doctype html><body>${one('Acme', '')}<div id="s">${button('Submit', "window.sent = 1")}</div>`})); await p.goto(SR);
    await p.addScriptTag({content: readFileSync('extension/filler.js', 'utf8')});
    const said = await p.evaluate(() => ['option', 'add', 'entry', 'open'].map(why => { try { (window as any).studioKit.press(document.querySelector('#s spl-button')!.shadowRoot!.querySelector('button'), why); return 'pressed'; } catch (e: any) { return String(e.message); } }));
    assert.ok(said.every(x => /^Refused to press "Submit"/.test(x)), said.join('\n'));
    await p.evaluate(() => document.querySelector('[data-test=experience-edit-form]')!.remove());
    assert.match((await p.evaluate(() => (window as any).studioNextStep())).note, /Submit-like button/);
    assert.equal(await p.evaluate(() => (window as any).sent), undefined);
  } finally { await b.close(); }
});

const run = async (company: string, start: string, question: string, check: (w: any, panel: Page, page: Page, msg: string) => Promise<void>) => {
  const b = await chromium.launch(), w = await world(b, {pages: {[SR]: one(company, start) + script(question)}});
  try {
    await w.add('Acme', SR); await w.tab(SR); const panel = await w.panel();
    await panel.waitForFunction(() => /Acme/.test(document.getElementById('job')!.textContent!)); await panel.click('#fill');
    await panel.waitForFunction(() => !(document.getElementById('fill') as HTMLButtonElement).disabled, null, {timeout: 60000});
    await check(w, panel, b.contexts()[0].pages().find(p => p.url().startsWith(SR))!, await panel.locator('#msg').innerText());
    assert.equal(w.submits, 0);
  } finally { await w.close(); await b.close(); }
};
test("your Fill saves the open entry, presses Next, fills the second page and leaves Submit to you", () => run('Copperfern', '07/2024', 'School', async (w, panel, page, msg) => {
  assert.deepEqual(w.log.filter((x: string) => /^(SAVED|NEXT|CANCEL)/.test(x)), ['SAVED Data Platform Intern at Copperfern', 'NEXT'], msg);
  assert.ok(await page.locator('#q1').inputValue(), msg);
  assert.match(msg, /Page 2 is filled/);
}));
test('a question still open on the last page is said, not "filled"', () => run('Copperfern', '07/2024', 'Which of our offices did you visit?', async (w, panel, page, msg) => {
  assert.ok(w.log.includes('NEXT'), msg); assert.doesNotMatch(msg, /is filled/); assert.match(msg, /Answer the questions/);
}));
test('an entry for a job your facts do not have stays yours, and Next is not pressed', () => run('Someone Else', '01/2020', 'LinkedIn', async (w, panel, page) => {
  assert.equal(await page.locator('#t1').inputValue(), ''); assert.ok(!w.log.some((x: string) => /^(SAVED|NEXT)/.test(x)), w.log.join());
}));
});

// Lever questions over 200 characters were read as their field's id ("cards c62ec44a … field1"): one employer's citizenship question
// and one of Kobie's. No rule could tell what they asked. Also wordings on real Lever forms your facts answer.
import {sample} from '../fixtures/answers/use-profile.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {chromium} from 'playwright';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {modelMay, resolve} from '../../apps/server/src/answers.ts';

const LONG = 'Export Control and Compliance: For the sole purpose of determining export licensing requirements, please list any countries of which you are a citizen or legal permanent resident, and when you obtained such status.';
const ID = 'cards[c62ec44a-0482-4f8f-9630-94a6aac1e3c3]';
const card = (n: number, text: string) => `<li class="application-question custom-question"><div><div class="application-label full-width textarea"><div class="text">${text}<span class="required">✱</span></div></div><div class="application-field"><textarea name="${ID}[field${n}]" required></textarea></div></div></li>`;
const db = database(':memory:'), store = new Store(db);
const ask = (label: string, options?: string[], type = options ? 'select' : 'text') => resolve(store, [{id: 'x', label, type, options, required: true}] as any, {company: 'Acme', location: 'Denver, CO'})[0];

test('a long question is read in full, and a citizenship one is yours', async () => {
  const b = await chromium.launch(), p = await b.newPage();
  try {
    await p.route('**/*', r => r.fulfill({contentType: 'text/html', body: `<!doctype html><meta charset="utf-8"><form id="application-form"><ul>
      <li class="application-question"><label><div class="application-label">Full name</div><input name="name"></label></li><li class="application-question"><label><div class="application-label">Email</div><input name="email"></label></li>
      ${card(0, 'Why this role?')}${card(1, LONG)}</ul><input type="file" name="resume"></form>`}));
    await p.goto('https://jobs.lever.co/acme/1/apply'); await p.addScriptTag({content: readFileSync('extension/filler.js', 'utf8')});
    const f = (await p.evaluate(() => (window as any).studioScan())).fields.filter((x: any) => /field\d/.test(x.id));
    assert.deepEqual(f.map((x: any) => x.label), ['Why this role?', LONG], 'the short one beside it keeps its own words');
    const r = ask(f[1].label, undefined, 'textarea');
    assert.deepEqual([r.value, r.sensitive, modelMay(r)], [null, true, false]);
  } finally { await b.close(); }
});
test('a question whose words could not be read is never drafted', () => {
  assert.equal(modelMay({label: 'cards c62ec44a 0482 4f8f 9630 94a6aac1e3c3 field1'}), false);
  assert.equal(modelMay({label: 'Why this role?'}), true);
});
test('where you heard, your state and your school, as real Lever forms ask them', () => {
  const {location, education} = sample();
  assert.equal(ask('Please tell us how you heard about this opportunity.', ['BuiltIn', 'LinkedIn', 'Other']).value, 'LinkedIn');
  assert.equal(ask('What is your current location (State)?', ['Alaska', location.state, 'Texas']).value, location.state);
  const which = 'Which university are you currently attending or did you last attend? Please select "Other (School Not Listed)" if your school is not listed.';
  assert.equal(ask(which, ['Aalto University', education.latest.school, 'Other - School Not Listed']).value, education.latest.school);
  assert.equal(ask(which, ['Aalto University', 'Other - School Not Listed']).value, null, 'not in the list: yours');
});

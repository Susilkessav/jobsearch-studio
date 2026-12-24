// Sensitive and EEO answers are chosen only as that exact option (docs/UNIVERSAL-APPLYING.md 0.2): "Male" never picks
// "Female", and "Yes" never picks "Yes, with sponsorship", in every kind of list the filler can choose from. The page
// isn't asked which fields are sensitive: the panel says so from the server's rows. Other fields match as before.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {chromium} from 'playwright';

const filler = readFileSync('extension/filler.js', 'utf8');
const ids = ['native', 'react', 'loaded', 'typed', 'listed', 'search', 'radio', 'boxes'];
const page = (options: string[]) => { const o = JSON.stringify(options), opts = options.map(x => `<option>${x}</option>`).join('');
  const choices = (type: string, name: string) => `<fieldset id="${name}"><legend>${name}</legend>${options.map((x, i) => `<input type="${type}" name="${name}" id="${name}${i}" value="${i}"><label for="${name}${i}">${x}</label>`).join('')}</fieldset>`;
  return `<!doctype html><style>input{width:120px;height:20px}</style><form id="application-form"><label for="first_name">First Name</label><input id="first_name"><label for="last_name">Last Name</label><input id="last_name">
  <label for="native">native</label><select id="native"><option value="">Select</option>${opts}</select>
  ${['react', 'loaded', 'typed'].map(x => `<div class="select__control"><label for="${x}">${x}</label><input class="select__input" id="${x}"></div>`).join('')}
  <span id="ll">listed</span><button type="button" id="listed" aria-haspopup="listbox" aria-labelledby="ll">Select…</button><ul id="drop" role="listbox" hidden>${options.map(x => `<li role="option">${x}</li>`).join('')}</ul>
  <label for="search">search</label><input id="search" role="combobox" aria-controls="found"><ul id="found" role="listbox"></ul>
  ${choices('radio', 'radio')}${choices('checkbox', 'boxes')}</form><script>
  const all = ${o}.map(label => ({label})), react = (id, props) => { const c = {props: {options: [], ...props}, selectOption(v) { c.props.value = v; }}; document.getElementById(id).__reactFiberX = {stateNode: c}; };
  react('react', {options: all}); react('loaded', {loadOptions: async () => ({options: all})}); react('typed', {});
  document.getElementById('typed').addEventListener('input', e => { document.getElementById('typed').__reactFiberX.stateNode.props.options = e.target.value ? all : []; });
  const btn = document.getElementById('listed'), drop = document.getElementById('drop'); btn.onclick = () => { drop.hidden = false; }; drop.onclick = e => { btn.textContent = e.target.textContent; drop.hidden = true; };
  const s = document.getElementById('search'), f = document.getElementById('found'); s.oninput = () => { f.innerHTML = s.value ? all.map(o => '<li role="option">' + o.label + '</li>').join('') : ''; };
  f.onclick = e => { s.value = e.target.textContent; f.innerHTML = ''; };</script>`; };

test('An exact answer picks only its own option, in every kind of list; other fields match as before', async () => {
  const browser = await chromium.launch();
  try {
    const fill = async (options: string[], answer: string, exact: boolean, byLabel = false, kinds = ids) => {
      const p = await browser.newPage(); await p.setContent(page(options)); await p.addScriptTag({content: filler});
      const given = Object.fromEntries(kinds.map(x => [x, answer]));
      const r = await p.evaluate(a => (window as any).studioFill(a), {[byLabel ? 'answers' : 'values']: given, settleMs: 0, skipFiles: true, ...(exact ? {exact: ids} : {})} as any);
      await p.close();
      const by = Object.fromEntries(r.fields.map((x: any) => [x.label, x]));
      return kinds.map(x => by[x].status === 'filled' ? by[x].value.replace(/\s+/g, ' ') : by[x].status);
    };
    const all = (v: string) => ids.map(() => v);
    // The search boxes wait 5 s for a match that never comes, so most cases use only the lists that don't.
    const quick = ['native', 'react', 'loaded', 'listed', 'radio', 'boxes'], few = async (options: string[], answer: string) => [...new Set(await fill(options, answer, true, false, quick))];
    assert.deepEqual(await fill(['Female', 'Male'], 'Male', true), all('Male'), 'exact, whichever comes first');
    assert.deepEqual(await fill(['Male', 'Female'], 'Male', true), all('Male'));
    assert.deepEqual(await fill(['Female', 'Other'], 'Male', true), all('needs_you'), '"male" is in "female"');
    assert.deepEqual([...new Set(await fill(['Female', 'Other'], 'Male', true, true, quick))], ['needs_you'], 'found by its label: the same');
    assert.deepEqual(await few(['Yes, with sponsorship', 'No'], 'Yes'), ['needs_you']);
    assert.deepEqual(await few(['Asian', 'Prefer not to say'], 'East Asian'), ['needs_you'], 'nor a wider one');
    assert.deepEqual(await few(['South Asian American', 'White'], 'South Asian'), ['needs_you'], 'nor a narrower one');
    assert.deepEqual(await few(['He/him', 'They/them'], 'He him'), ['needs_you'], 'only spaces and capitals may differ');
    assert.deepEqual(await few(['No', 'YES,  I do'], 'yes, I do'), ['YES, I do']);
    assert.deepEqual(await few(['Yes', 'yes', 'No'], 'Yes'), ['needs_you'], 'two such options: not a guess');
    assert.deepEqual((await fill(['Native American; Alaska Native', 'White'], 'Native American; Alaska Native', true, false, ['boxes']))[0], 'Native American; Alaska Native', 'one option with a ; in it');
    const long = `${'I agree to the long statement. '.repeat(12)}End`;
    assert.deepEqual((await fill([long, 'No'], `${long.slice(0, 299).trimEnd()}…`, true, false, ['native']))[0], long, 'an option cut to the length the server keeps');
    assert.deepEqual((await fill(['Boston, MA, USA', 'Other'], 'Boston, MA', false)), all('Boston, MA, USA'), 'not sensitive: as before');
  } finally { await browser.close(); }
});

test("Ashby's Yes/No buttons: an exact answer presses only its own", async () => {
  const browser = await chromium.launch();
  try {
    for (const [options, want] of [[['Yes, with sponsorship', 'No'], ''], [['Yes', 'No'], 'Yes']] as const) {
      const p = await browser.newPage();
      await p.route('**/*', r => r.fulfill({contentType: 'text/html', body: `<!doctype html><div class="ashby-application-form-container"><label for="n">Legal Full Name</label><input id="n">
        <div class="ashby-application-form-field-entry"><label class="ashby-application-form-question-title">Auth?</label><div class="ashby-application-form-input-yesno">
        ${options.map(o => `<button type="button" data-option="${o}" aria-pressed="false" onclick="this.ariaPressed='true'">${o}</button>`).join('')}<input type="checkbox" name="auth" style="display:none"></div></div></div>`}));
      await p.goto('https://jobs.ashbyhq.com/acme/1'); await p.addScriptTag({content: filler});
      await p.evaluate(() => (window as any).studioFill({values: {auth: 'Yes'}, exact: ['auth'], settleMs: 0, skipFiles: true}));
      assert.equal(await p.evaluate(() => document.querySelector('[aria-pressed="true"]')?.textContent || ''), want);
      await p.close();
    }
  } finally { await browser.close(); }
});

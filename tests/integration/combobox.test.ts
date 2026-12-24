// Universal filling step 2: dropdowns by kind, not by site. On a host Studio has never seen: a search-as-you-
// type box (ARIA combobox whose suggestions load after typing) gets the matching suggestion chosen, not just typed text;
// a button that opens a list (Radix / Headless UI style) is opened and the exact option clicked; an autocomplete box
// that never shows suggestions keeps what was typed; a list button that would submit the form is left alone.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {chromium} from 'playwright';

const PAGE = `<!doctype html><form>
<label for="fn">First name</label><input id="fn">
<label for="ln">Last name</label><input id="ln">
<label for="city">City</label><input id="city" role="combobox" aria-controls="city-list" aria-expanded="false" autocomplete="off">
<ul id="city-list" role="listbox"></ul>
<span id="deg-l">Highest degree</span><button type="button" id="deg" aria-haspopup="listbox" aria-labelledby="deg-l">Select…</button>
<ul id="deg-list" role="listbox" hidden><li role="option">High school</li><li role="option">Bachelor's</li><li role="option">Master's Degree</li></ul>
<label for="school">School</label><input id="school" aria-autocomplete="list">
<span id="sz-l">Shirt size</span><button id="sz" aria-haspopup="listbox" aria-labelledby="sz-l">Select</button>
</form>
<script>
  window.chosen = {};
  const city = document.getElementById('city'), list = document.getElementById('city-list');
  // Suggestions arrive a moment after typing, as from a places search; a click on one sets the box.
  city.addEventListener('input', () => setTimeout(() => {
    list.innerHTML = ['Boston, MA, USA', 'Boston, Lincolnshire, UK'].filter(c => c.toLowerCase().startsWith(city.value.toLowerCase().slice(0, 3)))
      .map(c => '<li role="option">' + c + '</li>').join('');
    city.setAttribute('aria-expanded', 'true');
  }, 300));
  list.addEventListener('click', e => { city.value = e.target.textContent; window.chosen.city = e.target.textContent; list.innerHTML = ''; });
  const deg = document.getElementById('deg'), dl = document.getElementById('deg-list');
  deg.addEventListener('click', () => { dl.hidden = false; deg.setAttribute('aria-expanded', 'true'); });
  dl.addEventListener('click', e => { deg.textContent = e.target.textContent; window.chosen.degree = e.target.textContent; dl.hidden = true; });
  document.querySelector('form').addEventListener('submit', e => { e.preventDefault(); window.submitted = true; });
</script>`;

test('search-as-you-type boxes and list buttons are filled by kind on any site', async () => {
  const browser = await chromium.launch();
  try {
    const p = await browser.newPage(); await p.setContent(PAGE); await p.addScriptTag({content: readFileSync('extension/filler.js', 'utf8')});
    const scan = await p.evaluate(() => (window as any).studioScan());
    const by = Object.fromEntries(scan.fields.map((f: any) => [f.id, f]));
    assert.equal(by.deg?.label, 'Highest degree'); assert.equal(by.deg.type, 'select');
    assert.equal(by.sz, undefined, 'a list button that would submit the form is not touched');

    const r = await p.evaluate(() => (window as any).studioFill({values: {fn: 'Test', city: 'Boston, MA', deg: "Master's Degree", school: 'Example State University'}, settleMs: 0, skipFiles: true}));
    const st = await p.evaluate(() => ({chosen: (window as any).chosen, city: (document.getElementById('city') as HTMLInputElement).value,
      school: (document.getElementById('school') as HTMLInputElement).value, submitted: !!(window as any).submitted}));
    assert.equal(st.chosen.city, 'Boston, MA, USA', 'the suggestion was chosen, not only typed');
    assert.equal(st.city, 'Boston, MA, USA');
    assert.equal(st.chosen.degree, "Master's Degree", JSON.stringify(r.fields.find((f: any) => /degree/i.test(f.label))));
    assert.equal(st.school, 'Example State University', 'no suggestions ever appeared: the typed answer stays');
    const school = r.fields.find((f: any) => f.id === 'school' || f.label === 'School');
    assert.match(school.note || '', /typed as written/);
    assert.equal(st.submitted, false);
  } finally { await browser.close(); }
});

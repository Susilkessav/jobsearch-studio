// Universal filling: fields inside web components. SmartRecruiters' Easy Apply has no <form>: each field is an
// spl-input whose <label for> and <input> sit in its shadow root, nested inside other components; careers-page.com puts
// its whole <form> in a shadow root. Built from both live pages' structure. The filler reads, labels and fills them,
// and its input event reaches a listener on the component outside the shadow root (the site's own code).
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {chromium} from 'playwright';

const field = (id: string, label: string, required = true, type = 'text') =>
  `<spl-input id="${id}"><template shadowrootmode="open"><spl-internal-form-field><label for="${id}">` +
  `<span>${label}${required ? '<span aria-hidden="true">*</span>' : ''}</span></label>` +
  `<div><input id="${id}" type="${type}"${required ? ' aria-required="true"' : ''}></div></spl-internal-form-field></template></spl-input>`;

const SMARTRECRUITERS = `<!doctype html><main><oc-oneclick-form><template shadowrootmode="open"><div>
${field('first-name-input', 'First name')}${field('last-name-input', 'Last name')}${field('email-input', 'Email', true, 'email')}
${field('linkedin-input', 'LinkedIn', false)}
<spl-dropdown-search><template shadowrootmode="open"><input aria-label="Search by country/region or code"></template></spl-dropdown-search>
<spl-dropzone><template shadowrootmode="open"><input type="file" id="resume"></template></spl-dropzone>
</div></template></oc-oneclick-form></main>
<script>
  // The site's own code listens on the component, outside its shadow root, as Angular does.
  window.heard = [];
  document.querySelector('oc-oneclick-form').shadowRoot.querySelectorAll('spl-input').forEach(h => h.addEventListener('input', () => window.heard.push(h.id)));
</script>`;

const CAREERS_PAGE = `<!doctype html><header><input type="checkbox" id="menu-toggle"><label for="menu-toggle" aria-label="Toggle menu"></label></header>
<div id="app"><template shadowrootmode="open"><form>
<label for="a">What is your full name?*</label><input id="a" required>
<label for="b">What is your email address?</label><input id="b" type="email">
<label for="c">What is your phone number?</label><input id="c">
<input type="file"><label for="d">Add cover letter</label><textarea id="d"></textarea></form></template></div>`;

test('fields inside shadow roots are read, labelled and filled', async () => {
  const browser = await chromium.launch(), filler = readFileSync('extension/filler.js', 'utf8');
  try {
    const sr = await browser.newPage(); await sr.setContent(SMARTRECRUITERS); await sr.addScriptTag({content: filler});
    const scan = await sr.evaluate(() => (window as any).studioScan());
    assert.equal(scan.ok, true, scan.error);
    const by = Object.fromEntries(scan.fields.map((f: any) => [f.id, f]));
    assert.deepEqual(Object.keys(by), ['first-name-input', 'last-name-input', 'email-input', 'linkedin-input'], 'the country search box is not a question');
    assert.equal(by['first-name-input'].label, 'First name');
    assert.equal(by['first-name-input'].required, true);
    assert.equal(by['linkedin-input'].required, false);

    await sr.evaluate(() => (window as any).studioFill({values: {'first-name-input': 'Test', 'email-input': 'test.person@example.com'}, settleMs: 0, skipFiles: true}));
    // A string, not a function: tsx would add a helper the page doesn't have to a function with a named inner arrow.
    const after = await sr.evaluate(`(() => {
      const root = document.querySelector('oc-oneclick-form').shadowRoot;
      const v = id => root.querySelector('spl-input#' + id).shadowRoot.querySelector('input').value;
      return {first: v('first-name-input'), email: v('email-input'), last: v('last-name-input'), heard: window.heard};
    })()`) as any;
    assert.equal(after.first, 'Test'); assert.equal(after.email, 'test.person@example.com'); assert.equal(after.last, '');
    assert.ok(after.heard.includes('first-name-input'), 'the input event crossed the shadow boundary to the site\'s listener');

    const cp = await browser.newPage(); await cp.setContent(CAREERS_PAGE); await cp.addScriptTag({content: filler});
    const labels = (await cp.evaluate(() => (window as any).studioScan())).fields.map((f: any) => f.label);
    assert.deepEqual(labels, ['What is your full name?', 'What is your email address?', 'What is your phone number?', 'Add cover letter']);
  } finally { await browser.close(); }
});

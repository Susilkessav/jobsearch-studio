// Owner: the form reader reads the whole page, not only the application form. A question placed beside the form
// is read; a newsletter form, a site search, the page's nav and a hidden trap field still are not.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {chromium} from 'playwright';

const PAGE = `<!doctype html>
<header><input id="q" aria-label="Search jobs"></header>
<nav><label for="navmail">Your email</label><input id="navmail"></nav>
<form id="news"><label for="nl">Newsletter email</label><input id="nl"><button>Subscribe</button></form>
<form id="apply">
<label for="fn">First name</label><input id="fn"><label for="ln">Last name</label><input id="ln">
<label for="em">Email</label><input id="em"><label for="cv">Resume</label><input id="cv" type="file">
<label for="trap">Leave blank</label><input id="trap" style="display:none">
</form>
<div class="extra"><label for="auto">Autofill from resume</label><input id="auto" type="file"><label for="why">Why do you want to work here?</label><textarea id="why"></textarea>
<label for="auth">Are you authorized to work in the US?</label><select id="auth"><option></option><option>Yes</option><option>No</option></select></div>
<footer><label for="fm">Footer email</label><input id="fm"></footer>`;

test('the reader takes questions beside the form, never newsletter, search, nav or hidden fields', async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.setContent(PAGE);
    await page.addScriptTag({content: readFileSync('extension/filler.js', 'utf8')});
    const r: any = await page.evaluate(() => (window as any).studioScan());
    assert.equal(r.ok, true);
    assert.deepEqual(r.fields.map((f: any) => f.id), ['fn', 'ln', 'em', 'why', 'auth']);
    // The resume goes in the form's own box, never a "autofill from resume" box beside it.
    const resume = {name: 'Test_Resume.pdf', base64: Buffer.from('%PDF-1.4\n% synthetic\n').toString('base64')};
    await page.evaluate(resume => (window as any).studioFill({resume, settleMs: 100}), resume);
    assert.deepEqual(await page.evaluate(() => ['cv', 'auto'].map(id => (document.getElementById(id) as HTMLInputElement).files!.length)), [1, 0]);
  } finally { await browser.close(); }
});

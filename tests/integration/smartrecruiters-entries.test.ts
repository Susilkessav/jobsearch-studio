// SmartRecruiters' Experience and Education (from the saved Optimizely page): lists of entries made with + Add,
// so Fill left them empty and said "nothing required open". Fill now gives the approved resume to the Easy Apply box,
// which makes the entries, and reports a required section still empty as open. Built from the saved page's markers
// (data-test="experience" / "-entry" / "-edit-form", "apply-with-resume-container"); its personal details stay out.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {chromium} from 'playwright';

const URL_ = 'https://jobs.smartrecruiters.com/oneclick-ui/company/Example/publication/1';
// As on the live page, the Easy Apply box is itself a web component with its file input in its own shadow root (
// a plain <div> here hid that Fill never found it on a real page).
const page = (parses: boolean, star = ' *') => `<!doctype html><html><body><form>
<spl-dropzone data-test="apply-with-resume-container"><template shadowrootmode="open"><input type="file" id="easy"></template></spl-dropzone>
<label for="first">First name*</label><input id="first" required><label for="last">Last name*</label><input id="last" required>
<label for="email">Email*</label><input id="email" required>
<section data-test="experience"><h3>Experience${star}</h3><p>${star && 'Please provide at least one work experience entry'}</p><div class="list"></div><button type="button" data-test="add-experience">Add</button></section>
<section data-test="education"><h3>Education${star}</h3><p>${star && 'Please provide at least one education entry'}</p><div class="list"></div><button type="button" data-test="add-education">Add</button></section>
<div><span>Resume *</span><input type="file" id="resume" aria-label="Resume"></div></form>
<script>${parses ? `document.querySelector('spl-dropzone').shadowRoot.getElementById('easy').addEventListener('change', () => setTimeout(() => {
  for (const k of ['experience', 'education']) { const s = document.querySelector('[data-test="' + k + '"]');
    s.querySelector('p').remove(); s.querySelector('.list').innerHTML = '<div data-test="' + k + '-entry">From your resume</div>'; } }, 300));` : ''}</script></body></html>`;

async function fill(parses: boolean, star?: string) {
  const b = await chromium.launch(), ctx = await b.newContext(), p = await ctx.newPage();
  try {
    await ctx.route('**/*', r => r.request().url() === URL_ ? r.fulfill({contentType: 'text/html', body: page(parses, star)}) : r.abort());
    await p.goto(URL_); await p.addScriptTag({content: readFileSync('extension/filler.js', 'utf8')});
    const pdf = Buffer.from('%PDF-1.4 test').toString('base64');
    const r: any = await p.evaluate(([pdf]) => (window as any).studioFill({settleMs: 50, resume: {name: 'Resume.pdf', base64: pdf},
      answers: {'first name': 'Jane', 'last name': 'B', email: 'a@b.co'}}), [pdf]);
    const files = await p.evaluate(() => ['easy', 'resume'].map(id => ((document.getElementById(id) || document.querySelector('spl-dropzone')!.shadowRoot!.getElementById(id)) as HTMLInputElement).files?.length || 0));
    return {r, files};
  } finally { await b.close(); }
}

test('SmartRecruiters: the Easy Apply box makes the entries; the Resume field gets the resume too', async () => {
  const {r, files} = await fill(true);
  assert.deepEqual(files, [1, 1], 'the resume went to Easy Apply and to the Resume field');
  assert.ok(!r.fields.some((f: any) => /^sr-/.test(f.id)), JSON.stringify(r.fields.filter((f: any) => /^sr-/.test(f.id))));
});

test('SmartRecruiters: a required section still empty is open, never "nothing required open"', async () => {
  const {r} = await fill(false);
  const open = r.fields.filter((f: any) => /^sr-/.test(f.id)).map((f: any) => f.label);
  assert.deepEqual(open, ['Experience: add at least one entry', 'Education: add at least one entry']);
  assert.ok(r.summary.requiredOpen >= 2);
});

test('SmartRecruiters: optional sections (Harvard) are made too, and shown when left empty without holding it up', async () => {
  const made = await fill(true, '');
  assert.deepEqual(made.files, [1, 1]);
  assert.ok(!made.r.fields.some((f: any) => /^sr-/.test(f.id)));
  const {r} = await fill(false, ''), open = r.fields.filter((f: any) => /^sr-/.test(f.id));
  assert.deepEqual(open.map((f: any) => [f.id, f.required, f.status]), [['sr-experience', false, 'needs_you'], ['sr-education', false, 'needs_you']]);
});

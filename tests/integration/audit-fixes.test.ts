// The audit: an application whose outcome is unknown pauses every automatic submission (a safety rule), but
// nothing said so: jobs stayed "scheduled" for an hour that had passed, and Settings said On. Now each waiting job and
// the Auto-apply status name the application to check. Made-up data.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {autoFixture, gh} from './auto-fixture.ts';
const version = JSON.parse(readFileSync('extension/manifest.json', 'utf8')).version as string;

test('an unresolved submission pauses Submit everywhere, and every waiting job and the status say which one and why', async () => {
  const f = await autoFixture();
  try {
    const sent = await f.add('Etched', gh('etched'), 'Accelerator Software Engineer'), next = await f.add('Glean', gh('glean'), 'Software Engineer');
    f.db.prepare("INSERT INTO auto_dispatches (id,job_id,url,state,reason,armed_at) VALUES ('d1',?,?, 'unknown','The employer asks for verification.',?)").run(sent, gh('etched'), f.clock.t - 3600000);
    await f.act(next, 'schedule');
    const r = await f.next();
    assert.equal(r.none, true, 'nothing starts that would submit');
    assert.match(f.row(next).reason || '', /paused.*Etched.*Accelerator Software Engineer/i, 'the waiting job says why');
    const status = await f.get('/auto');
    assert.match(status.submitPaused || '', /Etched/, 'the Auto-apply status names it');
    f.db.prepare("UPDATE auto_dispatches SET state='aborted' WHERE id='d1'").run();
    assert.equal((await f.get('/auto')).submitPaused ?? null, null, 'once it is settled, the pause is gone');
  } finally { await f.close(); }
});

// (SAP, Resultant, AbbVie): SmartRecruiters' resume box is a web component that shows the attached file's name
// inside its own shadow root. Studio looked for the name in the page's text, which leaves shadow roots out, so every run
// said "Fill did not see the page accept the resume".
test('a resume shown inside an upload component of its own (SmartRecruiters) counts as attached', async () => {
  const {chromium} = await import('playwright');
  const b = await chromium.launch(), page = await b.newPage();
  try {
    await page.setContent(`<form id="application-form"><label for="first_name">First Name</label><input id="first_name"><label for="last_name">Last Name</label><input id="last_name">
      <label for="email">Email</label><input id="email"><div><span>Resume</span><spl-dropzone data-test="resume-upload"></spl-dropzone></div><button type="submit">Submit application</button></form>
      <script>customElements.define('spl-dropzone', class extends HTMLElement { constructor() { super(); const r = this.attachShadow({mode: 'open'});
        r.innerHTML = '<label for="f">Resume</label><input type="file" id="f" aria-label="Resume"><ul class="files"></ul>';
        r.getElementById('f').addEventListener('change', e => { r.querySelector('.files').innerHTML = '<li>' + e.target.files[0].name + '</li>'; }); } });</script>`);
    await page.addScriptTag({content: readFileSync('extension/filler.js', 'utf8')});
    const pdf = Buffer.from('%PDF-1.4 test').toString('base64');
    await page.evaluate(([pdf]) => (window as any).studioFill({settleMs: 100, resume: {name: 'Resume.pdf', base64: pdf}, answers: {}}), [pdf]);
    const check: any = await page.evaluate(() => (window as any).studioSubmissionCheck());
    assert.deepEqual([check.uploadWhy, check.uploadsVerified], ['', true], JSON.stringify(check));
  } finally { await b.close(); }
});

// 124 jobs sat in "waiting for a resume" with no reason: 120 had a draft only you can approve, and 3 were held because
// the posting restricts AI-assisted applications, so no draft would ever come. Each now says which.
test('a job waiting on its resume says why: approve the draft, or the posting restricts AI help', async () => {
  const {database} = await import('../../apps/server/src/db.ts'), {Store} = await import('../../apps/server/src/store.ts');
  const {Worker} = await import('../../apps/server/src/worker.ts'), {enroll, autoTick} = await import('../../apps/server/src/auto.ts');
  const db = database(':memory:'), store = new Store(db);
  try {
    const add = async (company: string, text: string) => { store.enqueue('import', 'manual', company, {title: 'Data Engineer', company, location: 'Austin, TX', text, url: `https://${company.toLowerCase()}.example.com/jobs/1`});
      await new Worker(store).run(store.claim('t')!); return store.jobs().find(j => j.company === company)!.id; };
    const drafted = await add('Acme', 'Python and SQL.'), banned = await add('Pfizer', 'Python. Candidates must not use AI tools to complete this application.');
    for (const id of [drafted, banned]) enroll(store, id, 'APPLY', Date.now());
    store.event(drafted, 'resume_drafted', {ok: true});
    autoTick(store, Date.now());
    const row = (id: string) => db.prepare('SELECT state, reason FROM auto_apply WHERE job_id=?').get(id) as any;
    assert.equal(row(drafted).state, 'waiting_resume'); assert.match(row(drafted).reason || '', /approve its resume draft/i);
    assert.equal(row(banned).state, 'left_for_you'); assert.match(row(banned).reason || '', /restricts AI/i);
  } finally { db.close(); }
});

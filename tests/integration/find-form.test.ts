// Finding the application form on any site (docs/UNIVERSAL-APPLYING.md phase 4), on pages shaped like the ones real runs
// stopped on and the lookalikes a run must never fill.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {chromium, type Browser} from 'playwright';
import {form, gh, world, type World} from './panel-fixture.ts';
import {autoFixture} from './auto-fixture.ts';
import {ownPage} from '../../apps/server/src/runner.ts';
import {atsFormPage, claimKey, comparePosting} from '../../apps/server/src/posting-match.ts';

const filler = readFileSync('extension/filler.js', 'utf8');
const on = (name: string, pages: Record<string, string>, f: (w: World, b: Browser) => Promise<void>) => test(name, async () => {
  const b = await chromium.launch(), w = await world(b, {pages});
  try { await f(w, b); } catch (e) { console.log(`LOG ${w.log.slice(-30).join(' | ')}`); throw e; } finally { await w.close(); await b.close(); }
});
const run = async (w: World, url: string) => { const id = await w.add('Acme', url); await w.schedule(id); await w.finish((await w.look())!); return w.run(id); };
const input = (id: string, label: string, type = 'text') => `<label for="${id}">${label}</label><input id="${id}" type="${type}">`;
const NAMES = input('fn', 'First name') + input('ln', 'Last name') + input('em', 'Email', 'email');
const WD = 'https://acme.wd1.myworkdayjobs.com/en-US/Careers/job/Austin/Data-Engineer_JR10001';

test('What a page is: short applications count, lookalikes never do, and Apply is found however it is drawn', async () => {
  const b = await chromium.launch();
  const at = async (html: string, url = 'https://careers.acme.example/jobs/1', status = 200) => { const p = await b.newPage();
    await p.route('**/*', r => r.fulfill({status, contentType: "text/html; charset=utf-8", body: `<!doctype html><body>${html}</body>`})); await p.goto(url); await p.addScriptTag({content: filler}); return p; };
  const state = async (html: string, url?: string, status?: number) => { const p = await at(html, url, status); const s = await p.evaluate(() => (window as any).studioState()); await p.close(); return s.state as string; };
  try {
    const upload = input('cv', 'Resume', 'file');
    assert.equal(await state(`<h2>Apply for this job</h2><form>${input('n', 'Name')}${input('e', 'Email', 'email')}${upload}<button>Send</button></form>`), 'application_form', 'name, email and a resume');
    for (const [head, button] of [['Join our newsletter', 'Subscribe'], ['Contact us', 'Send message'], ['Refer a friend', 'Send'], ['Create a job alert', 'Create alert'], ['Join our talent community', 'Join'], ['Search jobs', 'Search']]) {
      assert.notEqual(await state(`<form><h2>${head}</h2>${NAMES}${input('ph', 'Phone')}<button>${button}</button></form>`), 'application_form', head);
      assert.notEqual(await state(`<form><h2>${head}</h2>${NAMES}${upload}<button>${button}</button></form>`), 'application_form', `${head}, with an upload`);
    }
    assert.notEqual(await state(`<form>${input('n', 'Name')}${input('e', 'Email')}${upload}<button>Send</button></form>`), 'application_form', 'nothing says it is an application');
    assert.equal(await state(`<h3>Join our talent community</h3><form>${NAMES}${upload}<button>Submit application</button></form>`), 'application_form', "an application's own button wins");
    assert.equal(await state(`<form><h2>Refer a friend</h2>${input('ff', 'First name')}${input('fl', 'Last name')}${input('fe', 'Email')}<button>Send</button></form><form><h2>Your application</h2>${NAMES}${upload}<button>Submit application</button></form>`), 'application_form', 'the real one beside a lookalike');

    for (const a of ['<button>I’m interested</button>', '<a href="/x">Apply now →</a>', '<button>Apply Now!</button>', '<button>Start your application</button>', '<div role="button">Apply for this job online</div>',
      '<acme-button></acme-button><script>document.querySelector("acme-button").attachShadow({mode:"open"}).innerHTML="<button>Apply</button>"</script>']) assert.equal(await state(`<h1>Data Engineer</h1>${a}`), 'job_page', a);
    for (const a of ['<a href="https://www.linkedin.com/jobs/apply/1">Apply</a>', '<button>Apply with LinkedIn</button>', '<button>Apply filters</button>', '<section class="related-jobs"><a href="/2">Apply</a></section>',
      '<ul><li><a href="/2">Apply</a></li><li><a href="/3">Apply</a></li></ul>']) assert.notEqual(await state(`<h1>Data Engineer</h1>${a}`), 'job_page', a);
    assert.equal(await state('<h1>Data Engineer</h1><p>To apply, send your resume to <a href="mailto:jobs@acme.example">jobs@acme.example</a></p>'), 'apply_by_email');
    for (const x of ['<p>If you need an accommodation to apply, email help@acme.example</p>', '<p>To apply, write to jobs@acme.example</p><a href="/go">Apply at Acme</a>'])
      assert.notEqual(await state(`<h1>Data Engineer</h1>${x}`), 'apply_by_email', x);
    assert.notEqual(await state('<h1>Data Engineer</h1><p>Questions? <a href="mailto:hr@acme.example">Write to us</a></p>'), 'apply_by_email');

    assert.equal(await state('<h1>Hello</h1>', undefined, 429), 'refused'); assert.equal(await state('<h1>Access Denied</h1>'), 'refused');
    assert.equal(await state(`<h1>Careers</h1><form id="application-form">${NAMES}</form>`, undefined, 403), 'application_form', 'a form that shows is a form');
    const error = (text: string) => `<main><div data-automation-id="errorContainer"><span data-automation-id="errorMessage">${text}</span><button>Search for Jobs</button></div></main>`;
    assert.equal(await state(error('The page you are looking for doesn’t exist.'), WD), 'closed'); assert.equal(await state(error('Something went wrong'), WD), 'error_page');
    assert.equal(await state('<div data-automation-id="applyFlowPage"><h2>Data Engineer</h2><div data-automation-id="applyFlowLoadingPage">.</div></div>', `${WD}/apply`), 'loading');
    assert.equal(await state('<div style="opacity:0;height:0;overflow:hidden"></div>'), 'loading');

    // The way in, one menu deep, by hand only.
    const p = await at(`<h1>Data Engineer</h1><button onclick="m.hidden=false">Apply</button><div id="m" role="menu" hidden><button onclick="did='li'">Apply with LinkedIn</button><button onclick="did='hand'">Apply manually</button></div>`);
    assert.deepEqual(await p.evaluate(async () => { await (window as any).studioOpenApplication(0); return [(window as any).studioOpenByHand(), (window as any).did]; }), [true, 'hand']);
    // Over 60 controls: the ones about applying are still among those the navigator is shown, sign-in and LinkedIn never.
    const q = await at(`${Array.from({length: 90}, (_, i) => `<button>Menu ${i}</button>`).join('')}<button>Sign in</button><button>Continue with LinkedIn</button><a href="/go">Go to application page</a>`);
    const c = (await q.evaluate(() => (window as any).studioNavCandidates())).candidates.map((x: any) => x.text);
    assert.equal(c.length, 60); assert.equal(c[0], 'Go to application page'); assert.ok(!c.some((x: string) => /sign in|linkedin/i.test(x)));
  } finally { await b.close(); }
});

test("Workable, Paylocity and Dayforce: the posting is recognised on its form page, and is not proof for a run", () => {
  const same = (a: string, b: string, want = 'same') => { assert.equal(comparePosting(a, b), want, `${a} ~ ${b}`); if (want === 'same') assert.equal(claimKey(a), claimKey(b)); };
  const W = 'https://apply.workable.com', P = 'https://recruiting.paylocity.com', D = 'https://jobs.dayforcehcm.com/en-US';
  same(`${W}/j/8C6DBA4A87`, `${W}/acme-1/j/8C6DBA4A87/apply/`); same(`${W}/acme/j/8C6DBA4A87`, `${W}/other/j/8C6DBA4A87`, 'different'); same(`${W}/acme/j/8C6DBA4A87`, `${W}/acme/j/8C6DBA4A88`, 'different');
  same(`${P}/recruiting/jobs/Details/4747032/b080b7e4-b315-4618-b0c7-5214991a9bb4`, `${P}/Recruiting/jobs/Apply/4747032`); same(`${P}/recruiting/jobs/Details/4747032/x`, `${P}/Recruiting/jobs/Apply/4747033`, 'different');
  same(`${D}/acme/Careers/jobs/2046`, `${D}/acme/Careers/jobs/2046/apply?flowSelection=true`); same(`${D}/acme/Careers/jobs/2046`, `${D}/other/Careers/jobs/2046/apply`, 'different');
  // Recognised, and still not proof: an automatic run never fills there (phase 8 adds a system after a supervised form).
  for (const u of [`${W}/acme/j/8C6DBA4A87/apply/`, `${P}/Recruiting/jobs/Apply/4747032`, `${D}/acme/Careers/jobs/2046/apply?flowSelection=true`]) assert.equal(atsFormPage(u), false, u);
});

const stop = (r: any) => [r.code, r.detail, r.submit];
on('A posting Greenhouse no longer shows, a Workday error page and a refusal each stop with their own reason, nothing pressed', {
  [gh('acme')]: `<script>location.replace('https://job-boards.greenhouse.io/acme?error=true')</script>`, 'https://job-boards.greenhouse.io/acme': '<h1>Jobs at Acme</h1>',
  [WD]: '<main><div data-automation-id="errorContainer"><span data-automation-id="errorMessage">Something went wrong</span></div></main>',
  'https://careers.acme.example/jobs/12345': '<h1>Access Denied</h1>'}, async w => {
  assert.deepEqual(stop(await run(w, gh('acme'))), ['other', 'posting_closed', 'no']);
  assert.deepEqual(stop(await run(w, WD)), ['form_not_found', 'error_page', 'no']);
  const r = await run(w, 'https://careers.acme.example/jobs/12345'); assert.deepEqual(stop(r), ['wall', 'site_refused', 'no']);
  assert.equal(w.submits, 0); assert.equal(w.of('/navigate$').length, 0, 'and nobody looks for a way round it');
});
on('A form that comes after its Apply button is filled where it is; Apply is not pressed', {
  [gh('acme')]: `<button onclick="did('APPLY')">Apply</button><div id="here"></div><script>setTimeout(() => { const t = document.createElement('template'); t.innerHTML = ${JSON.stringify(form().split('<script>')[0])}; here.append(t.content); document.getElementById('resume').onchange = e => uploaded.textContent = e.target.files[0].name; document.querySelector('form').onsubmit = e => { e.preventDefault(); }; }, 900)</script>`}, async w => {
  const id = await w.add('Acme', gh('acme')); await w.schedule(id); await w.finish((await w.look())!);
  assert.ok(!w.log.includes('APPLY'), w.log.join(' ')); assert.ok(w.of('/fill-log$').length >= 1);
});
on('Two forms in two frames: the one proven to be this job is filled, the other never', {
  'https://careers.acme.example/jobs/555001?gh_jid=77': `<h1>Data Engineer</h1><iframe width="700" height="500" src="${gh('acme', 88)}"></iframe><iframe width="700" height="500" src="${gh('acme', 77)}"></iframe>`,
  [gh('acme', 77)]: form(), [gh('acme', 88)]: form({extra: '<label for="more">More</label><input id="more">'.repeat(1)})}, async w => {
  const id = await w.add('Acme', 'https://careers.acme.example/jobs/555001?gh_jid=77');
  w.db.prepare("UPDATE job_versions SET normalized_json=json_set(normalized_json,'$.provider',json(?)) WHERE job_id=?").run(JSON.stringify({board: 'acme', id: '77'}), id);
  await w.schedule(id); await w.finish((await w.look())!);
  for (const c of w.of('/ready$')) assert.equal(c.body.formUrl, gh('acme', 77));
  const page = [...w.tabs.values()][0]; const other = page?.frames().find(f => f.url() === gh('acme', 88));
  if (other) assert.equal(await other.locator('#first_name').inputValue(), '');
});

// a run in your Chrome started or ended, and Studio's browser closed the one page it had open: another job's.
test("Studio's browser closes only a run's own page, never another's", async () => {
  const f = await autoFixture();
  try {
    const mine = await f.add('Alpha', gh('alpha')), other = await f.add('Beta', gh('beta')), chrome = await f.add('Gamma', 'https://jobs.gamma.example/jobs/12345');
    const run = f.db.prepare('INSERT INTO auto_runs (id,job_id,browser,started_at,ended_at,code,reason,submit) VALUES (?,?,?,1,?,?,?,?)'), ended = [2, 'other', 'x', 'no'], open = [null, null, null, null];
    run.run('r-other', other, 'studio', ...open); run.run('r-chrome', chrome, 'chrome', ...ended); run.run('r-mine', mine, 'studio', ...ended);
    assert.equal(ownPage(f.store, chrome, [gh('beta')]), null, 'a run in your Chrome has no page here');
    assert.equal(ownPage(f.store, mine, [gh('beta')]), null, "its own page is gone: the one left is another run's");
    assert.equal(ownPage(f.store, mine, [gh('beta'), gh('alpha')]), gh('alpha'));
    f.db.prepare("UPDATE auto_runs SET ended_at=3,code='other',reason='x',submit='no' WHERE id='r-other'").run();
    assert.equal(ownPage(f.store, mine, ['https://moved.example/x']), 'https://moved.example/x', 'alone here, wherever it moved to');
  } finally { await f.close(); }
});

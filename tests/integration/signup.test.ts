// Accounts on any site (owner's decision; docs/archive/AUTO-APPLY-AGENTS.md phase 6), on stand-in pages, never live:
// a sign-up fills the email, its confirm box, the password, its confirm box and your name, presses Create Account, and
// reads "check your email"; a required terms box is never ticked (it stops for you); a wrong password and an account
// that already exists are told apart; a Google-only page is yours; an emailed code is typed and Verify pressed. Next on
// another site's multi-page form only before the last numbered step and never beside a Submit-like button. A sign-in
// page reached from the job's verified posting (on its site or an ATS) counts as that job's; another site doesn't.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {chromium} from 'playwright';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {createApp} from '../../apps/server/src/api.ts';

const login = {email: 'me@example.com', password: 'Pw-123456789abcd!', firstName: 'Ada', lastName: 'Lovelace'};

test('Any site: sign-up, terms, sign-in, Google-only, emailed code', async () => {
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext(), pages: Record<string, string> = {};
    await context.route('https://careers-acme.icims.com/**', r => r.fulfill({contentType: 'text/html', body: pages[new URL(r.request().url()).pathname] || '<p>none</p>'}));
    const at = async (path: string, html: string) => { pages[path] = `<!doctype html><body>${html}</body>`; const p = await context.newPage(); await p.goto(`https://careers-acme.icims.com${path}`);
      await p.addScriptTag({content: readFileSync('extension/filler.js', 'utf8')}); return p; };
    const acc = (p: any, a: any) => p.evaluate((a: any) => (window as any).studioAccount(a), a);
    const signup = `<form id="f" onsubmit="event.preventDefault(); window.sent = Object.fromEntries(new FormData(this)); document.body.innerHTML = '<h1>Check your email to verify your account</h1>'">
      <h2>Create an account</h2><label for="e">Email</label><input id="e" name="email" type="email" required><label for="e2">Confirm email</label><input id="e2" name="email2" required>
      <label for="fn">First name</label><input id="fn" name="first" required><label for="ln">Last name</label><input id="ln" name="last" required>
      <label for="p1">Password</label><input id="p1" name="p1" type="password" required><label for="p2">Re-enter password</label><input id="p2" name="p2" type="password" required>
      __TERMS__<button type="submit">Create Account</button></form>`;
    // Sign-up: every box from Keychain and your profile, then "check your email".
    let p = await at('/signup', signup.replace('__TERMS__', ''));
    assert.deepEqual(await acc(p, {}), {status: 'wall', view: 'create', problem: ''});
    assert.deepEqual(await acc(p, {login, want: 'create'}), {status: 'verify_email', did: 'create'});
    assert.deepEqual(await p.evaluate(() => (window as any).sent), {email: login.email, email2: login.email, first: 'Ada', last: 'Lovelace', p1: login.password, p2: login.password});
    // A required terms box: never ticked, nothing pressed, and you're told.
    p = await at('/signup-terms', signup.replace('__TERMS__', '<input type="checkbox" id="t" required><label for="t">I accept the Terms of Use</label>'));
    const t = await acc(p, {login, want: 'create'});
    assert.equal(t.status, 'terms'); assert.match(t.note, /accept "I accept the Terms of Use"/);
    assert.deepEqual(await p.evaluate(() => [(document.getElementById('t') as HTMLInputElement).checked, (window as any).sent]), [false, undefined]);
    // Sign-in: a wrong password is told apart from an account that exists.
    p = await at('/login', `<form onsubmit="event.preventDefault(); document.getElementById('err').textContent = 'Invalid email or password.'"><h2>Sign in</h2>
      <label for="u">Email address</label><input id="u" type="email"><label for="pw">Password</label><input id="pw" type="password"><div id="err" role="alert"></div><button type="submit">Sign In</button>
      <a href="/signup">Create an account</a></form>`);
    assert.deepEqual(await acc(p, {}), {status: 'wall', view: 'signIn', problem: ''});
    assert.deepEqual(await acc(p, {login, want: 'signIn'}), {status: 'bad_login', did: 'signIn'});
    p = await at('/sso', '<h1>Welcome</h1><button>Sign in with Google</button><button>Sign in with LinkedIn</button>');
    assert.deepEqual(await acc(p, {}), {status: 'wall', view: 'sso', problem: ''});
    // The emailed code: typed, Verify pressed, and done once the box goes.
    p = await at('/code', `<form onsubmit="event.preventDefault(); window.code = document.getElementById('c').value; document.body.innerHTML = '<h1>Welcome</h1>'">
      <label for="c">Verification code</label><input id="c" autocomplete="one-time-code"><button type="submit">Verify</button></form>`);
    assert.deepEqual(await acc(p, {}), {status: 'wall', view: 'code', problem: ''});
    assert.deepEqual(await acc(p, {code: '482913'}), {status: 'done'});
    assert.equal(await p.evaluate(() => (window as any).code), '482913');
    // The account guard: never a press on a page with an upload (an application), and only sign-in words.
    p = await at('/apply', '<form><input type="password"><input type="file"><button id="s" type="submit">Submit application</button><button id="n">Sign in</button></form>');
    const press = (id: string) => p.evaluate((id: string) => { try { (window as any).studioKit.press(document.getElementById(id), 'signup'); return 'pressed'; } catch (e: any) { return e.message; } }, id);
    assert.match(await press('n'), /has an upload/);
  } finally { await browser.close(); }
});

test("Another site's multi-page form: Next only before the last numbered step, never beside Submit", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const form = (step: string, extra = '') => `<p>${step}</p><form id="application-form"><label for="first_name">First Name</label><input id="first_name"><label for="last_name">Last Name</label><input id="last_name">
      <label for="email">Email</label><input id="email"><button type="button" onclick="window.nexted=(window.nexted||0)+1">Next</button>${extra}</form>`;
    const go = async (html: string) => { await page.setContent(html); await page.addScriptTag({content: readFileSync('extension/filler.js', 'utf8')}); return page.evaluate(() => (window as any).studioNextStep()); };
    assert.deepEqual(await go(form('Step 2 of 4')), {pressed: true});
    assert.equal(await page.evaluate(() => (window as any).nexted), 1);
    assert.match((await go(form('Step 4 of 4'))).note, /a step before the last/);
    assert.match((await go(form('Personal information').replace('>Next<', '>Continue<'))).note, /a step before the last/, 'no numbered step: a bare Continue may be the last');
    assert.match((await go(form('Step 1 of 3', '<button type="submit">Submit application</button>'))).note, /Submit-like button/);
    assert.equal(await page.evaluate(() => (window as any).nexted), 1, 'none of the refused ones was pressed');
    // Pressed only by a run: an ordinary press of Next is refused.
    await go(form('Step 1 of 3'));
    assert.match(await page.evaluate(() => { try { (window as any).studioKit.press([...document.querySelectorAll('button')].find(b => b.textContent === 'Next'), 'next'); return 'pressed'; } catch (e: any) { return e.message; } }), /yours unless an auto-apply run asked/);
  } finally { await browser.close(); }
});

test('A sign-in page reached from the verified posting is that job’s', async () => {
  const db = database(':memory:'), store = new Store(db);
  store.enqueue('import', 'manual', 'c', {title: 'Data Engineer', company: 'Acme', location: 'US', text: 'Data Engineer\nPython', url: 'https://careers.acme.com/jobs/1'});
  await new Worker(store).run(store.claim('t')!);
  const job = store.jobs()[0].id, app = await createApp(store);
  const match = async (url: string, via?: string) => (await app.inject({url: `/api/v1/extension/match?url=${encodeURIComponent(url)}&jobId=${job}${via ? `&via=${encodeURIComponent(via)}` : ''}`})).json().match?.id || null;
  try {
    assert.equal(await match('https://careers-acme.icims.com/jobs/1/login'), null, 'not on its own');
    assert.equal(await match('https://careers-acme.icims.com/jobs/1/login', 'https://careers.acme.com/jobs/1'), job, 'an ATS page reached from the posting');
    assert.equal(await match('https://careers.acme.com/account/signin', 'https://careers.acme.com/jobs/1'), job, 'the same site');
    assert.equal(await match('https://evil.example/login', 'https://careers.acme.com/jobs/1'), null, 'another site never');
    assert.equal(await match('https://careers-acme.icims.com/jobs/1/login', 'https://careers.acme.com/jobs/999'), null, 'via must be this job’s posting');
  } finally { await app.close(); db.close(); }
});

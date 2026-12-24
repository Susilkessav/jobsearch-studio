// Step 10: sign-up walls. The login comes only from Keychain and only to the paired extension; the emailed code or
// link is read from Gmail (stubbed here) and only from the site's own senders; the Workday driver works on a page
// built from Workday's real sign-in markup, never touches its trap field, and stops at a CAPTCHA.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import Fastify from 'fastify';
import {chromium} from 'playwright';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {accounts, codeFrom, keychain, recentMail, type Mail} from '../../apps/server/src/accounts.ts';

const WD = 'acme.wd1.myworkdayjobs.com';
const mail = (from: string, subject: string, body: {text?: string; html?: string}): Mail => ({from, subject, text: body.text || '', html: body.html || '', date: Date.now()});

test('emailed codes and links: the site\'s own senders and hosts only', () => {
  assert.deepEqual(codeFrom(mail('Acme <acme@myworkday.com>', 'Verify your candidate account', {text: 'Your verification code is 482913. It expires in 10 minutes.'}), WD), {code: '482913'});
  assert.deepEqual(codeFrom(mail('noreply@myworkday.com', 'Action required', {html: '<p>Hi,</p><a href="https://acme.wd1.myworkdayjobs.com/en-US/External/activate?token=abc&amp;x=1">Verify Account</a>'}), WD), {link: 'https://acme.wd1.myworkdayjobs.com/en-US/External/activate?token=abc&x=1'});
  assert.equal(codeFrom(mail('security@myworkday-support.com', 'Verify', {text: 'Your verification code is 111111'}), WD), null, 'look-alike sender');
  assert.equal(codeFrom(mail('noreply@myworkday.com', 'Verify', {html: '<a href="https://acme-careers.example.net/verify?t=1">Verify</a>'}), WD), null, 'link to another host is never used');
  assert.equal(codeFrom(mail('noreply@myworkday.com', 'Verify', {html: '<a href="http://acme.wd1.myworkdayjobs.com/verify?t=1">Verify</a>'}), WD), null, 'plain http link');
  assert.equal(codeFrom(mail('jobs@acme.com', 'Your application', {text: 'Thanks for applying. Ref 2026 code of conduct.'}), 'careers.acme.com'), null, 'no code in it');
  assert.deepEqual(codeFrom(mail('no-reply@acme.com', 'Sign-in code', {text: 'Use passcode: 7Q2K9D to continue'}), 'careers.acme.com'), {code: '7Q2K9D'});
});

test('Keychain: account and password read from the item; missing item = not configured', () => {
  const sh = (_c: string, a: string[]) => a.includes('-w') ? 'secret-pass\n' : 'keychain: "/x"\nattributes:\n    "acct"<blob>="me@example.com"\n    "svce"<blob>="jobsearch-studio-app.ats"\n';
  assert.deepEqual(keychain('jobsearch-studio-app.ats', sh), {account: 'me@example.com', secret: 'secret-pass'});
  assert.equal(keychain('jobsearch-studio-app.ats', () => { throw new Error('could not be found'); }), null);
});

test('account routes: login only to the extension, records per site, codes from mail', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'acct-'));
  const db = database(join(dir, 'd.sqlite')), store = new Store(db), app = Fastify();
  const kc = (s: string) => s === 'jobsearch-studio-app.ats' ? {account: 'test-applicant@example.com', secret: 'Test-Passw0rd!'} : null;
  let asked = 0;
  const saved: string[] = [];
  accounts(app, store, {keychain: kc as any, keychainSet: ((svc: string) => { saved.push(svc); }) as any, mail: async since => { asked = since; return [mail('a@phish.example', 'code', {text: 'verification code 999999'}), mail('acme@myworkday.com', 'Verify', {text: 'verification code: 482913'})]; }});
  const ext = {origin: 'chrome-extension://abc', 'content-type': 'application/json'};
  try {
    const page = await app.inject({method: 'POST', url: '/api/v1/extension/account/login', headers: {'content-type': 'application/json'}, payload: {host: WD}});
    assert.equal(page.statusCode, 403, 'not from the extension: no password');
    const first = (await app.inject({method: 'POST', url: '/api/v1/extension/account/login', headers: ext, payload: {host: WD}})).json();
    assert.equal(first.email, 'test-applicant@example.com'); assert.notEqual(first.password, 'Test-Passw0rd!', 'a new site gets its own password');
    assert.deepEqual(saved, [`jobsearch-studio-app.ats.${WD}`], 'saved to (stubbed) Keychain under this site');
    let a = (await app.inject({method: 'GET', url: `/api/v1/extension/account?host=${WD}`})).json();
    assert.deepEqual([a.configured, a.email, a.gmail, a.account], [true, 'test-applicant@example.com', false, false]);
    await app.inject({method: 'POST', url: '/api/v1/extension/account/event', headers: ext, payload: {host: WD, state: 'created'}});
    await app.inject({method: 'POST', url: '/api/v1/extension/account/event', headers: ext, payload: {host: WD, state: 'signed_in'}});
    a = (await app.inject({method: 'GET', url: `/api/v1/extension/account?host=${WD}`})).json();
    assert.deepEqual([a.account, a.record.state], [true, 'signed_in']);
    const list = (await app.inject({method: 'GET', url: '/api/v1/accounts'})).json().accounts;
    assert.deepEqual(list.map((x: any) => [x.host, x.email]), [[WD, 'test-applicant@example.com']]);
    assert.ok(!JSON.stringify(list).includes('Passw0rd') && !JSON.stringify(db.prepare('SELECT * FROM ats_accounts').all()).includes('Passw0rd'), 'the password is never stored');
    const c = (await app.inject({method: 'POST', url: '/api/v1/extension/account/code', headers: ext, payload: {host: WD, since: 1700000000000}})).json();
    assert.equal(c.code, '482913', 'the phishing mail is skipped'); assert.equal(asked, 1700000000000);
    assert.equal((await app.inject({method: 'GET', url: '/api/v1/extension/account?host=not a host'})).statusCode, 400);
  } finally { await app.close(); db.close(); rmSync(dir, {recursive: true, force: true}); }
});

test('Workday wall: create, already-exists to sign in, wrong password, emailed code, CAPTCHA; trap field untouched', async () => {
  const html = readFileSync('tests/fixtures/workday-signin.html', 'utf8'), filler = readFileSync('extension/filler.js', 'utf8');
  const login = {email: 'test-applicant@example.com', password: 'Test-Passw0rd!'};
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext();
    await context.route(`https://${WD}/**`, r => r.fulfill({contentType: 'text/html', body: html}));
    const open = async (q = '') => { const p = await context.newPage(); await p.goto(`https://${WD}/en-US/External/job/Boston/SRE_JR1/apply/applyManually${q}`); await p.addScriptTag({content: filler}); return p; };
    const acc = (p: any, a: any) => p.evaluate((a: any) => (window as any).studioAccount(a), a);
    const log = (p: any) => p.evaluate(() => (window as any).__log);

    let p = await open();
    assert.deepEqual(await acc(p, {}), {status: 'wall', view: 'chooser', problem: ''}, 'look only');
    assert.equal((await log(p)).length, 0, 'looking clicks nothing');
    let r = await acc(p, {login, want: 'create'});
    assert.deepEqual([r.status, r.did], ['code', 'create']);
    assert.deepEqual(await log(p), [{view: 'create', email: login.email, checkbox: true, trap: ''}]);
    r = await acc(p, {code: '482913'});
    assert.equal(r.status, 'done'); assert.equal(await p.locator('h2').last().textContent(), 'My Information');
    assert.deepEqual(await acc(p, {}), {status: 'none', view: 'none', problem: ''}, 'past the wall');

    p = await open('?taken=1');
    r = await acc(p, {login, want: 'create'});
    assert.equal(r.status, 'exists');
    r = await acc(p, {login, want: 'signIn'});
    assert.deepEqual([r.status, r.did], ['done', 'signIn']);

    p = await open('?taken=1');
    r = await acc(p, {login: {...login, password: 'nope-Wrong1!'}, want: 'signIn'});
    assert.equal(r.status, 'bad_login');

    // Lowe's: Create Account didn't open, and the new password was tried as a sign-in. Now it stops untouched.
    p = await open();
    await p.click('[data-automation-id="SignInWithEmailButton"]');
    await p.evaluate(() => document.querySelector('[data-automation-id="createAccountLink"]')?.remove());
    r = await acc(p, {login, want: 'create'});
    assert.equal(r.status, 'error'); assert.match(r.note, /Create Account page didn't open/);
    assert.deepEqual([(await log(p)).length, await p.inputValue('[data-automation-id="password"]')], [0, ''], 'no password typed, nothing pressed');

    // Venture Global: after Create, Workday showed its sign-in again with "An email has been sent to you. Please
    // verify your account." It was read as an error, so the emailed link was never opened.
    p = await open('?verify=1');
    r = await acc(p, {login, want: 'create'});
    assert.deepEqual([r.status, r.did], ['verify_email', 'create'], JSON.stringify(r));
    // "Account Activated" (Roche) is the new account being there, so it signs in: not an error, nor "it already
    // existed", which gives up the password just made for it.
    p = await open('?activated=1');
    r = await acc(p, {login, want: 'create'});
    assert.equal(r.status, 'activated', JSON.stringify(r));

    p = await open('?captcha=1');
    await p.click('[data-automation-id="SignInWithEmailButton"]');
    r = await acc(p, {login, want: 'signIn'});
    assert.equal(r.status, 'captcha'); assert.equal((await log(p)).length, 0, 'nothing pressed under a CAPTCHA');
    assert.equal(await p.inputValue('[data-automation-id="password"]'), '', 'not even typed');
  } finally { await browser.close(); }
});

test('Workday page after sign-in (stand-in): dropdowns opened and picked exactly, set values kept, radios and Save and Continue left to you', async () => {
  const html = readFileSync('tests/fixtures/workday-apply-stand-in.html', 'utf8'), filler = readFileSync('extension/filler.js', 'utf8');
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext();
    await context.route(`https://${WD}/**`, r => r.fulfill({contentType: 'text/html', body: r.request().url().includes('signin') ? readFileSync('tests/fixtures/workday-signin.html', 'utf8') : html}));
    const page = await context.newPage();
    await page.goto(`https://${WD}/signin`); await page.addScriptTag({content: filler});
    assert.equal((await page.evaluate(() => (window as any).studioScan())).ok, false, 'the sign-in wall is not a form to fill');
    await page.goto(`https://${WD}/en-US/External/job/Boston/SRE_JR1/apply/applyManually`); await page.addScriptTag({content: filler});
    const scan: any = await page.evaluate(() => (window as any).studioScan());
    const by = (l: string) => scan.fields.find((f: any) => f.label.startsWith(l));
    assert.deepEqual(by('How Did You Hear').options, ['LinkedIn', 'Indeed', 'Company Website', 'Employee Referral']);
    assert.equal(by('Country').value, 'United States of America'); assert.equal(by('Country').options, undefined, 'set dropdowns are not opened');
    assert.ok(!scan.fields.some((f: any) => /beecatcher/i.test(f.id + f.label)), 'trap field never listed');
    assert.equal(await page.locator('[role=listbox]').count(), 0, 'every list closed after reading');
    const pdf = Buffer.from('%PDF-1.4 test').toString('base64');
    const r: any = await page.evaluate(([pdf]) => (window as any).studioFill({settleMs: 50, resume: {name: 'Jane_Resume.pdf', base64: pdf}, answers: {
      'how did you hear about us': 'LinkedIn', 'country': 'India', 'given name s': 'Jane', 'family name': 'Doe',
      'phone device type': 'Mobile', 'phone number': '+1 555 010 0100', 'will you now or in the future require sponsorship': 'Maybe later'}}), [pdf]);
    const f = (l: string) => r.fields.find((x: any) => x.label.startsWith(l));
    assert.deepEqual([f('How Did You Hear').status, f('How Did You Hear').value], ['filled', 'LinkedIn']);
    assert.equal(await page.locator('#src').textContent(), 'LinkedIn');
    assert.deepEqual([f('Country').status, f('Country').value], ['kept', 'United States of America'], 'your set value wins');
    assert.equal(f('Phone Device Type').value, 'Mobile');
    assert.equal(await page.inputValue('#fn'), 'Jane');
    assert.equal(f('Will you now').status, 'needs_you', 'an answer that is not an option is never guessed');
    assert.match(f('Will you now').note, /Yes \/ No/);
    assert.equal(f('Resume').status, 'filled'); assert.match(await page.locator('#files').textContent() || '', /Jane_Resume\.pdf/);
    assert.equal(await page.locator('#pw-y').isChecked() || await page.locator('#pw-n').isChecked(), false, 'radios left to you');
    assert.equal(await page.evaluate(() => (window as any).__next), undefined, 'Save and Continue is yours to press');
    assert.equal(await page.inputValue('[data-automation-id="beecatcher"]'), '');
  } finally { await browser.close(); }
});

test('Gmail: asks only for the site\'s senders; an expired token says how to reconnect', async () => {
  const creds = {account: 'me@example.com', secret: JSON.stringify({clientId: 'c', clientSecret: 's', refreshToken: 'r'})};
  const urls: string[] = [];
  await recentMail(1700000000000, {creds, from: ['myworkday.com', 'workday.com'], get: async url => { urls.push(url); return url.includes('/token') ? {access_token: 't'} : {messages: []}; }});
  assert.equal(decodeURIComponent(urls[1].split('q=')[1]), 'after:1699999940 {from:myworkday.com from:workday.com}');
  await assert.rejects(recentMail(0, {creds, get: async () => { throw new Error('Token has been expired or revoked.'); }}), /Gmail is disconnected.*npm run gmail:connect/);
});

test('Workday job page: Fill chooses Apply, then Apply Manually (never Autofill with Resume)', async () => {
  const filler = readFileSync('extension/filler.js', 'utf8'), browser = await chromium.launch();
  try {
    // On a Workday address: the filler presses Apply / Apply Manually only on Workday.
    const p = await browser.newPage(); await p.route('https://acme.wd1.myworkdayjobs.com/**', r => r.fulfill({contentType: 'text/html', body: '<!doctype html><title>job</title>'})); await p.goto('https://acme.wd1.myworkdayjobs.com/en-US/External/job/X_JR1');
    await p.setContent(`<main><a data-automation-id="adventureButton" href="#" onclick="document.getElementById('m').hidden=false;return false">Apply</a>
      <div id="m" role="dialog" hidden><a data-automation-id="autofillWithResume" href="#" onclick="window.picked='autofill';return false">Autofill with Resume</a>
      <a data-automation-id="applyManually" href="#" onclick="window.picked='manual';setTimeout(()=>document.body.insertAdjacentHTML('beforeend','<div data-automation-id=signInContent></div>'),300);return false">Apply Manually</a></div></main>`);
    await p.addScriptTag({content: filler});
    assert.deepEqual(await p.evaluate(() => (window as any).studioWorkdayStart()), {clicked: true});
    assert.equal(await p.evaluate(() => (window as any).picked), 'manual');
    assert.deepEqual(await p.evaluate(() => (window as any).studioWorkdayStart(500)), {clicked: false}, 'nothing to click once the sign-in page is up');
  } finally { await browser.close(); }
});

test('codes from an ATS: Greenhouse security code (8 characters, mixed case), embedded forms, length-aware, look-alikes refused', () => {
  const GH = 'job-boards.greenhouse.io';
  const gh = (code: string) => mail('Greenhouse <no-reply@us.greenhouse-mail.io>', 'Security code for your application to Acme', {text: `Copy and paste this code into the security code field on your application: ${code}\nThis code expires in 10 minutes.`});
  assert.deepEqual(codeFrom(gh('Xy7kPq2m'), GH, 8), {code: 'Xy7kPq2m'});
  // Greenhouse's real mail: an empty text part, the code in the HTML, 8 digits.
  assert.deepEqual(codeFrom(mail('no-reply@us.greenhouse-mail.io', 'Security code for your application to Acme', {text: '\n', html: '<p>Copy and paste this code into the security code field on your application:</p><h1>48291736</h1><p>After you enter the code, resubmit your application.</p>'}), GH, 8), {code: '48291736'});
  assert.deepEqual(codeFrom(gh('QbWmRtZa'), GH, 8), {code: 'QbWmRtZa'}, 'all letters counts when the page asks for 8');
  assert.equal(codeFrom(gh('QbWmRtZa'), GH), null, 'without the length an all-letter token is not trusted');
  assert.deepEqual(codeFrom(gh('Xy7kPq2m'), ['careers.acme.com', GH], 8), {code: 'Xy7kPq2m'}, 'embedded Greenhouse form on the company site');
  assert.equal(codeFrom(gh('Xy7kPq2m'), 'careers.acme.com', 8), null, 'Greenhouse mail does not count for a site without a Greenhouse frame');
  assert.equal(codeFrom(mail('no-reply@greenhouse-mail.io.evil.example', 'Security code', {text: 'security code field on your application: Xy7kPq2m'}), GH, 8), null, 'look-alike sender');
  assert.deepEqual(codeFrom(mail('no-reply@hire.lever.co', 'Your code', {text: 'Your verification code is 556677'}), 'jobs.lever.co'), {code: '556677'});
  assert.equal(codeFrom(mail('no-reply@us.greenhouse-mail.io', 'Security code', {text: 'Enter the security code below'}), GH, 8), null, '"security" and "Password" style words are not codes');
});

test('code boxes: Greenhouse\'s 8 one-character boxes (each wrapped, or in a row), a single one-time-code box; never presses Submit', async () => {
  const filler = readFileSync('extension/filler.js', 'utf8');
  // Greenhouse's real markup (security-input-0..7, maxLength 1); Submit enables when all 8 are filled.
  const page8 = (wrap: boolean) => `<!doctype html><form id="application-form"><fieldset id="email-verification"><legend>We sent a code to a***@example.com</legend>
    <label for="security-input-0">Security code</label><div class="email-verification__wrapper">${Array.from({length: 8}, (_, i) => wrap ? `<div><input id="security-input-${i}" type="text" maxlength="1"></div>` : `<input id="security-input-${i}" type="text" maxlength="1">`).join('')}</div></fieldset>
    <button id="submit" type="button" disabled>Submit application</button></form>
    <script>window.pressed = 0; document.getElementById('submit').onclick = () => window.pressed++;
      document.addEventListener('input', () => { document.getElementById('submit').disabled = [...document.querySelectorAll('[id^=security-input]')].map(i => i.value).join('').length !== 8; });</script>`;
  const browser = await chromium.launch();
  try {
    for (const wrap of [false, true]) {
      const p = await browser.newPage(); await p.setContent(page8(wrap)); await p.addScriptTag({content: filler});
      assert.deepEqual(await p.evaluate(() => (window as any).studioCode()), {found: true, kind: 'split', length: 8});
      assert.equal((await p.evaluate(() => (window as any).studioCode({code: 'Xy7k'}))).status, 'error', 'wrong length is refused, nothing typed');
      assert.equal(await p.inputValue('#security-input-0'), '');
      assert.deepEqual(await p.evaluate(() => (window as any).studioCode({code: 'Xy7kPq2m'})), {status: 'filled', length: 8});
      assert.deepEqual(await p.evaluate(() => [...document.querySelectorAll('[id^=security-input]')].map(i => (i as HTMLInputElement).value).join('')), 'Xy7kPq2m');
      assert.equal(await p.isEnabled('#submit'), true, 'the site saw the input'); assert.equal(await p.evaluate(() => (window as any).pressed), 0, 'Submit is yours');
    }
    const p = await browser.newPage(); await p.setContent('<form><label for="otp">Enter code</label><input id="otp" autocomplete="one-time-code" maxlength="6"><input id="zip" maxlength="5"></form>'); await p.addScriptTag({content: filler});
    assert.deepEqual(await p.evaluate(() => (window as any).studioCode()), {found: true, kind: 'single', length: 6});
    assert.equal((await p.evaluate(() => (window as any).studioCode({code: '482913'}))).status, 'filled'); assert.equal(await p.inputValue('#otp'), '482913'); assert.equal(await p.inputValue('#zip'), '');
    const none = await browser.newPage(); await none.setContent('<form><label for="a">First name</label><input id="a"><input id="b" maxlength="1"></form>'); await none.addScriptTag({content: filler});
    assert.deepEqual(await none.evaluate(() => (window as any).studioCode()), {found: false});
  } finally { await browser.close(); }
});

test('Workday dropdowns (State, Phone Device Type, How Did You Hear on Cisco and WGU): a list elsewhere on the page, plain li rows, mousedown-only, and a long list drawn as it scrolls', async () => {
  const html = readFileSync('tests/fixtures/workday-apply-stand-in.html', 'utf8'), filler = readFileSync('extension/filler.js', 'utf8');
  const browser = await chromium.launch();
  try {
    for (const mode of ['', 'portal', 'mousedown', 'virtual']) {
      const page = await browser.newPage(); const url = `https://${WD}/en-US/External/job/Boston/SRE_JR1/apply/applyManually?lists=${mode}`;
      await page.route(`https://${WD}/**`, r => r.fulfill({contentType: 'text/html', body: html})); await page.goto(url); await page.addScriptTag({content: filler});
      const scan: any = await page.evaluate(() => (window as any).studioScan());
      const id = (label: string) => scan.fields.find((f: any) => f.label.startsWith(label))?.id;
      const values = {[id('State')]: 'Massachusetts', [id('Phone Device Type')]: 'Mobile', [id('How Did You Hear')]: 'LinkedIn'};
      const r: any = await page.evaluate(v => (window as any).studioFill({values: v, settleMs: 300}), values);
      const f = (label: string) => r.fields.find((x: any) => x.label.startsWith(label));
      for (const [label, want] of [['State', 'Massachusetts'], ['Phone Device Type', 'Mobile'], ['How Did You Hear', 'LinkedIn']])
        assert.deepEqual([f(label).status, f(label).value], ['filled', want], `${mode || 'click'}: ${label}: ${f(label).note || ''}`);
      assert.equal(await page.textContent('#st'), 'Massachusetts');
      await page.close();
    }
  } finally { await browser.close(); }
});

test('Verification mail is scoped to the site\'s own domain: country suffixes and shared hosting are not too wide', async () => {
  const {registrable, sendersFor} = await import('../../apps/server/src/accounts.ts');
  assert.equal(registrable('careers.acme.com'), 'acme.com');
  assert.equal(registrable('jobs.acme.co.uk'), 'acme.co.uk', 'not every co.uk sender');
  assert.equal(registrable('apply.acme.com.au'), 'acme.com.au');
  assert.equal(registrable('acme.github.io'), 'acme.github.io', 'not every github.io site');
  assert.equal(registrable('careers.acme.vercel.app'), 'careers.acme.vercel.app');
  assert.deepEqual(sendersFor('wgu.wd5.myworkdayjobs.com'), ['myworkday.com', 'myworkdayjobs.com', 'workday.com', 'myworkdaysite.com'], 'platforms unchanged');
});

test('R2 codes: on a shared platform only mail naming this tenant or employer counts; each email once; resets skipped; links strict', async () => {
  const {aboutSite, linkOk} = await import('../../apps/server/src/accounts.ts');
  const CISCO = 'cisco.wd5.myworkdayjobs.com', WGU = 'wgu.wd5.myworkdayjobs.com', GH = 'job-boards.greenhouse.io';
  // Two Workday applications open at once: each tenant's code goes to its own application only.
  assert.equal(aboutSite(mail('cisco@myworkday.com', 'Verify', {text: 'code 111111'}), [WGU]), 'no');
  assert.equal(aboutSite(mail('wgu@myworkday.com', 'Verify', {text: 'code 222222'}), [WGU]), 'yes');
  // A generic sender: it must name the employer; otherwise it is unclear and nobody's.
  assert.equal(aboutSite(mail('noreply@myworkday.com', 'Verify your account', {text: 'Your code is 333333'}), [WGU], 'Western Governors University'), 'unclear');
  assert.equal(aboutSite(mail('noreply@myworkday.com', 'Verify your Western Governors University account', {text: 'Your code is 333333'}), [WGU], 'Western Governors University'), 'yes');
  assert.equal(aboutSite(mail('no-reply@us.greenhouse-mail.io', 'Security code for your application to Acme', {text: 'code'}), [GH], 'Bertram Capital'), 'unclear', "another Greenhouse employer's code");
  assert.equal(aboutSite(mail('no-reply@us.greenhouse-mail.io', 'Security code for your application to Bertram Capital', {text: 'code'}), [GH], 'Bertram Capital Management'), 'yes', 'a long name shortened to its first two words');
  assert.equal(aboutSite(mail('no-reply@us.greenhouse-mail.io', 'Security code for your application to Bertram', {text: 'code'}), [GH], 'Bertram Capital Management'), 'unclear', 'one word is not enough');
  assert.equal(aboutSite(mail('no-reply@us.greenhouse-mail.io', 'Security code for your application to Bertram Capital Management', {text: 'code'}), [GH], 'Bertram Capital Management'), 'yes');
  assert.equal(aboutSite(mail('no-reply@acme.com', 'Your code', {text: '123456'}), ['careers.acme.com']), 'yes', "the site's own domain");
  // Links: HTTPS on this site or its platform, no credentials, no odd port.
  assert.equal(linkOk(new URL('https://wgu.wd5.myworkdayjobs.com/activate?t=1'), [WGU]), true);
  assert.equal(linkOk(new URL('https://user:pw@wgu.wd5.myworkdayjobs.com/activate?t=1'), [WGU]), false);
  assert.equal(linkOk(new URL('https://wgu.wd5.myworkdayjobs.com:8443/activate?t=1'), [WGU]), false);
  assert.equal(linkOk(new URL('https://wgu.wd5.myworkdayjobs.com.evil.example/activate'), [WGU]), false);

  const dir = mkdtempSync(join(tmpdir(), 'acct2-')), db = database(join(dir, 'd.sqlite')), store = new Store(db), app = Fastify();
  store.enqueue('import', 'manual', 'wgu', {title: 'Data Analyst', company: 'Western Governors University', location: 'US', text: 'SQL'});
  const {Worker} = await import('../../apps/server/src/worker.ts'); await new Worker(store).run(store.claim('t')!); const jobId = store.jobs()[0].id;
  const t0 = Date.now() - 1000, inbox: Mail[] = [];
  accounts(app, store, {keychain: (() => null) as any, mail: async () => inbox.slice().sort((a, b) => b.date - a.date)});
  const ext = {origin: 'chrome-extension://abc', 'content-type': 'application/json'};
  const ask = async () => (await app.inject({method: 'POST', url: '/api/v1/extension/account/code', headers: ext, payload: {host: WGU, since: t0, jobId}})).json();
  try {
    inbox.push({...mail('cisco@myworkday.com', 'Verify your candidate account', {text: 'Your verification code is 111111'}), id: 'm1', date: t0 + 10});
    inbox.push({...mail('noreply@myworkday.com', 'Reset your password', {text: 'Your verification code is 444444'}), id: 'm2', date: t0 + 20});
    inbox.push({...mail('noreply@myworkday.com', 'Verify your account', {text: 'Your verification code is 333333'}), id: 'm0', date: t0 - 60000});
    assert.deepEqual(await ask(), {none: true}, "another tenant's code, a password reset, and mail from before this attempt are all skipped");
    inbox.push({...mail('noreply@myworkday.com', 'Verify your account', {text: 'Your verification code is 555555'}), id: 'm3', date: t0 + 30});
    assert.deepEqual(await ask(), {ambiguous: true, count: 1}, 'a code that does not say which application: you decide');
    inbox.push({...mail('wgu@myworkday.com', 'Verify your candidate account', {text: 'Your verification code is 222222'}), id: 'm4', date: t0 + 40});
    assert.equal((await ask()).code, '222222');
    assert.deepEqual(await ask(), {ambiguous: true, count: 1}, 'the same email is never used twice');
    assert.ok(!JSON.stringify(db.prepare('SELECT * FROM verification_uses').all()).includes('222222'), 'only the message id is kept, never the code');
    const check = async (url: string) => (await app.inject({method: 'POST', url: '/api/v1/extension/account/link-check', headers: ext, payload: {host: WGU, url}})).json().ok;
    assert.equal(await check('https://wgu.wd5.myworkdayjobs.com/en-US/External/login'), true);
    assert.equal(await check('https://evil.example/landing'), false, 'a redirect to another site');
  } finally { await app.close(); db.close(); rmSync(dir, {recursive: true, force: true}); }
});

test('Per-site passwords: a new account gets its own generated password in Keychain; older accounts keep the shared one', async () => {
  const {newPassword, siteService} = await import('../../apps/server/src/accounts.ts');
  for (let i = 0; i < 50; i++) { const p = newPassword(); assert.ok(p.length === 18 && /[A-Z]/.test(p) && /[a-z]/.test(p) && /\d/.test(p) && /[!@#$%&*]/.test(p), p); }
  assert.notEqual(newPassword(), newPassword());
  const db = database(':memory:'), store = new Store(db), app = Fastify(), items: Record<string, {account: string; secret: string}> = {'jobsearch-studio-app.ats': {account: 'me@example.com', secret: 'Shared-1!'}};
  accounts(app, store, {keychain: ((s: string) => items[s] || null) as any, keychainSet: ((s: string, a: string, w: string) => { items[s] = {account: a, secret: w}; }) as any, mail: async () => []});
  const ext = {origin: 'chrome-extension://abc', 'content-type': 'application/json'};
  const login = async (host: string, existing?: boolean) => (await app.inject({method: 'POST', url: '/api/v1/extension/account/login', headers: ext, payload: {host, ...(existing ? {existing} : {})}})).json();
  try {
    db.prepare("INSERT INTO ats_accounts (host,email,state,created_at,updated_at) VALUES ('cisco.wd5.myworkdayjobs.com','me@example.com','signed_in',1,1)").run();
    assert.equal((await login('cisco.wd5.myworkdayjobs.com')).password, 'Shared-1!', 'an account made before per-site passwords');
    const first = await login('new.wd1.myworkdayjobs.com');
    assert.notEqual(first.password, 'Shared-1!'); assert.equal(items[siteService('new.wd1.myworkdayjobs.com')].secret, first.password, 'kept in Keychain only');
    assert.equal((await login('new.wd1.myworkdayjobs.com')).password, first.password, 'the same one next time');
    // "already exists" no longer deletes this site's password or sends the shared one (either can be wrong).
    assert.equal((await login('new.wd1.myworkdayjobs.com', true)).code, 'account_unknown', 'the site says it already exists: no password is tried');
    assert.equal(items[siteService('new.wd1.myworkdayjobs.com')].secret, first.password, 'and the saved one is kept');
    db.prepare("INSERT INTO ats_accounts (host,email,state,note,created_at,updated_at) VALUES ('new.wd1.myworkdayjobs.com','me@example.com','needs_you','exists before Studio',1,1)").run();
    assert.equal((await login('new.wd1.myworkdayjobs.com')).code, 'account_unknown', 'next time too: a note on why it stopped is no reason to send the shared one');
    assert.ok(!JSON.stringify(db.prepare('SELECT * FROM ats_accounts').all()).includes(first.password), 'never in the database');
  } finally { await app.close(); db.close(); }
});

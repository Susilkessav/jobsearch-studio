// Accounts on any site, phase 5 (docs/UNIVERSAL-APPLYING.md): what the page reads and types, and what the server makes.
// Stand-in pages and a stand-in Keychain; never a live site, a real login or Gmail.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {chromium} from 'playwright';
import Fastify from 'fastify';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {accounts, newPassword, passwordFits} from '../../apps/server/src/accounts.ts';

test('A message means the same on every site, before and after a page reloads', async () => {
  const b = await chromium.launch(), p = await b.newPage();
  try {
    await p.setContent('<p>x</p>'); await p.addScriptTag({content: readFileSync('extension/filler.js', 'utf8')});
    for (const [says, means] of [['An email has been sent to you. Please verify your account.', 'verify_email'], ['Account Activated', 'activated'], ['Your account has been verified.', 'activated'],
      ['This account has already been activated', 'activated'], ['Wrong email address or password, or your account is locked. An email has been sent.', 'bad_login'],
      ['An account with this email already exists', 'exists'], ['An email has been sent to reset your password', ''], ['Your account is not activated', ''], ['Phone number is required', '']])
      assert.equal(await p.evaluate(t => (window as any).studioAccountSays(t), says), means, says);
  } finally { await b.close(); }
});

test('Sign-up: a preselected country is corrected, phone is yours, a security question stays open; email-first is told from lookalikes', async () => {
  const b = await chromium.launch();
  const login = {email: 'ada@example.com', password: 'Made-Up-Pw1!', firstName: 'Ada', lastName: 'Lovelace', phone: '+1 555-010-1234', country: 'United States'};
  const at = async (html: string) => { const p = await b.newPage(); await p.route('**/*', r => r.fulfill({contentType: 'text/html; charset=utf-8', body: `<!doctype html><body>${html}</body>`}));
    await p.goto('https://careers.acme.example/signup'); await p.addScriptTag({content: readFileSync('extension/filler.js', 'utf8')}); return p; };
  const acc = (p: any, a: any) => p.evaluate((a: any) => (window as any).studioAccount(a), a);
  const up = (more: string) => `<form onsubmit="event.preventDefault(); window.sent = Object.fromEntries(new FormData(this)); document.body.innerHTML='<h1>Check your email</h1>'"><h2>Create an account</h2>
    <label for="e">Email</label><input id="e" name="e" type="email"><label for="p">Password</label><input id="p" type="password"><label for="p2">Confirm password</label><input id="p2" type="password">${more}<button>Create account</button></form>`;
  try {
    let p = await at(up('<label for="c">Country</label><select id="c" name="c"><option>Afghanistan</option><option>United States of America</option></select><label for="t">Phone</label><input id="t" name="t" type="tel" required>'));
    assert.equal((await acc(p, {login, want: 'create'})).status, 'verify_email');
    assert.deepEqual(await p.evaluate(() => (window as any).sent), {e: login.email, c: 'United States of America', t: '555-010-1234'});
    p = await at(up('<label for="q">Security question</label><select id="q"><option>Your first pet?</option></select>'));
    const q = await acc(p, {login, want: 'create'}); assert.equal(q.status, 'error'); assert.match(q.note, /Security question/); assert.equal(await p.evaluate(() => (window as any).sent), undefined);
    p = await at(up('<label for="u">Username *</label><input id="u">')); assert.match((await acc(p, {login, want: 'create'})).note, /Username/, 'never invented');

    const first = '<form><label for="e">Email</label><input id="e" type="email"><button>Next</button></form>';
    for (const [html, view] of [[`<h1>Sign in to your candidate account</h1>${first}`, 'email'], [`<h1>Careers</h1>${first}`, 'none'], [`<h1>Sign in</h1>${first}<a href="/a">Apply now</a>`, 'none'],
      ['<h1>Sign in</h1><form><h2>Get job alerts</h2><input type="email" aria-label="Email"><button>Continue</button></form>', 'none'], [`<h1>Sign in</h1><form><input type="email" aria-label="Email"><input aria-label="City"><button>Next</button></form>`, 'none']])
      assert.equal((await acc(p = await at(html), {})).view, view, html);
  } finally { await b.close(); }
});

test('A new password fits the site; one already saved is never bent to fit', () => {
  for (const rules of [{}, {max: 12}, {min: 24}, {min: 8, max: 8, symbols: ''}, {symbols: '!_-'}, {symbols: '_-.'}]) for (let i = 0; i < 40; i++) {
    const p = newPassword(undefined, rules); assert.ok(passwordFits(p, rules) && /[A-Z]/.test(p) && /[a-z]/.test(p) && /\d/.test(p), `${JSON.stringify(rules)} ${p.length}`);
    assert.equal(/[^a-z0-9]/i.test(p), (rules as any).symbols !== '');
  }
  assert.equal(passwordFits('Abc!2345', {symbols: ''}), false); assert.equal(passwordFits('Abc12345', {max: 7}), false);
});

test("The server: a code sent to somebody else is never used, and a saved password that doesn't fit stops, unchanged", async () => {
  const dir = mkdtempSync(join(tmpdir(), 'steps-')), db = database(join(dir, 'd.sqlite')), app = Fastify(), saved: Record<string, string> = {}, H = 'careers.acme.com';
  const kc = (s: string) => s === 'jobsearch-studio-app.ats' ? {account: 'ada.l@gmail.com', secret: 'x'} : saved[s] ? {account: 'ada.l@gmail.com', secret: saved[s]} : null;
  let to: string | undefined;
  accounts(app, new Store(db), {keychain: kc as any, keychainSet: ((s: string, _a: string, p: string) => { assert.ok(!saved[s]); saved[s] = p; }) as any,
    mail: async () => [{id: `m${to}`, to, from: 'no-reply@acme.com', subject: 'Your code', text: 'Verification code 482913', html: '', date: Date.now()}]});
  const post = async (step: string, body: any) => (await app.inject({method: 'POST', url: `/api/v1/extension/account/${step}`, headers: {origin: 'chrome-extension://abc'}, payload: {host: H, ...body}})).json();
  try {
    for (const [who, got] of [['Bob <bob@acme.com>', undefined], ['Ada <Ada.L+jobs@gmail.com>', '482913'], ['bob@acme.com, adal@googlemail.com', undefined], [undefined, '482913']] as const) {
      to = who; assert.equal((await post('code', {since: Date.now() - 1000, want: 'code'})).code, got, String(who)); }
    const made = await post('login', {want: 'create', rules: {max: 12, symbols: ''}}); assert.match(made.password, /^[A-Za-z0-9]{12}$/);
    const no = await post('login', {want: 'create', rules: {min: 16}}); assert.equal(no.code, 'password_rules'); assert.ok(!JSON.stringify(no).includes(made.password));
    assert.equal(Object.values(saved).join(), made.password, 'the saved one is as it was');
  } finally { await app.close(); db.close(); rmSync(dir, {recursive: true, force: true}); }
});

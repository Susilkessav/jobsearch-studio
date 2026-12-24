// The side panel's account steps, end to end (docs/UNIVERSAL-APPLYING.md 1.5 and 1.10): the real panel and filler.js on
// made-up sign-in pages, with the server replaced. `log` keeps the server calls and the page's own presses in one list,
// so each test can check what happened before what. No live site, no real login, no Keychain, no Gmail.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {chromium, type Browser} from 'playwright';

const SITE = 'https://careers.acme.test', WALL = `${SITE}/login`;
const LOGIN = {email: 'ada@example.com', password: 'Made-Up-Pw1!', firstName: 'Ada', lastName: 'Lovelace'};
const CREATED = 1000, SIGNED = 2000; // requestedAt of the create, and of the sign-in try
type Reply = [number, any] | any;

const createForm = (after: string, extra = '', button = '<button>Create account</button>') => `<h1>Create an account</h1><form onsubmit="event.preventDefault(); hit('create'); ${after}">
  <label for="e">Email</label><input id="e" type="email"><label for="p">Password</label><input id="p" type="password">
  <label for="p2">Confirm password</label><input id="p2" type="password">${extra}<div id="err" role="alert"></div>${button}</form>`;
const signInForm = (after: string) => `<h1>Welcome</h1><form onsubmit="event.preventDefault(); hit('signIn'); ${after}">
  <label for="e">Email</label><input id="e" type="email"><label for="p">Password</label><input id="p" type="password">
  <div id="err" role="alert"></div><button>Sign in</button></form>`;
const codeForm = (after: string) => `<form onsubmit="event.preventDefault(); hit('verify ' + document.getElementById('c').value); ${after}">
  <p>We emailed you a code.</p><label for="c">Verification code</label><input id="c"><div id="err" role="alert"></div><button>Verify</button></form>`;
const show = (id: string) => `document.body.innerHTML = document.getElementById('${id}').innerHTML`;
const says = (text: string) => `document.getElementById('err').textContent = '${text}'`;
const template = (id: string, html: string) => `<template id="${id}">${html}</template>`;

async function run(browser: Browser, o: {page: string; info?: any; replies?: Record<string, Reply | ((body: any) => Reply)>; pages?: Record<string, string>; auto?: boolean; button?: string; elsewhere?: string; moves?: boolean; landed?: string; done: RegExp}) {
  const context = await browser.newContext(), log: string[] = [], calls: {path: string; body: any}[] = [];
  await context.route('**/*', r => r.abort());
  await context.route(`${SITE}/**`, r => { const path = new URL(r.request().url()).pathname;
    return r.fulfill({contentType: 'text/html', body: `<!doctype html><body>${path === '/login' ? o.page : o.pages?.[path] || '<h1>Hello</h1>'}</body>`}); });
  if (o.elsewhere) await context.route('https://elsewhere.test/**', r => r.fulfill({contentType: 'text/html', body: `<!doctype html><body>${o.elsewhere}</body>`}));
  const form = await context.newPage(), panel = await context.newPage();
  await form.exposeFunction('hit', (what: string) => { log.push(`PRESS ${what}`); });
  if (o.elsewhere) await form.addInitScript(`addEventListener('DOMContentLoaded', () => { ${readFileSync('extension/filler.js', 'utf8')} })`);
  await form.goto(WALL);
  await panel.route('http://localhost:4319/**', r => { const file = new URL(r.request().url()).pathname.slice(1);
    return r.fulfill({contentType: file.endsWith('.js') ? 'text/javascript' : 'text/html', body: readFileSync(`extension/${file}`, 'utf8')}); });
  await panel.route('http://127.0.0.1:4328/api/v1/**', async r => {
    const u = new URL(r.request().url()), path = u.pathname.replace('/api/v1', ''), body = r.request().postDataJSON?.() ?? Object.fromEntries(u.searchParams);
    const json = (status: number, d: any) => r.fulfill({status, contentType: 'application/json', body: JSON.stringify(d)});
    if (path === '/extension/match' && /elsewhere\.test/.test(JSON.stringify(body))) return json(200, {match: null, ready: [], code: 'identity_unknown', why: 'not this job'});
    if (path === '/extension/match') return json(200, {match: {id: 'job1', company: 'Acme', title: 'Engineer', matchedBy: 'test'}, ready: []});
    if (path.startsWith('/extension/account')) {
      const step = path.slice('/extension/account'.length).replace('/', '') || 'look';
      calls.push({path: step, body}); log.push(step === 'login' ? `login ${body.existing ? 'existing' : body.want || 'old'}` : step === 'event' ? `event ${body.state}` : step);
      if (o.moves && step === 'code') { await form.evaluate(() => { dispatchEvent(new Event('move')); }); await form.waitForURL('https://elsewhere.test/**'); }
      const mine = o.replies?.[step], reply = typeof mine === 'function' ? mine(body) : mine;
      if (Array.isArray(reply)) return json(reply[0], reply[1]);
      if (reply) return json(200, reply);
      if (step === 'look') return json(200, {configured: true, email: LOGIN.email, gmail: true, key: 'careers.acme.test', account: false, refused: false, requestedAt: null, record: null, ...o.info});
      if (step === 'login') return json(200, {...LOGIN, ...(body.want === 'signIn' ? {requestedAt: SIGNED} : {})});
      if (step === 'intent') return json(200, {ok: true, requestedAt: CREATED});
      return json(200, {ok: true});
    }
    if (path === '/extension/fill-stop') { calls.push({path: 'fill-stop', body}); return json(200, {ok: true}); }
    if (/\/report$/.test(path)) { calls.push({path: 'report', body}); return json(200, {ok: true}); }
    return json(404, {error: 'not here'});
  });
  const load = () => Promise.all(form.frames().map(f => f.addScriptTag({content: readFileSync('extension/filler.js', 'utf8')})));
  await panel.exposeFunction('__load', async () => { await load(); });
  await panel.exposeFunction('__run', (src: string, args: any[], n = 0) => form.frames()[n].evaluate(([src, args]) => (0, eval)(`(${src})`)(...args), [src, args] as const));
  await panel.exposeFunction('__frames', () => form.frames().length);
  await panel.exposeFunction('__url', () => form.url());
  await panel.exposeFunction('__reload', async () => { log.push('reload'); await form.reload(); });
  await panel.exposeFunction('__open', (url: string) => { log.push(`open ${url}`); });
  await panel.addInitScript(`(() => {
    const store = {token: 't'}, session = {}, none = {addListener() {}, removeListener() {}};
    const tab = async id => id === 2 ? {id, url: ${JSON.stringify(o.landed || '')}} : {id, url: await window.__url(), status: 'complete', title: 'Acme'};
    window.close = () => {};
    window.chrome = {
      storage: {local: {get: async () => store, set: async o => Object.assign(store, o)}, session: {get: async k => ({[k]: session[k]}), set: async o => Object.assign(session, o)}},
      tabs: {query: async () => [await tab(1)], get: tab, create: async ({url}) => { await window.__open(url); return {id: 2}; }, remove: async () => {}, reload: () => window.__reload(),
        onActivated: none, onUpdated: {addListener: f => { setTimeout(() => f(2, {status: 'complete'}), 20); }, removeListener() {}}},
      permissions: {contains: async () => true, request: async () => true},
      runtime: {getManifest: () => ({version: 'x'}), onMessage: none},
      scripting: {executeScript: async ({target, files, func, args = []}) => {
        if (target.tabId === 2) return [{result: 'Your email is verified.'}];
        if (files) { await window.__load(); return [{frameId: 0, documentId: 'd1'}]; }
        const ids = target.frameIds || (target.allFrames ? [...Array(await window.__frames()).keys()] : [0]);
        return Promise.all(ids.map(async n => ({result: await window.__run(func.toString(), args, n), frameId: n, documentId: n ? 'f' + n : 'd1'}))); }},
    };
  })();`);
  await panel.goto(`http://localhost:4319/sidepanel.html${o.auto ? '?auto=job1&tab=1' : ''}`);
  if (!o.auto) { await panel.waitForFunction(() => !(document.getElementById('fill') as HTMLButtonElement).disabled); await panel.click(`#${o.button || 'fill'}`); }
  await panel.waitForFunction(([s]) => new RegExp(s).test(document.getElementById('msg')!.textContent || ''), [o.done.source], {timeout: 45000})
    .catch(async e => { throw new Error(`${e.message}\nMSG: ${await panel.locator('#msg').innerText()}\nLOG: ${log.join(' | ')}`); });
  await panel.waitForTimeout(150); // the last event is sent before its message, the fill-stop after
  const typed = await form.evaluate(() => [...document.querySelectorAll('input')].map(i => i.value).join('')).catch(() => '');
  const result = {log, calls, typed, msg: await panel.locator('#msg').innerText(), of: (p: string) => calls.filter(c => c.path === p).map(c => c.body)};
  await context.close();
  return result;
}
const cases = (name: string, f: (b: Browser) => Promise<void>) => test(name, async () => { const b = await chromium.launch(); try { await f(b); } finally { await b.close(); } });

cases('An old server, an unknown employer or no saved login stops before any login is asked for', async b => {
  for (const [info, done] of [[{account: null}, /older than this extension/], [{account: {state: 'signed_in'}}, /older than this extension/],
    [{key: null}, /which employer/], [{configured: false}, /No login saved/]] as const) {
    const r = await run(b, {page: signInForm(''), info, done});
    assert.deepEqual([r.log, r.typed], [['look'], ''], JSON.stringify(info));
    assert.deepEqual(r.of('look')[0], {host: 'careers.acme.test', url: WALL});
  }
  const auto = await run(b, {page: signInForm(''), info: {account: true, refused: true}, auto: true, done: /refused the saved login before/});
  assert.deepEqual([auto.log, auto.typed], [['look'], ''], 'an unattended run never retries a refused login');
});

cases('Create: the login, then "create started", and only then is anything typed or pressed', async b => {
  const page = createForm(show('next')) + template('next', codeForm(show('in'))) + template('in', '<h1>Hello</h1>');
  // Templates go with the body: keep them in the next page too.
  const r = await run(b, {page: page.replaceAll(show('in'), "document.body.innerHTML = '<h1>Hello</h1><button>Sign out</button>'"), replies: {code: {code: '482913', id: 'm1', subject: 'Your code'}}, done: /No supported application form/});
  assert.deepEqual(r.log, ['look', 'login create', 'intent', 'PRESS create', 'event waiting_email', 'code', 'code/used', 'PRESS verify 482913', 'event signed_in']);
  assert.deepEqual(r.of('login')[0], {host: 'careers.acme.test', url: WALL, want: 'create'});
  assert.deepEqual(r.of('intent')[0], {host: 'careers.acme.test', url: WALL, jobId: 'job1'});
  assert.deepEqual(r.of('code')[0], {host: 'careers.acme.test', url: WALL, since: CREATED, want: 'code', jobId: 'job1'});
  assert.deepEqual(r.of('code/used')[0], {id: 'm1'});
  assert.deepEqual([r.of('event')[0].requestedAt, r.of('event')[0].pressed, r.of('event')[0].url], [CREATED, undefined, WALL]);
});

cases('If "create started" or the login cannot be saved, nothing is typed and Create is not pressed', async b => {
  const page = createForm('');
  const intent = await run(b, {page, replies: {intent: [409, {error: 'Another run is creating the account.', code: 'create_in_progress'}]}, done: /Another run is creating/});
  assert.deepEqual([intent.log, intent.typed], [['look', 'login create', 'intent'], '']);
  const missing = await run(b, {page, replies: {intent: {ok: true}}, done: /couldn't be saved/});
  assert.deepEqual([missing.log, missing.typed], [['look', 'login create', 'intent'], ''], 'no time to name this create by: not saved');
  const login = await run(b, {page, replies: {login: [503, {error: 'Keychain is locked.', code: 'keychain_error'}]}, done: /Keychain is locked/});
  assert.deepEqual([login.log, login.typed], [['look', 'login create'], '']);
});

// optnation: the page offered no Create button. The password was made and typed first, and only then looked for it.
cases('No right button, or no Create page: no login is asked for and nothing is typed', async b => {
  const none = await run(b, {page: createForm('', '', '<button type="button">Continue with Google</button>'), done: /No create-account button/});
  assert.deepEqual(none.log.filter(x => !x.startsWith('event')), ['look']); assert.equal(none.typed, '');
  // The new password was tried as a sign-in here (Workday was fixed; other sites weren't).
  const wrong = await run(b, {page: signInForm(''), done: /Create Account page didn't open/});
  assert.deepEqual(wrong.log.filter(x => !x.startsWith('event')), ['look']); assert.equal(wrong.typed, '');
  const upload = await run(b, {page: createForm('', '<input type="file">'), done: /has an upload/});
  assert.deepEqual([upload.log.filter(x => !x.startsWith('event')), upload.typed], [['look'], '']);
});

cases('"Account exists": one sign-in with the login for an existing account, then nothing more, whatever happens', async b => {
  const page = (after: string) => createForm(show('signin')
    .replace('document.body.innerHTML =', `setTimeout(() => ${says('An account with this email already exists.').replaceAll("'", '&quot;')}); window.later =`)) + `<button type="button" onclick="${show('signin')}">Sign in</button>` + template('signin', signInForm(after));
  const bad = await run(b, {page: page(says('Incorrect password.')), done: /refused the login/});
  assert.deepEqual(bad.log, ['look', 'login create', 'intent', 'PRESS create', 'login existing', 'PRESS signIn', 'event needs_you']);
  assert.deepEqual(bad.of('login')[1], {host: 'careers.acme.test', url: WALL, want: 'signIn', existing: true, requestedAt: CREATED});
  const e = bad.of('event')[0]; assert.deepEqual([e.requestedAt, e.refused, e.pressed], [SIGNED, true, undefined], "it names the sign-in's try");
  const unknown = await run(b, {page: page(''), replies: {login: (body: any) => body.existing ? [409, {error: 'Studio has no password known to work there.', code: 'account_unknown'}] : LOGIN}, done: /no password known/});
  assert.deepEqual(unknown.log.slice(0, 5), ['look', 'login create', 'intent', 'PRESS create', 'login existing']);
  assert.equal(unknown.of('login').length, 2); assert.ok(!unknown.log.includes('PRESS signIn'));
  // It worked, but the site now wants its emailed link: signing in again would be a second login call, so it's yours.
  const link = await run(b, {page: page(`document.body.innerHTML = '<h1>Check your email to verify your account</h1>'`), landed: `${SITE}/verified`,
    replies: {code: {link: `${SITE}/verify?t=1`, id: 'm2', subject: 'Verify'}}, done: /press Fill to sign in/});
  assert.equal(link.of('login').length, 2);
});

cases('What an attempt reports: "nothing pressed" only when the page itself said so', async b => {
  const terms = await run(b, {page: createForm('', '<input type="checkbox" id="t" required><label for="t">I accept the Terms</label>'), done: /Tick it on the page/});
  assert.deepEqual(terms.log, ['look', 'login create', 'intent', 'event needs_you']);
  assert.deepEqual([terms.of('event')[0].requestedAt, terms.of('event')[0].pressed], [CREATED, false], 'a terms box: certain');
  // The press loads another page, which ends the script before it answers.
  const reload = await run(b, {page: createForm(`location.href = '/taken'`), pages: {'/taken': createForm('').replace('role="alert">', 'role="alert">Something went wrong. ')}, done: /Something went wrong/});
  assert.deepEqual([reload.of('event')[0].requestedAt, 'pressed' in reload.of('event')[0]], [CREATED, false], 'a reload: it may have been pressed');
  const mail = await run(b, {page: createForm(`location.href = '/sent'`), pages: {'/sent': '<h1>Check your email to verify your account</h1>'}, info: {gmail: false}, done: /emailed you/});
  assert.deepEqual(mail.log.slice(-1), ['event waiting_email'], '"check your email" on the next page is not "signed in"');
  const signIn = await run(b, {page: signInForm(says('Incorrect password.')), info: {account: true}, done: /refused the login/});
  assert.deepEqual(signIn.log, ['look', 'login signIn', 'PRESS signIn', 'event needs_you']);
  assert.deepEqual([signIn.of('event')[0].requestedAt, signIn.of('event')[0].refused], [SIGNED, true]);
});

cases('Going on with a code step: mail since the saved create; the code is marked used once entered, right or wrong', async b => {
  // The site calls the code wrong: it is still used, and no second one is asked for.
  const r = await run(b, {page: `<div data-x>${codeForm(says('That code is not right.'))}</div>`, info: {account: true, requestedAt: CREATED},
    replies: {code: {code: '482913', id: 'm3', subject: 'Your code'}}, done: /Typed the 6-character code/});
  assert.deepEqual(r.log, ['look', 'code', 'code/used']);
  const c = r.of('code')[0]; assert.deepEqual([c.url, c.want, c.since], [WALL, 'code', CREATED]);
  assert.deepEqual(r.of('code/used')[0], {id: 'm3'});
  const long = await run(b, {page: codeForm('').replace('id="c"', 'id="c" maxlength="8"'), replies: {code: {code: '482913', id: 'm4', subject: 'Your code'}}, done: /6 characters but the page has 8/});
  assert.deepEqual(long.log, ['look', 'code'], 'never entered, so not used up');
  assert.ok(Date.now() - long.of('code')[0].since >= 9 * 60000, 'no saved create: the last 10 minutes');
});

cases('An emailed link: asked for as a link, marked used when opened, checked against this page, recorded, then one sign-in', async b => {
  const replies = {code: {link: `${SITE}/verify?t=1`, id: 'm5', subject: 'Verify'}};
  const page = `<script>document.write(sessionStorage.made ? document.getElementById('s').innerHTML : document.getElementById('n').innerHTML)</script>`;
  const both = template('n', createForm(`sessionStorage.made = 1; document.body.innerHTML = '<h1>Check your email to verify your account</h1>'`))
    + template('s', signInForm(`document.body.innerHTML = '<h1>Hello</h1><button>My applications</button>'`)) + page;
  const r = await run(b, {page: both, replies, landed: `${SITE}/verified`, done: /No supported application form/});
  assert.deepEqual(r.log, ['look', 'login create', 'intent', 'PRESS create', 'event waiting_email', 'code', `open ${SITE}/verify?t=1`, 'code/used', 'link-check',
    'event waiting_email', 'reload', 'login signIn', 'PRESS signIn', 'event signed_in']);
  assert.deepEqual([r.of('code')[0].want, r.of('code')[0].since], ['link', CREATED]);
  assert.deepEqual(r.of('link-check')[0], {host: 'careers.acme.test', url: `${SITE}/verified`, siteUrl: WALL});
  const away = await run(b, {page: both, replies: {...replies, 'link-check': {ok: false}}, landed: 'https://elsewhere.test/', done: /ended up on another site/});
  assert.deepEqual(away.log.slice(-3), ['code/used', 'link-check', 'event needs_you']);
});

cases('A text-message or authenticator code stops before any email is read: in the first code step and after a sign-in', async b => {
  const sms = `<form><p>We texted a code to the phone number ending in 1234.</p><label for="c">Verification code</label><input id="c"><button>Verify</button></form>`;
  const first = await run(b, {page: sms, info: {account: true}, replies: {code: {code: '482913', id: 'm6', subject: 'Your code'}}, done: /is yours/});
  assert.deepEqual([first.log, first.typed], [[], ''], 'the first step runs before the account check');
  assert.equal(first.of('fill-stop').length, 1, 'kept with the job, as the Fill that stopped'); assert.match(first.of('fill-stop')[0].reason, /is yours/);
  // The same step from its own button (or after Submit, in a run) isn't a Fill that stopped.
  const button = await run(b, {page: sms, button: 'emailcode', done: /is yours/});
  assert.deepEqual([button.log, button.of('fill-stop').length], [[], 0]);
  const after = await run(b, {page: signInForm(show('sms')) + template('sms', sms), info: {account: true}, done: /is yours/});
  assert.deepEqual(after.log, ['look', 'login signIn', 'PRESS signIn', 'event needs_you']);
  assert.deepEqual([after.of('event')[0].requestedAt, 'pressed' in after.of('event')[0], after.typed], [SIGNED, false, '']);
});

cases('The sign-in form comes back after a sign-in that looked done: no second login in that Fill', async b => {
  // Blank for a moment (which reads as done, and clears the server's own one-try limit), then the form again.
  const back = `document.body.innerHTML = '<h1>Loading</h1>'; setTimeout(() => location.reload(), 1500)`;
  const r = await run(b, {page: signInForm(back), info: {account: true}, done: /already signed in|No supported application form|refused/});
  assert.deepEqual(r.log, ['look', 'login signIn', 'PRESS signIn', 'event needs_you', 'look'], 'a blank page is no proof of being signed in');
  assert.match(r.msg, /already signed in to careers\.acme\.test once/);
  assert.equal(r.typed, '');
});

cases('A code is typed only on the site it was asked for', async b => {
  const other = 'https://elsewhere.test/';
  const page = createForm(`document.body.innerHTML = document.getElementById('n').innerHTML; setTimeout(() => { location.href = '${other}'; }, 300)`) + template('n', codeForm(''));
  const r = await run(b, {page, elsewhere: codeForm(''), replies: {code: {code: '482913', id: 'm7', subject: 'Your code'}}, done: /moved to another site|the page says/});
  // The same from the first code step, whose page moves while its email is looked for.
  const first = await run(b, {page: codeForm('') + `<script>addEventListener('move', () => { location.href = '${other}'; })</script>`, elsewhere: codeForm(''), moves: true,
    replies: {code: {code: '482913', id: 'm8', subject: 'Your code'}}, done: /moved to another site|Typed the/});
  assert.deepEqual([first.typed, first.log], ['', ['look', 'code']]);
  assert.equal(r.typed, ''); assert.ok(!r.log.includes('code/used') && !r.log.some(x => x.startsWith('PRESS verify')), r.log.join(' | '));
});

// ---- Phase 5. What 7 of the 11 stopped Workday accounts showed after Create.
const twoStep = (made: string, after = `document.body.innerHTML = '<h1>Hello</h1><button>Sign out</button>'`) => // the same address, its Sign In once made
  template('n', createForm(`sessionStorage.made = 1; ${made}`)) + template('s', signInForm(after).replace('role="alert">', 'role="alert">__SAYS__'))
  + `<script>document.write(document.getElementById(sessionStorage.made ? 's' : 'n').innerHTML)</script>`;
cases('After Create: "activated" and a Sign In that says nothing each lead to one sign-in with the new password', async b => {
  for (const [name, says, event] of [['activated', 'Account Activated', 'event created'], ['nothing said', '', 'event needs_you']]) {
    const r = await run(b, {page: twoStep('location.reload()').replace('__SAYS__', says), done: /No supported application form/});
    assert.deepEqual(r.log, ['look', 'login create', 'intent', 'PRESS create', event, 'login signIn', 'PRESS signIn', 'event signed_in'], name);
    assert.deepEqual([r.of('event')[0].requestedAt, r.of('login')[1].existing], [CREATED, undefined], 'its own create, never "it already existed"');
  }
  const sent = await run(b, {page: twoStep('location.reload()').replace('__SAYS__', 'An email has been sent to you. Please verify your account.'), info: {gmail: false}, done: /emailed you/});
  assert.deepEqual(sent.log.slice(-1), ['event waiting_email'], 'a page that reloaded is read the same way (Uline)');
  const bad = await run(b, {page: twoStep('location.reload()', says('Wrong email or password.')).replace('__SAYS__', ''), done: /refused the login/});
  assert.equal(bad.log.filter(x => x === 'PRESS signIn').length, 1, 'refused: never a second try'); assert.equal(bad.of('event').at(-1).refused, true);
});
const emailForm = (next: string, more = '') => `<title>Sign in</title><h1>Sign in</h1><form onsubmit="event.preventDefault(); hit('next ' + document.getElementById('e').value); ${next}"><label for="e">Email</label><input id="e" type="email">${more}<button>Continue</button></form>`;
cases('Email first: the email, then the page after it is read afresh; an emailed code instead of a password is yours', async b => {
  const pw = `<h1>Sign in</h1><p>${LOGIN.email}</p><form onsubmit="event.preventDefault(); hit('signIn'); document.body.innerHTML = '<h1>Hello</h1><button>Log out</button>'"><label for="p">Password</label><input id="p" type="password"><button>Sign in</button></form>`;
  const r = await run(b, {page: emailForm(`location.href = '/password'`), pages: {'/password': pw}, info: {account: true}, done: /No supported application form/});
  assert.deepEqual(r.log, ['look', `PRESS next ${LOGIN.email}`, 'look', 'login signIn', 'PRESS signIn', 'event signed_in']);
  const other = await run(b, {page: emailForm(`location.href = '/password'`), pages: {'/password': pw.replace(LOGIN.email, 'someone@else.example')}, info: {account: true}, done: /No email or username box/});
  assert.ok(!other.log.includes('PRESS signIn')); assert.equal(other.typed, '');
  const code = await run(b, {page: emailForm(`location.href = '/code'`), pages: {'/code': codeForm('')}, info: {account: true}, replies: {code: {code: '482913', id: 'm9', subject: 'Your code'}}, done: /emailed code instead of a password/});
  assert.deepEqual([code.log, code.typed], [['look', `PRESS next ${LOGIN.email}`], ''], 'no email is read for it');
  const link = await run(b, {page: emailForm('', '<p>We will email you a sign-in link.</p>'), info: {account: true}, done: /emailed link or code/}); assert.deepEqual([link.log, link.typed], [['look'], '']);
  const again = await run(b, {page: emailForm(`location.reload()`), info: {account: true}, done: /asks for the email again/}); assert.equal(again.log.filter(x => x.startsWith('PRESS')).length, 1);
});
cases('Words that make pressing Create an agreement stop before any password is made', async b => {
  const r = await run(b, {page: createForm('', '<p>By creating an account, you agree to our Terms of Use.</p>'), done: /means agreeing/});
  assert.deepEqual([r.log, r.typed], [['look', 'event needs_you'], '']);
});
cases("The page's password limits go with the request for one; limits that don't add up stop first", async b => {
  const r = await run(b, {page: createForm(show('in'), '<p>8 to 12 characters, no special characters</p>') + template('in', '<h1>Hello</h1>'), replies: {login: {...LOGIN, password: 'Abcdefgh2345'}}, done: /No supported application form/});
  assert.deepEqual(r.of('login')[0].rules, {min: 8, max: 12, symbols: ''});
  const odd = await run(b, {page: createForm('', '<p>At least 12 characters. Maximum 10 characters.</p>'), done: /rules on careers\.acme\.test aren't clear/});
  assert.deepEqual([odd.log, odd.typed], [['look'], '']);
});
cases('A sign-in inside a frame: used there when it is on this site and the only one; never one from elsewhere, or one of two', async b => {
  const frame = '<iframe src="/frame" width="600" height="400"></iframe>', inside = signInForm(`document.body.innerHTML = '<h1>Hello</h1><button>Sign out</button>'`);
  const r = await run(b, {page: `<h1>Careers</h1>${frame}`, pages: {'/frame': inside}, info: {account: true}, done: /No supported application form/});
  assert.deepEqual(r.log, ['look', 'login signIn', 'PRESS signIn', 'event signed_in']); assert.equal(r.of('login')[0].url, `${SITE}/frame`);
  const two = await run(b, {page: frame + frame, pages: {'/frame': inside}, info: {account: true}, done: /in a frame Studio can’t tie/}); assert.deepEqual([two.log, two.typed], [[], '']);
  const away = await run(b, {page: '<h1>Careers</h1><iframe src="https://elsewhere.test/" width="600" height="400"></iframe>', elsewhere: signInForm(''), done: /in a frame Studio can’t tie/});
  assert.deepEqual([away.log, away.typed], [[], '']);
});

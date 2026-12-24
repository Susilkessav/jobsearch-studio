// Walls that are always the owner's (docs/UNIVERSAL-APPLYING.md 1.9): bot checks other than reCAPTCHA and hCaptcha, and
// codes that come by text message or an authenticator app. Studio only notices them and stops. One that shows nothing to
// solve isn't a stop, and emailed codes still work. Made-up pages; nothing is loaded from outside.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {chromium} from 'playwright';

const filler = readFileSync('extension/filler.js', 'utf8');
const FORM = '<form id="application-form"><label for="first_name">First Name</label><input id="first_name"><label for="last_name">Last Name</label><input id="last_name"><input type="file"></form>';
// Cloudflare draws its box inside a closed shadow root: only the element around it can be seen.
const closed = (id: string, height: number) => `<script>document.getElementById('${id}').attachShadow({mode: 'closed'}).innerHTML = '<iframe style="border:0;display:block;width:300px;height:${height}px"></iframe>'</script>`;
const turnstile = (height: number, token = '', attrs = '') => `<div class="cf-turnstile" ${attrs}><div id="ts"><input type="hidden" name="cf-turnstile-response" value="${token}"></div></div>${closed('ts', height)}`;
const frame = (src: string, style = 'width:300px;height:150px', title = '') => `<iframe src="${src}" title="${title}" style="${style}"></iframe>`;

test('Turnstile, Arkose, DataDome, PerimeterX and "verify you are human" pages are stops; ones with nothing to solve are not', async () => {
  const browser = await chromium.launch();
  try {
    const cases: [string, string, string][] = [
      ['Turnstile in a closed shadow root', FORM + turnstile(65), 'captcha'],
      ['Turnstile drawn straight into its own element', `${FORM}<div class="cf-turnstile" id="own"></div>${closed('own', 65)}`, 'captcha'],
      ['Turnstile drawn into any element (its answer box gives it away)', `${FORM}<section><div id="ts"><input type="hidden" name="cf-turnstile-response"></div></section>${closed('ts', 65)}`, 'captcha'],
      ['Turnstile iframe', FORM + frame('https://challenges.cloudflare.com/cdn-cgi/challenge-platform/x'), 'captcha'],
      ['invisible Turnstile', FORM + turnstile(0), 'application_form'],
      ['Turnstile already passed', FORM + turnstile(65, 'a-token'), 'application_form'],
      ['another check beside a passed Turnstile', `${FORM}<div>${frame('https://client-api.arkoselabs.com/x')}<input type="hidden" name="cf-turnstile-response" value="a-token"></div>`, 'captcha'],
      ['the page\'s own copy of the Turnstile answer, in its form', FORM.replace('<form id="application-form">', '<form id="application-form"><input type="hidden" name="cf-turnstile-response">'), 'application_form'],
      ['Arkose', FORM + frame('https://client-api.arkoselabs.com/v2/x/enforcement.html'), 'captcha'],
      ['FunCaptcha element', `${FORM}<div id="FunCaptcha" style="width:300px;height:200px">Puzzle</div>`, 'captcha'],
      ['Arkose waiting, hidden', `${FORM}<div style="opacity:0">${frame('https://client-api.arkoselabs.com/v2/x/enforcement.html')}</div>`, 'application_form'],
      ['Arkose waiting, no size', FORM + frame('https://client-api.arkoselabs.com/v2/x/enforcement.html', 'width:0;height:0;border:0'), 'application_form'],
      ['DataDome', frame('https://geo.captcha-delivery.com/captcha/?x=1', 'width:100%;height:400px'), 'captcha'],
      ['DataDome interstitial without an address', frame('about:blank', 'width:100%;height:400px', 'DataDome CAPTCHA'), 'captcha'],
      ['PerimeterX press and hold, over a form', `${FORM}<div id="px-captcha" style="width:300px;height:60px"></div>`, 'captcha'],
      ['press and hold, named by nothing but its words', '<h1>Before we continue…</h1><p>Press &amp; Hold to confirm you are a human (and not a bot).</p><button>Press and hold</button>', 'captcha'],
      ['a page that only asks', '<h1>careers.acme.test</h1><p>Verify you are human by completing the action below.</p>', 'captcha'],
      ['Cloudflare waiting page', '<title>Just a moment...</title><h1>careers.acme.test</h1><div>Please wait</div>', 'captcha'],
      ['Cloudflare challenge in a web component', `${FORM}<x-box id="box"></x-box><script>document.getElementById('box').attachShadow({mode: 'open'}).innerHTML = ${JSON.stringify(frame('https://challenges.cloudflare.com/x'))}</script>`, 'captcha'],
      // Said in a note beside a form, with nothing to solve: not a stop.
      ['a note under a form', `${FORM}<p>This site uses an invisible check to verify you are human.</p>`, 'application_form'],
      ['a note under a sign-in', '<form><label for="p">Password</label><input id="p" type="password"><button>Sign in</button></form><p>We check that you are human.</p>', 'sign_in_wall'],
      ['a job that talks about it', `<h1>Bot Detection Engineer</h1><p>${'You will build systems that verify you are human. '.repeat(60)}</p><a href="/apply">Apply</a>`, 'job_page'],
    ];
    for (const [name, html, want] of cases) {
      const page = await browser.newPage(); await page.route('**/*', r => r.abort());
      await page.setContent(`<!doctype html>${html}<script>window.touched = 0; for (const t of ['click', 'pointerdown', 'focusin', 'input']) addEventListener(t, () => touched++, true)</script>`);
      await page.addScriptTag({content: filler});
      // A run (and a page nothing was said about) also stops at one that's shown and already passed. Only a Fill you press goes on.
      if (name === 'Turnstile already passed') for (const pressed of [undefined, false, 'true']) {
        await page.evaluate(p => { (window as any).__studioPressed = p; }, pressed);
        assert.equal((await page.evaluate(() => (window as any).studioState())).state, 'captcha', `a run, or no word of a press (${pressed})`);
      }
      await page.evaluate(() => { (window as any).__studioPressed = true; });
      const got = await page.evaluate(() => (window as any).studioState());
      assert.equal(got.state, want, `${name}: got ${got.state} (${got.why})`);
      if (want === 'captcha') assert.equal((await page.evaluate(() => (window as any).studioAccount({login: {email: 'a@example.com', password: 'x'}, want: 'signIn'}))).status, 'captcha', name);
      assert.equal(await page.evaluate(() => (window as any).touched), 0, `${name}: only looked at`);
      await page.close();
    }
    // Inside a bot check's own frame, only the page around it can tell whether it shows: that frame never reports one.
    const page = await browser.newPage();
    await page.route('**/*', r => r.fulfill({contentType: 'text/html', body: r.request().url().includes('arkoselabs') ? frame('https://game.funcaptcha.com/x') : `${FORM}<div style="visibility:hidden">${frame('https://client-api.arkoselabs.com/x')}</div>`}));
    await page.goto('https://careers.acme.test/');
    for (const f of page.frames()) { await f.addScriptTag({content: filler}); assert.notEqual((await f.evaluate(() => (window as any).studioState())).state, 'captcha', f.url()); }
  } finally { await browser.close(); }
});

const code = (words: string, label = 'Verification code', more = '') => `<form><h1>Check it's you</h1><p>${words}</p>${more}<label for="c">${label}</label><input id="c"><button>Verify</button></form>`;
const split = (words: string) => `<form id="application-form"><label for="first_name">First Name</label><input id="first_name"><label for="last_name">Last Name</label><input id="last_name">
  <label for="phone">Phone</label><input id="phone" type="tel"><label><input type="checkbox"> You may send me a text message</label><input type="file">
  <fieldset><legend>${words}</legend>${Array.from({length: 8}, (_, i) => `<input id="security-input-${i}" maxlength="1">`).join('')}</fieldset></form>`;
test('A code from a text message or an authenticator app is never entered; an emailed one is', async () => {
  const browser = await chromium.launch();
  try {
    const cases: [string, string, boolean][] = [
      ['text message', code('We sent a text message with a 6-digit code.'), true],
      ['texted', code('Enter the code we texted to you.'), true],
      ['SMS in the label only', code('Enter it below.', 'SMS verification code'), true],
      ['phone ending in', code('Enter the code sent to the phone number ending in 1234.'), true],
      ['number ending in', code('We sent a code to the number ending in 34.'), true],
      ['a covered phone number', code('We sent a code to (•••) •••-1234.'), true],
      ['mobile', code('A code was sent to your mobile.'), true],
      ['authenticator', code('Open your authenticator app and enter the code it shows.'), true],
      ['2FA app', code('Enter the code from your 2FA app.'), true],
      ['authentication app', code('Enter the code from your authentication application.'), true],
      ['Duo', code('Enter the passcode from Duo Mobile.'), true],
      ['two-factor, no word on where it comes from', code('Two-factor authentication: enter your code.'), true],
      ['a backup code', code('Or enter one of your backup codes.'), true],
      ['both, email first', code('We emailed you a code. You can get it by text message instead.'), true],
      ['both, as choices', code('Where should we send your code?', 'Code', '<label><input type="radio" name="w" checked> Email</label><label><input type="radio" name="w"> Text message (SMS)</label>'), true],
      ['a phone box beside it', code('Confirm your number.', 'Code', '<label for="t">We will text this mobile number</label><input id="t" type="tel">'), true],
      ['on an application, its own words', split('Enter the code we sent by SMS'), true],
      ['described elsewhere', '<p id="d">Sent by SMS</p><main><form><label for="c">Verification code</label><input id="c" aria-describedby="d"></form></main>' + '<p>About this role. </p>'.repeat(200), true],
      ['email', code('We sent a 6-digit code to a***@example.com.'), false],
      ['email with digits in it', code('We sent a code to a***42@example.com.'), false],
      ['two-step by email', code('Two-step verification: we emailed you a code.'), false],
      ['no word on where', code('Enter the code.'), false],
      ['Greenhouse: an application that also has a phone box and a text-message box', split('We sent a code to a***@example.com'), false],
      ['a long page about phones around an email code', `<p>${'You will build our SMS and authenticator app products. '.repeat(60)}</p><section>${code('We emailed you a code.')}</section>`, false],
    ];
    for (const [name, html, refused] of cases) {
      const page = await browser.newPage(); await page.setContent(`<!doctype html>${html}`); await page.addScriptTag({content: filler});
      const look = await page.evaluate(() => (window as any).studioCode());
      assert.equal(look.found, true, name); assert.equal(!!look.notEmail, refused, `${name}: ${look.notEmail || 'taken as an emailed code'}`);
      const r = await page.evaluate(n => (window as any).studioCode({code: n}), look.length === 8 ? 'Xy7kPq2m' : '482913');
      assert.equal(r.status, refused ? 'error' : 'filled', name);
      const typed = await page.evaluate(() => [...document.querySelectorAll<HTMLInputElement>('#c, [id^=security]')].map(i => i.value).join(''));
      assert.equal(typed === '', refused, `${name}: "${typed}" in the box`);
      if (refused) { assert.equal(r.entered, false, name); assert.match(r.note, /yours/); }
      await page.close();
    }
    // After a sign-in the site asks for one: its own result, so no email is read for it.
    const page = await browser.newPage();
    await page.route('**/*', r => r.fulfill({contentType: 'text/html', body: `<form onsubmit="event.preventDefault(); document.body.innerHTML = document.querySelector('template').innerHTML"><label for="e">Email</label><input id="e">
      <label for="p">Password</label><input id="p" type="password"><button>Sign in</button></form><template>${code('We texted you a code.')}</template>`}));
    await page.goto('https://careers.acme.test/'); await page.addScriptTag({content: filler});
    const r = await page.evaluate(() => (window as any).studioAccount({login: {email: 'ada@example.com', password: 'x'}, want: 'signIn'}));
    assert.deepEqual([r.status, r.did], ['phone_code', 'signIn']); assert.match(r.note, /text message/);
    assert.match((await page.evaluate(() => (window as any).studioAccount({}))).notEmail, /text message/);
  } finally { await browser.close(); }
});

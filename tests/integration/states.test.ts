// Page states (extension/filler.js studioState): one table, first match wins, checked against saved real pages and the
// traps that broke detection before. The server's receipt check uses the same confirmation wording.
import test from 'node:test';
import assert from 'node:assert/strict';
import {recorded} from './recorded.ts';
import {readFileSync} from 'node:fs';
import {chromium} from 'playwright';
import {CONFIRMATION} from '../../apps/server/src/tracking.ts';

const filler = readFileSync('extension/filler.js', 'utf8');

test('the side panel and the server read confirmations with the same wording', async () => {
  const browser = await chromium.launch();
  try { const p = await browser.newPage(); await p.addScriptTag({content: filler}); assert.equal(await p.evaluate(() => (window as any).studioState.confirmation), CONFIRMATION.source); }
  finally { await browser.close(); }
});

test('page states on saved real pages: Greenhouse form, Kula form, Workday sign-in, Workday application', recorded('tests/fixtures/greenhouse-flexport.har', 'tests/fixtures/kula-aifund-apply.har'), async () => {
  const browser = await chromium.launch();
  try {
    const state = async (p: any) => { await p.addScriptTag({content: filler}); return (await p.evaluate(() => (window as any).studioState())).state; };
    let ctx = await browser.newContext(); await ctx.routeFromHAR('tests/fixtures/greenhouse-flexport.har', {notFound: 'abort'});
    let p = await ctx.newPage(); await p.goto(GH); await p.waitForSelector('#application-form #first_name');
    assert.equal(await state(p), 'application_form', 'Greenhouse (Flexport) application');
    ctx = await browser.newContext(); await ctx.routeFromHAR('tests/fixtures/kula-aifund-apply.har', {notFound: 'abort'}); await ctx.route('**/api/internal/**', r => r.fulfill({contentType: 'application/json', body: '[]'}));
    p = await ctx.newPage(); await p.goto('https://careers.kula.ai/aifund/65073-ai-engineer/apply/'); await p.waitForSelector('form'); await p.waitForTimeout(800);
    assert.equal(await state(p), 'application_form', 'Kula (AI Fund) application');
    const WD = 'https://acme.wd1.myworkdayjobs.com/en-US/External/job/Boston/SRE_JR1/apply/applyManually';
    ctx = await browser.newContext(); await ctx.route('https://acme.wd1.myworkdayjobs.com/**', r => r.fulfill({contentType: 'text/html', body: readFileSync('tests/fixtures/workday-signin.html', 'utf8')}));
    p = await ctx.newPage(); await p.goto(WD); assert.equal(await state(p), 'sign_in_wall', 'Workday sign-in chooser');
    ctx = await browser.newContext(); await ctx.route('https://acme.wd1.myworkdayjobs.com/**', r => r.fulfill({contentType: 'text/html', body: readFileSync('tests/fixtures/workday-apply-stand-in.html', 'utf8')}));
    p = await ctx.newPage(); await p.goto(WD); assert.equal(await state(p), 'application_form', 'Workday application (stand-in)');
  } finally { await browser.close(); }
});
const GH = 'https://job-boards.greenhouse.io/flexport/jobs/8009198';

test('page states: the traps', async () => {
  const browser = await chromium.launch();
  try {
    const cases: [string, string, string][] = [
      // one employer's real thank-you page: the phrase inside a longer sentence (the receipt this used to miss).
      ['Smartsheet confirmation', '<h1>Thank you for your interest in Smartsheet! Your application has been received.</h1>', 'confirmation'],
      ['Greenhouse confirmation', '<h1>Thank you for applying.</h1><p>Your application has been submitted.</p>', 'confirmation'],
      // A job description ending "Thank you for applying!" with Apply still offered is the job page, not a receipt.
      ['JD ending in thanks', '<h1>Software Engineer</h1><p>We value diversity. Thank you for applying!</p><a href="/apply">Apply</a>', 'job_page'],
      // Greenhouse puts the description and the form on one page; the closing line is not a receipt.
      ['JD + form on one page', '<p>Thank you for applying!</p><form id="application-form"><label for="first_name">First Name</label><input id="first_name"><label for="last_name">Last Name</label><input id="last_name"><input type="file"></form>', 'application_form'],
      // Greenhouse's security code step sits inside the still-present application form: the code step wins.
      ['Greenhouse code step', `<form id="application-form"><label for="first_name">First Name</label><input id="first_name"><label for="last_name">Last Name</label><input id="last_name"><input type="file"><fieldset>${Array.from({length: 8}, (_, i) => `<input id="security-input-${i}" maxlength="1">`).join('')}</fieldset></form>`, 'code_step'],
      // Greenhouse loads invisible reCAPTCHA on every form: only its badge shows, nothing to solve (Bertram).
      ['invisible reCAPTCHA badge on a form', '<form id="application-form"><label for="first_name">First Name</label><input id="first_name"><label for="last_name">Last Name</label><input id="last_name"><input type="file"></form><div class="grecaptcha-badge" style="width:256px;height:60px;position:fixed;bottom:14px;right:0"><div class="grecaptcha-logo"><iframe title="reCAPTCHA" src="https://www.google.com/recaptcha/enterprise/anchor?ar=1&k=x&co=y&size=invisible" width="256" height="60"></iframe></div></div>', 'application_form'],
      ['reCAPTCHA checkbox over a form', '<form id="application-form"><label for="first_name">First Name</label><input id="first_name"><label for="last_name">Last Name</label><input id="last_name"><input type="file"></form><div class="g-recaptcha"><iframe title="reCAPTCHA" src="https://www.google.com/recaptcha/api2/anchor?ar=1&k=x&size=normal" width="304" height="78"></iframe></div>', 'captcha'],
      ['reCAPTCHA challenge popup', '<form id="application-form"><label for="first_name">First Name</label><input id="first_name"><label for="last_name">Last Name</label><input id="last_name"><input type="file"></form><div style="position:absolute;top:10px"><iframe title="recaptcha challenge expires in two minutes" src="https://www.google.com/recaptcha/api2/bframe?hl=en&k=x" width="400" height="580"></iframe></div>', 'captcha'],
      ['closed job', '<h1>Data Engineer</h1><p>This position is no longer accepting applications.</p>', 'closed'],
      ['closed, Greenhouse wording', '<p>The job you are looking for is no longer open.</p>', 'closed'],
      ['generic sign-in', '<form><label for="e">Email</label><input id="e" type="email"><label for="p">Password</label><input id="p" type="password"><button>Sign in</button></form>', 'sign_in_wall'],
      ['a newsletter box is not an application', '<form><label for="n">Email</label><input id="n" type="email"><button>Subscribe</button></form>', 'unknown'],
    ];
    for (const [name, html, want] of cases) {
      const p = await browser.newPage(); await p.route(/google\.com|hcaptcha\.com/, r => r.abort()); await p.setContent(html); await p.addScriptTag({content: filler});
      const got = await p.evaluate(() => (window as any).studioState());
      assert.equal(got.state, want, `${name}: got ${got.state} (${got.why})`); await p.close();
    }
  } finally { await browser.close(); }
});

// The press guard: every click in extension/filler.js goes through studioPress, and a press that could submit, send or
// finish something is refused, returned as a result the side panel shows, and never reaches the page.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {chromium} from 'playwright';

const filler = readFileSync('extension/filler.js', 'utf8');

test('no raw clicks: every press in the filler goes through the guard', () => {
  const raw = filler.split('\n').filter(l => /\.click\(\)|dispatchEvent\(new MouseEvent|requestSubmit|\.submit\(\)/.test(l) && !/studioPress|\(target \|\| el\)\.(click\(\)|dispatchEvent\(new MouseEvent\('mousedown')/.test(l));
  assert.deepEqual(raw, [], 'a click outside studioPress');
});

test('guard: submit-like buttons are refused for every purpose; Workday buttons only on Workday sign-in pages; refusals come back as results', async () => {
  const browser = await chromium.launch();
  try {
    const at = async (url: string, html: string) => {
      const p = await browser.newPage(); await p.route(url.replace(/\/[^/]*$/, '/**'), r => r.fulfill({contentType: 'text/html', body: '<!doctype html><title>x</title>'}));
      await p.goto(url); await p.setContent(`${html}<script>window.hits = []; document.addEventListener('click', e => window.hits.push(e.target.id), true); document.addEventListener('submit', e => { window.hits.push('FORM SUBMITTED'); e.preventDefault(); }, true);</script>`);
      await p.addScriptTag({content: filler}); return p;
    };
    const press = (p: any, id: string, purpose: string) => p.evaluate(([id, purpose]: string[]) => { try { (window as any).__press(document.getElementById(id), purpose); return 'pressed'; } catch (e: any) { return e.constructor.name + ': ' + e.message; } }, [id, purpose]);
    // The guard is private to the filler; tests reach it the way the filler does, by re-exposing it for this page only.
    const expose = (p: any) => p.addScriptTag({content: filler.replace("const studioVisible = el => {", "globalThis.__press = studioPress;\nconst studioVisible = el => {")});

    const gh = await at('https://job-boards.greenhouse.io/acme/jobs/1', `<form id="application-form">
      <div role="listbox"><div role="option" id="opt">Complete</div><button type="submit" id="fakeopt">Submit application</button></div>
      <button type="button" id="add">Add another</button><button id="addsubmit">Add another and submit</button>
      <button id="defaultadd">Add another</button><input type="image" id="imageadd" alt="Add another" value="Add another"><button type="submit" id="submit">Submit application</button><button type="button" id="send">Send</button><a href="#" id="finish">Finish</a></form>`);
    await expose(gh);
    assert.equal(await press(gh, 'opt', 'option'), 'pressed', 'an option named "Complete" is a choice, not a submit');
    assert.match(await press(gh, 'fakeopt', 'option'), /^StudioRefused: Refused to press "Submit application"/);
    assert.equal(await press(gh, 'add', 'add'), 'pressed');
    assert.match(await press(gh, 'addsubmit', 'add'), /StudioRefused/);
    assert.match(await press(gh, 'defaultadd', 'add'), /StudioRefused/, 'an omitted type defaults to submitting the form');
    for (const id of ['submit', 'send', 'finish', 'imageadd']) for (const purpose of ['option', 'add', 'account', 'start']) assert.match(await press(gh, id, purpose), /StudioRefused/, `${id} as ${purpose}`);
    assert.match(await press(gh, 'add', 'nonsense'), /unknown purpose/);
    assert.deepEqual(await gh.evaluate(() => (window as any).hits), ['opt', 'add'], 'only the allowed presses reached the page; nothing submitted');

    // Workday: reviewed ids on the sign-in panel only; never inside the application itself; never off Workday.
    const wdHtml = `<div data-automation-id="signInContent"><button data-automation-id="signInSubmitButton" id="signin">Sign In</button><button id="verify">Verify</button><button id="other">Delete my account</button></div>
      <div data-automation-id="applyFlowPage"><button data-automation-id="signInSubmitButton" id="inflow">Sign In</button><button id="flowsubmit">Submit</button></div>`;
    const wd = await at('https://acme.wd1.myworkdayjobs.com/en-US/External/apply', wdHtml); await expose(wd);
    assert.equal(await press(wd, 'signin', 'account'), 'pressed');
    assert.equal(await press(wd, 'verify', 'account'), 'pressed', 'a Verify step inside the sign-in panel');
    assert.match(await press(wd, 'other', 'account'), /not one of the reviewed Workday buttons/);
    assert.match(await press(wd, 'inflow', 'account'), /on the application itself/);
    // Workday nests the sign-in box inside the application page (one employer, live): there the account buttons are allowed.
    const nested = await at('https://cisco.wd5.myworkdayjobs.com/en-US/Cisco_Careers/job/X/Y_1/apply/applyManually', `<div data-automation-id="applyFlowPage"><div data-automation-id="signInContent"><button data-automation-id="createAccountSubmitButton" id="create">Create Account</button></div><button id="next">Submit</button></div>`); await expose(nested);
    assert.equal(await press(nested, 'create', 'account'), 'pressed');
    assert.match(await press(nested, 'next', 'account'), /on the application itself/);
    assert.match(await press(wd, 'flowsubmit', 'account'), /on the application itself/);
    const off = await at('https://careers.acme.com/apply', wdHtml); await expose(off);
    assert.match(await press(off, 'signin', 'account'), /only pressed on Workday/);

    const lookalike = await at('https://evilmyworkdayjobs.com/apply', wdHtml); await expose(lookalike);
    assert.match(await press(lookalike, 'signin', 'account'), /only pressed on Workday/);

    // A refusal inside a public entry point comes back as a result: Greenhouse's code step has "Submit application"
    // next to the code box, and the Workday account driver must not press it.
    const code = await at('https://job-boards.greenhouse.io/acme/jobs/1', `<form id="application-form"><label for="c">Verification code</label><input id="c" autocomplete="one-time-code"><button type="submit" id="submit">Submit application</button></form>`);
    const r = await code.evaluate(() => (window as any).studioAccount({code: '482913'}));
    assert.equal(r.refused, true); assert.equal(r.status, 'error'); assert.match(r.note, /Refused to press "Submit application"/);
    assert.deepEqual(await code.evaluate(() => (window as any).hits), [], 'nothing pressed');

    // A loop: over 400 presses in a minute stops.
    const loop = await at('https://job-boards.greenhouse.io/acme/jobs/1', '<div role="listbox"><div role="option" id="o">A</div></div>'); await expose(loop);
    assert.match(await loop.evaluate(() => { try { for (let i = 0; i < 500; i++) (window as any).__press(document.getElementById('o'), 'option'); return 'no stop'; } catch (e: any) { return e.message; } }), /over 400 presses in a minute/);
  } finally { await browser.close(); }
});

test('Submit: refused to every ordinary press; only studioSubmit with a grant presses the form\'s own Submit, once', async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.route('https://job-boards.greenhouse.io/acme/jobs/9', r => r.fulfill({contentType: 'text/html', body: `<form id="application-form"><label for="first_name">First Name</label><input id="first_name"><label for="last_name">Last Name</label><input id="last_name"><label for="email">Email</label><input id="email"><button type="submit" id="go">Submit application</button></form><script>window.n=0;document.querySelector('form').addEventListener('submit',e=>{e.preventDefault();window.n++;});</script>`}));
    await page.goto('https://job-boards.greenhouse.io/acme/jobs/9'); await page.addScriptTag({content: filler});
    const r = await page.evaluate(() => { const k = (window as any).studioKit, b = document.getElementById('go'), out: string[] = [];
      for (const p of ['submit', 'option', 'add', 'account']) { try { k.press(b, p); out.push(p + ':pressed'); } catch (e) { out.push(p + ':refused'); } } return out; });
    assert.deepEqual(r, ['submit:refused', 'option:refused', 'add:refused', 'account:refused']);
    assert.deepEqual(await page.evaluate(() => (window as any).studioSubmit({})), {ok: false, pressed: false, error: 'no grant'});
    assert.equal(await page.evaluate(() => (window as any).n), 0);
    assert.deepEqual(await page.evaluate(() => (window as any).studioSubmit({grant: 'G'})), {ok: true, pressed: true});
    assert.equal(await page.evaluate(() => (window as any).n), 1);
    assert.equal(await page.evaluate(() => { try { (window as any).studioKit.press(document.getElementById('go'), 'submit'); return 'pressed'; } catch { return 'refused'; } }), 'refused', 'the permission lasts one press');
  } finally { await browser.close(); }
});

// a button with no type attribute is a "submit" button to the browser, so the bin beside the attached resume
// (before Submit on the page) was taken for Submit. In a real <form> the guard let that press through too.
test('Submit: never a button that only defaults to type submit (Delete file), and none when no button says Submit', async () => {
  const browser = await chromium.launch();
  try {
    const fields = '<label for="first_name">First Name</label><input id="first_name"><label for="last_name">Last Name</label><input id="last_name"><label for="email">Email</label><input id="email"><button id="del" aria-label="Delete file">x</button>';
    for (const [name, last, want] of [['with a Submit', '<button type="submit" id="go" aria-label="Submit application">Submit\n application</button>', ['go']],
      ['with none', '<button type="submit" id="next">Continue</button>', []]] as const) {
      const page = await browser.newPage(); await page.route('https://job-boards.greenhouse.io/acme/jobs/9', r => r.fulfill({contentType: 'text/html', body: `<form id="application-form">${fields}${last}</form>`}));
      await page.goto('https://job-boards.greenhouse.io/acme/jobs/9');
      await page.evaluate(() => { (window as any).hits = []; document.addEventListener('click', e => { (window as any).hits.push((e.target as Element).id); e.preventDefault(); }, true); });
      await page.addScriptTag({content: filler});
      const r: any = await page.evaluate(() => (window as any).studioSubmit({grant: 'G'}));
      assert.deepEqual(await page.evaluate(() => (window as any).hits), want, name);
      assert.equal(r.ok, want.length > 0, name);
      // The guard on its own, with Submit allowed: still never the bin, whatever chose it.
      assert.match(await page.evaluate(() => { (window as any).__studioSubmitOk = true; try { (window as any).studioKit.press(document.getElementById('del'), 'submit'); return 'pressed'; } catch (e: any) { return e.message; } }), /not the application form's Submit button/, name);
      await page.close();
    }
  } finally { await browser.close(); }
});

test("Save and Continue: refused to ordinary presses and off Workday; studioWorkdayNext presses it once", async () => {
  const browser = await chromium.launch();
  try {
    for (const [url, expect] of [['https://acme.wd1.myworkdayjobs.com/x', {ok: true}], ['https://evilmyworkdayjobs.com/x', 'refused']] as const) {
      const page = await browser.newPage();
      await page.route(url, r => r.fulfill({contentType: 'text/html', body: `<div data-automation-id="applyFlowPage"><button type="button" data-automation-id="bottom-navigation-next-button" id="n">Save and Continue</button></div><script>window.c=0;document.getElementById('n').onclick=()=>window.c++;</script>`}));
      await page.goto(url); await page.addScriptTag({content: filler});
      assert.equal(await page.evaluate(() => { try { (window as any).studioKit.press(document.getElementById('n'), 'next'); return 'pressed'; } catch { return 'refused'; } }), 'refused', 'not without studioWorkdayNext');
      const r = await page.evaluate(() => (window as any).studioWorkdayNext());
      if (expect === 'refused') assert.equal(r.refused, true, JSON.stringify(r)); else assert.deepEqual(r, expect);
      assert.equal(await page.evaluate(() => (window as any).c), expect === 'refused' ? 0 : 1);
      await page.close();
    }
  } finally { await browser.close(); }
});

// Universal filling, step 3 (first rules, from saved public forms): a label that is only an instruction ("Please
// check all that apply:") takes the nearest heading above as its question (Lever's card title), and a required mark at
// the start ("*What are your compensation expectations", Workable) is dropped like one at the end.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {chromium} from 'playwright';

const PAGE = `<!doctype html><form id="application-form">
<div><h4>How did you hear about us?</h4><fieldset><legend>Please check all that apply:</legend>
  <label><input type="checkbox" name="heard" value="LinkedIn">LinkedIn</label><label><input type="checkbox" name="heard" value="Friend">Friend</label></fieldset></div>
<div><h3>Your notice period</h3><label for="n">Please specify</label><input id="n" name="notice"></div>
<label for="c">*What are your compensation expectations?</label><input id="c" name="comp">
<label for="w">Why Acme? Please explain</label><textarea id="w" name="why"></textarea>
<label for="e">Email</label><input id="e" name="email" type="email"></form>`;

test('instruction-only labels take the heading above; a leading required mark is dropped', async () => {
  const browser = await chromium.launch();
  try {
    const p = await browser.newPage(); await p.setContent(PAGE); await p.addScriptTag({content: readFileSync('extension/filler.js', 'utf8')});
    const labels = (await p.evaluate(() => (window as any).studioScan())).fields.map((f: any) => f.label);
    assert.ok(labels.includes('How did you hear about us?'), labels.join(' | '));
    assert.ok(labels.includes('Your notice period'));
    assert.ok(labels.includes('What are your compensation expectations?'));
    assert.ok(labels.includes('Why Acme? Please explain'), 'a real question that ends in an instruction keeps its own words');
    assert.ok(labels.includes('Email'));
  } finally { await browser.close(); }
});

// Step 3: one reader for every site, in a screen reader's order. None of these rules know the site (a host Studio has
// never seen); before that the fieldset and wrapper cases worked only on Workday and Kula.
const ANY_SITE = `<!doctype html><form>
<span id="q1" hidden>Years of Python experience</span><input id="a" aria-labelledby="q1">
<fieldset><legend>Preferred start date</legend><input id="b" aria-label="Select One Required"></fieldset>
<div class="row"><div class="title">Current employer</div><div><input id="c"></div></div>
<input id="d" title="Expected graduation year">
<label for="e">First name</label><input id="e" name="first" aria-labelledby="e-help"><span id="e-help">Legal first name</span>
<label for="f">Email</label><input id="f" type="email"></form>`;

test('any site: labelledby (even hidden), group legend, unlinked label above, title; vague names skipped', async () => {
  const browser = await chromium.launch();
  try {
    const p = await browser.newPage(); await p.setContent(ANY_SITE); await p.addScriptTag({content: readFileSync('extension/filler.js', 'utf8')});
    const by = Object.fromEntries((await p.evaluate(() => (window as any).studioScan())).fields.map((f: any) => [f.id, f.label]));
    assert.equal(by.a, 'Years of Python experience');
    assert.equal(by.b, 'Preferred start date', '"Select One Required" is a placeholder, the legend is the question');
    assert.equal(by.c, 'Current employer');
    assert.equal(by.d, 'Expected graduation year');
    assert.equal(by.e, 'Legal first name', 'aria-labelledby comes first, as a screen reader reads it');
    assert.equal(by.f, 'Email');
  } finally { await browser.close(); }
});

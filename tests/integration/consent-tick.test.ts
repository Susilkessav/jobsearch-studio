// Consent boxes: Fill ticks a required consent or acknowledgement (how your data and the
// application are handled, a privacy notice, certifying it's true) and names it, so What will be sent shows it under
// "Consent boxes ticked". It never ticks one that states a fact about you, arbitration, fees or text messages, nor an
// optional one, and the page scan reads a ticked box as "Ticked" so it no longer counts as required and open.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {chromium} from 'playwright';

const PAGE = `<!doctype html><form>
<label for="fn">First name</label><input id="fn" required>
<input type="checkbox" id="data" required><label for="data">By checking this box, I consent to Acme collecting, storing, and processing my data</label>
<input type="checkbox" id="cert" required><label for="cert">I certify that the information provided is true and complete *</label>
<input type="checkbox" id="auth" required><label for="auth">I confirm I am authorized to work in the United States</label>
<input type="checkbox" id="sms" required><label for="sms">I agree to receive text messages about my application</label>
<input type="checkbox" id="arb" required><label for="arb">I agree to the arbitration agreement</label>
<input type="checkbox" id="news"><label for="news">I agree to receive the newsletter</label>
<input type="checkbox" id="opt"><label for="opt">I acknowledge the privacy notice</label>
<button type="submit">Submit application</button>
</form><script>document.querySelector('form').addEventListener('submit', e => { e.preventDefault(); window.submitted = true; });</script>`;

test('required consent boxes are ticked and named; facts, arbitration, texts and optional ones are not', async () => {
  const browser = await chromium.launch();
  try {
    const p = await browser.newPage(); await p.setContent(PAGE); await p.addScriptTag({content: readFileSync('extension/filler.js', 'utf8')});
    const r = await p.evaluate(() => (window as any).studioFill({answers: {}, values: {}, settleMs: 0}));
    const checked = await p.evaluate(() => Object.fromEntries([...document.querySelectorAll('input[type=checkbox]')].map(i => [i.id, (i as HTMLInputElement).checked])));
    assert.deepEqual(checked, {data: true, cert: true, auth: false, sms: false, arb: false, news: false, opt: false});
    const named = r.fields.filter((f: any) => f.consent).map((f: any) => f.value);
    assert.deepEqual(named, ['Ticked by Studio (consent)', 'Ticked by Studio (consent)']);
    assert.equal(await p.evaluate(() => (window as any).submitted), undefined, 'nothing submitted');
    // The scan (what the readiness check and What will be sent read) sees the ticked boxes as answered.
    const scan = await p.evaluate(() => (window as any).studioScan());
    const value = (id: string) => scan.fields.find((f: any) => f.id === id)?.value;
    assert.equal(value('data'), 'Ticked'); assert.equal(value('cert'), 'Ticked'); assert.equal(value('auth'), '');
  } finally { await browser.close(); }
});

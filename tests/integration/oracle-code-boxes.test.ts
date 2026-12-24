import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {chromium} from 'playwright';

// Oracle layout saved six pin-code inputs without maxlength. Its input handler
// trims to one digit and focuses the next segment. Synthetic code; no live page or mail.
test('Oracle code boxes without maxlength receive one digit each and never press Verify', async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.setContent(`<h1>Confirm Your Identity</h1><p>The verification code was sent to your email address.</p>
      <fieldset class="pin-code-fieldset"><div class="pin-code-input">${Array.from({length:6}, (_,i) => `
        <div class="pin-code-input__segment"><input id="pin-code-${i+1}" class="input-row__control pin-code-input__input"
          type="text" inputmode="numeric" autocomplete="off" aria-label="Enter verification code digit ${i+1} of six."></div>`).join('')}
      </div></fieldset><button id="verify" type="button">VERIFY</button>
      <script>
        window.verified = 0; window.sawWholeCode = false;
        document.getElementById('verify').onclick = () => window.verified++;
        document.querySelectorAll('.pin-code-input__input').forEach((el, i, boxes) => {
          el.addEventListener('input', () => {
            if (el.value.length > 1) window.sawWholeCode = true;
            el.value = el.value.replace(/[^0-9]/g, '').slice(0, 1);
            if (el.value && boxes[i+1]) boxes[i+1].focus();
          });
        });
      </script>`);
    await page.addScriptTag({content:readFileSync('extension/filler.js','utf8')});
    assert.deepEqual(await page.evaluate(() => (window as any).studioCode()), {found:true, kind:'split', length:6});
    const wrong: any = await page.evaluate(() => (window as any).studioCode({code:'4829'}));
    assert.equal(wrong.entered, false);
    assert.equal(await page.locator('#pin-code-1').inputValue(), '', 'wrong length types nothing');
    assert.deepEqual(await page.evaluate(() => (window as any).studioCode({code:'482913'})), {status:'filled', length:6});
    assert.deepEqual(await page.locator('.pin-code-input__input').evaluateAll(els => els.map(el => (el as HTMLInputElement).value)),
      ['4','8','2','9','1','3']);
    assert.equal(await page.evaluate(() => (window as any).sawWholeCode), false, 'never paste the entire code into one segment');
    assert.equal(await page.evaluate(() => (window as any).verified), 0, 'Verify stays with the owner');
  } finally {await browser.close();}
});

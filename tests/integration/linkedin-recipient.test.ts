import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {chromium, type Page} from 'playwright';

async function fixture(page: Page, content: string, url = 'https://www.linkedin.com/search/results/people/') {
  await page.route('https://www.linkedin.com/**', r => r.fulfill({contentType: 'text/html', body: `${content}
    <script>
      window.requests = []; window.prompts = 0;
      window.prompt = () => { window.prompts++; return 'Alex Example'; };
      window.chrome = {runtime: {id:'fixture', onMessage:{addListener: fn => window.shortcut = fn},
        sendMessage: async r => {
          if (r.studioLinkedInJob) return {};
          window.requests.push(r);
          if (window.delay) await new Promise(resolve => window.finish = resolve);
          return {jobId:'j', company:'Example', kind:'engineer', label:'Engineer', first:r.body.name.split(' ')[0],
            text:'Hi '+r.body.name.split(' ')[0]+', could you refer me for this role?'};
        }}};
    </script>`}));
  await page.goto(url);
  for (const file of ['job-picker.js', 'linkedin.js']) await page.addScriptTag({content:readFileSync(`extension/${file}`, 'utf8')});
}

test('recipient reader sees visible shadow headers and the actual Connect click through a shadow boundary', async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await fixture(page, `<section role="dialog"><h2 hidden>Wrong Person</h2><person-header></person-header>
      <textarea aria-label="Message"></textarea></section>
      <script>document.querySelector('person-header').attachShadow({mode:'open'}).innerHTML =
        '<a href="/in/jordan"><h2>Jordan Example</h2></a><div class="artdeco-entity-lockup__subtitle">Engineer at Example</div>';</script>`);
    await page.getByRole('button', {name:'✦ Studio draft'}).click();
    assert.equal(await page.locator('textarea').inputValue(), 'Hi Jordan, could you refer me for this role?');
    assert.equal(await page.evaluate('window.prompts'), 0);
    assert.equal(await page.evaluate('window.requests[0].body.headline'), 'Engineer at Example');

    await fixture(page, `<people-card></people-card><section role="dialog"><h2>Add a note to your invitation</h2>
      <textarea aria-label="Note"></textarea></section><script>
      document.querySelector('people-card').attachShadow({mode:'open'}).innerHTML =
        '<a href="/in/sal">Sal Gutierrez</a><p>Engineer at Example</p><button aria-label="Invite Sal Gutierrez to connect"><span>Connect</span></button>';
      </script>`);
    await page.getByRole('button', {name:'Invite Sal Gutierrez to connect'}).click();
    await page.getByRole('button', {name:'✦ Studio draft'}).click();
    assert.equal(await page.evaluate('window.requests[0].body.name'), 'Sal Gutierrez');
    assert.equal(await page.evaluate('window.requests[0].body.profileUrl'), 'https://www.linkedin.com/in/sal');
    assert.equal(await page.evaluate('window.requests[0].body.headline'), 'Engineer at Example');
    assert.equal(await page.evaluate('window.prompts'), 0);
    await page.evaluate(`history.pushState({}, '', '/in/jordan');
      const main = document.createElement('main'); document.body.prepend(main);
      main.attachShadow({mode:'open'}).innerHTML = '<h1>Jordan Example</h1><p class="text-body-medium">Engineer at Example</p>'`);
    await page.getByRole('button', {name:'✦ Studio draft'}).click();
    assert.equal(await page.evaluate('window.requests[1].body.name'), 'Jordan Example');
    assert.equal(await page.evaluate('window.requests[1].body.profileUrl'), 'https://www.linkedin.com/in/jordan');
  } finally { await browser.close(); }
});

test('a manually entered name reaches the first request and is reused only in that page and dialog', async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await fixture(page, '<section role="dialog"><h2>Add a note to your invitation</h2><textarea aria-label="Note"></textarea></section>');
    await page.getByRole('button', {name:'✦ Studio draft'}).click();
    assert.equal(await page.evaluate('window.requests[0].body.name'), 'Alex Example');
    await page.getByText('personalise', {exact:true}).click();
    await page.getByText('personalise', {exact:true}).waitFor();
    assert.equal(await page.evaluate('window.prompts'), 1);
    assert.deepEqual(await page.evaluate('window.requests.map(r => r.body.name)'), ['Alex Example', 'Alex Example']);
    await page.evaluate('history.pushState({}, "", "/search/results/people/?company=Different")');
    await page.getByRole('button', {name:'✦ Studio draft'}).click();
    assert.equal(await page.evaluate('window.prompts'), 2, 'a different page must not inherit the entered name');
  } finally { await browser.close(); }
});

test('one pending draft per editor, with no result inserted after changing profiles', async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await fixture(page, '<main><h1>Alex Example</h1></main><section role="dialog"><textarea aria-label="Message"></textarea></section>',
      'https://www.linkedin.com/in/alex');
    await page.evaluate('window.delay = true');
    const button = page.getByRole('button', {name:'✦ Studio draft'});
    await button.click();
    await page.waitForFunction('Boolean(window.finish)');
    assert.equal(await button.isDisabled(), true);
    await page.locator('textarea').focus();
    await page.evaluate('window.shortcut({studioDraftFocused:true})');
    assert.equal(await page.evaluate('window.requests.length'), 1);
    await page.evaluate(`history.pushState({}, '', '/in/jordan'); document.querySelector('h1').textContent = 'Jordan Example'; window.finish()`);
    await page.getByText('The recipient changed.', {exact:false}).waitFor();
    assert.equal(await page.locator('textarea').inputValue(), '');
    await page.evaluate('window.delay = false');
    await button.click();
    assert.equal(await page.locator('textarea').inputValue(), 'Hi Jordan, could you refer me for this role?');
    assert.equal(await page.evaluate('window.requests[1].body.personal'), undefined);
  } finally { await browser.close(); }
});

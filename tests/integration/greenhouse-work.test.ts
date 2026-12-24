import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {chromium} from 'playwright';

// The one employer layout saved (labels with their own ids): employment-form, company-name-N, title-N,
// start/end-date-month/year-N and current-role-N. Synthetic values, no live requests.
test('Greenhouse repeatable employment uses each role, preserves edits, and leaves education and consent alone', async () => {
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext();
    await context.route('**/*', r => r.fulfill({contentType:'text/html', body:`<form id="application-form">
      <label>First Name<input id="first_name"></label><label>Last Name<input id="last_name"></label>
      <label>Email<input id="email"></label><input type="file" id="resume">
      <div class="employment--container"><button type="button" class="add-another-button">Add another</button></div>
      <div class="education--container"><label>Start date year<input id="start-year--0"></label></div>
      <label><input type="checkbox" id="consent" required>I agree to the privacy notice</label>
      <button type="submit">Submit application</button></form>`}));
    const page = await context.newPage();
    await page.goto('https://job-boards.greenhouse.io/embed/job_app?token=42&for=acme');
    await page.addScriptTag({content:'globalThis.__name = fn => fn;'});
    await page.evaluate(() => {
      (window as any).adds = 0; (window as any).submits = 0;
      const add = () => {
        const box = document.createElement('div'); box.className = 'employment-form';
        const i = document.querySelectorAll('.employment-form').length;
        // Greenhouse's markup: each label has its own id and comes before its control.
        const lab = (id: string, text: string) => `<label id="${id}-label" for="${id}">${text}</label>`;
        box.innerHTML = `${lab(`company-name-${i}`, 'Company name')}<input id="company-name-${i}">${lab(`title-${i}`, 'Title')}<input id="title-${i}">` +
          ['start', 'end'].map(which => `${lab(`${which}-date-month-${i}`, `${which} date month`)}<div class="select__control"><input id="${which}-date-month-${i}" class="select__input"></div>${lab(`${which}-date-year-${i}`, `${which} date year`)}<input id="${which}-date-year-${i}">`).join('') +
          `<label><input type="checkbox" id="current-role-${i}_1" name="current-role-${i}">Current role</label>`;
        document.querySelector('.employment--container')!.append(box);
        for (const input of box.querySelectorAll<HTMLInputElement>('.select__input')) {
          const node: any = {props:{options:['January','February','March','April','May','June','July','August','September','October','November','December'].map(label => ({label,value:label}))},
            selectOption(o: any) {node.props.value=o; input.dataset.picked=o.label;}};
          (input as any).__reactFiber$test = {stateNode:node};
        }
      };
      document.querySelector('.add-another-button')!.addEventListener('click', () => {(window as any).adds++; add();});
      document.querySelector('form')!.addEventListener('submit', e => {e.preventDefault(); (window as any).submits++;});
      add(); add();
    });
    await page.addScriptTag({content:readFileSync('extension/filler.js','utf8')});
    const scan: any = await page.evaluate(() => (window as any).studioScan());
    assert.ok(scan.fields.filter((f: any) => /^company-name-|^title-|^start-date-|^end-date-/.test(f.id)).every((f: any) => f.pageOnly));
    // The generic resolver previously supplied the latest degree's dates to every employment row.
    await page.evaluate(() => (window as any).studioFill({values:{'start-date-year-0':'2099'}, skipFiles:true, settleMs:0}));
    assert.equal(await page.inputValue('#start-date-year-0'), '');
    // Match a pre-existing second role out of order; preserve its edited date for review.
    await page.fill('#company-name-0', 'Earlier Co'); await page.fill('#title-0', 'Engineer');
    await page.fill('#start-date-year-0', '2001');
    await page.fill('#start-date-year-1', '2099');
    const profile = {work:[
      {company:'Current Co',title:'Developer (Volunteer)',start:'2025-03',end:null,current:true},
      {company:'Earlier Co',title:'Engineer',start:'2021-02',end:'2024-08',current:false},
      {company:'Oldest Co',title:'Intern',start:'2020-01',end:'2020-06',current:false},
    ],education:[]};
    const fill = () => page.evaluate(profile => (window as any).studioFillProfile({profile}), profile);
    const result: any = await fill();
    assert.equal(result.ok, true);
    assert.equal(await page.inputValue('#company-name-1'), 'Current Co');
    assert.equal(await page.inputValue('#title-1'), 'Developer (Volunteer)');
    assert.equal(await page.inputValue('#start-date-year-1'), '2099', 'reuse an unnamed entry despite previously filled dates');
    assert.match(result.sections[0].entries[0].open.join(' '), /facts say "2025"/);
    assert.equal(await page.getAttribute('#start-date-month-1','data-picked'), 'March');
    assert.equal(await page.isChecked('#current-role-1_1'), true);
    assert.equal(await page.inputValue('#end-date-year-1'), '');
    assert.equal(await page.inputValue('#start-date-year-0'), '2001', 'an edit is preserved');
    assert.match(result.sections[0].entries[1].open.join(' '), /facts say "2021"/);
    assert.equal(await page.getAttribute('#end-date-month-0','data-picked'), 'August');
    assert.equal(await page.inputValue('#end-date-year-0'), '2024');
    assert.equal(await page.inputValue('#company-name-2'), 'Oldest Co');
    assert.equal(await page.inputValue('#start-year--0'), '', 'the profile pass leaves education for the education driver');
    // Generic Fill was allowed to handle its required consent earlier; reset it before checking the scoped pass.
    await page.uncheck('#consent'); await fill();
    assert.equal(await page.isChecked('#consent'), false, 'profile filling never touches unrelated consent');
    assert.equal(await page.evaluate(() => (window as any).adds), 1, 'a repeat Fill adds no duplicate roles');
    assert.equal(await page.evaluate(() => (window as any).submits), 0);
    // The same employer under another title (a resume the site read) is yours to check, never listed twice.
    await page.fill('#title-2', 'Summer Trainee'); const again: any = await fill();
    assert.equal(await page.evaluate(() => (window as any).adds), 1);
    assert.equal(await page.inputValue('#title-2'), 'Summer Trainee');
    assert.match(again.sections[0].entries[2].note, /Oldest Co is already here with another title/);
    assert.ok((await page.evaluate(() => (window as any).studioScan({forSubmit:true}))).fields.some((f: any) => f.id==='company-name-2'), 'submission scans retain employment fields');
  } finally {await browser.close();}
});

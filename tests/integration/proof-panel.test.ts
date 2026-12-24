// What a run may fill, on the real server (§4.5, C2): its own posting by id, or the path Studio took there, frames and new
// tabs included. Anything unproven or conflicting is left untouched. Then bot checks, the emailed code, and what is never
// written down. Made-up employers and pages; the only Submit is a button that counts itself.
import test from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {form, gh, mailbox, THANKS, VERSION, world, type World} from './panel-fixture.ts';

type Make = Parameters<typeof world>[1];
const on = (name: string, make: Make, f: (w: World) => Promise<void>) => test(name, async () => {
  const b = await chromium.launch(); const w = await world(b, make); mailbox.length = 0;
  try { await f(w); } catch (e) { console.log(`REPORT ${JSON.stringify(w.of('/report$').map(x => x.body))}\nLOG ${w.log.slice(-50).join(' | ')}`); throw e; } finally { await w.close(); await b.close(); }
});
const start = async (w: World, url: string) => { const id = await w.add('Acme', url); await w.schedule(id); const address = await w.look(); assert.ok(address, 'a run page opened'); return {id, address: address!}; };
const report = (w: World) => { const all = w.of('/report$'); assert.equal(all.length, 1, JSON.stringify(all.map(x => x.body))); assert.equal(all[0].status, 200, JSON.stringify(all[0])); return all[0].body; };
const untouched = async (w: World) => { for (const p of w.tabs.values()) for (const f of p.frames()) assert.deepEqual(await f.evaluate(() => [...document.querySelectorAll<HTMLInputElement>('input:not([type=hidden])')].map(i => i.value).filter(Boolean)), []); };
const turnstile = '<div class="cf-turnstile" style="width:300px;height:65px"><input type="hidden" name="cf-turnstile-response" value="passed"></div>';

const ashby = 'https://jobs.ashbyhq.com/acme/11111111-1111-4111-8111-111111111111';
const cityLabel = 'What city are you currently based in?';
const cityChoice = 'Denver, Colorado, United States';
const wrongCity = 'Denver, Iowa, United States';
for (const correct of [true, false]) on(`Managed Ashby run with ${correct ? 'a delayed matching city' : 'only a different city of the same name'}`, {
  trusted: ['Ashby'], settings: {runner: 'studio'}, pages: {
    [`${ashby}/application`]: `<div class="ashby-application-form-container">${form({extra: `
      <label for="home-city">${cityLabel}</label><input id="home-city" required role="combobox" aria-controls="city-list">
      <div id="city-list" role="listbox"></div><script>
        const city = document.getElementById('home-city'), list = document.getElementById('city-list');
        city.addEventListener('input', () => {
          list.innerHTML = city.value ? '<div role="option">${wrongCity}</div>' : '';
          ${correct ? `if (city.value) setTimeout(() => list.insertAdjacentHTML('beforeend', '<div role="option">${cityChoice}</div>'), 450);` : ''}
        });
        list.addEventListener('click', e => { city.value = e.target.textContent; list.innerHTML = ''; });
      </script>`})}</div>`,
  },
}, async w => {
  const id = await w.add('Acme', ashby);
  await w.schedule(id);
  const address = await w.look(undefined, true);
  assert.ok(address);
  await w.finish(address);
  const r = report(w), ready = w.of('/ready$')[0].body;
  assert.equal(w.run(id).ext_version, VERSION);
  assert.equal(w.run(id).browser, 'studio');
  assert.equal(ready.fields.find((f: {label: string}) => f.label === cityLabel).value, correct ? cityChoice : '');
  assert.deepEqual([w.submits, r.submit, w.run(id).code], correct ? [1, 'yes', 'confirmed'] : [0, 'no', 'question_open']);
});

// A page with no posting id of its own: only how Studio got there proves it.
const POSTING = 'https://careers.acme.example/jobs/data-engineer', FORM = 'https://apply.acme.example/form';
const trusted = ['careers.acme.example', 'apply.acme.example', 'jobs.acme.example'];
const job = (href: string, attrs = '') => `<h1>Data Engineer</h1><a href="${href}" ${attrs}>Apply</a>`;
on('An employer page that only leads to its own form stops, and nothing is typed', {trusted, pages: {[POSTING]: job(FORM), [FORM]: form()}}, async w => {
  const {address} = await start(w, POSTING); await w.finish(address);
  const r = report(w); assert.deepEqual([r.outcome, r.submit, r.code], ['left_for_you', 'no', 'identity_unknown']); assert.equal(w.of('/ready$').length, 0);
  for (const m of w.of('/extension/match$')) assert.ok(!('via' in m.body) && m.body.auto === '1' && m.body.page); await untouched(w);
});
on("Apply opens this posting's own Greenhouse form in a new tab: the run goes on there, loaded afresh", {trusted, pages: {[`${POSTING}?gh_jid=77`]: job(`${gh('acme', 77)}`, 'target="_blank"'), [gh('acme', 77)]: form()}}, async w => {
  const id = await w.add('Acme', `${POSTING}?gh_jid=77`);
  w.db.prepare("UPDATE job_versions SET normalized_json=json_set(normalized_json,'$.provider',json(?)) WHERE job_id=?").run(JSON.stringify({board: 'acme', id: '77'}), id);
  await w.schedule(id); await w.finish((await w.look())!);
  assert.deepEqual([w.of('/ready$')[0].body.formUrl, w.submits, report(w).submit], [gh('acme', 77), 1, 'yes']);
});
on('A redirect to another posting before anything is pressed: conflict, nothing typed',
  {pages: {[gh('acme')]: `<script>location.replace('${gh('acme', 2)}')</script>`, [gh('acme', 2)]: form()}}, async w => {
    const {address} = await start(w, gh('acme')); await w.finish(address);
    const r = report(w); assert.deepEqual([r.outcome, r.submit, r.code], ['left_for_you', 'no', 'identity_conflict']); await untouched(w);
  });
on('An ad is never started, and its run page fills nothing even if opened', {pages: {'https://careers.acme.example/form': form()}}, async w => {
  const id = await w.add('Acme', 'https://www.linkedin.com/jobs/view/4447000333');
  w.store.event(id, 'employer_link', {url: 'https://careers.acme.example/form'});
  assert.equal((await w.schedule(id)).status, 409); assert.equal(await w.look(), null);
  const t = await w.tab('https://careers.acme.example/form');
  w.db.prepare("INSERT INTO auto_runs (id,job_id,browser,started_at) VALUES ('made-up-run',?,'chrome',?)").run(id, Date.now());
  await w.finish(`http://localhost:4319/sidepanel.html?auto=${id}&tab=${t.id}&grant=g&run=made-up-run&contract=2`);
  const r = report(w); assert.deepEqual([r.outcome, r.submit, r.code], ['left_for_you', 'no', 'identity_unknown']);
  assert.equal(w.of('/ready$').length, 0); await untouched(w);
});

const other = '<h2>Related jobs</h2><div><h3>Backend Engineer</h3><a href="https://jobs.acme.example/form">Apply</a></div>';
for (const [name, html] of [["only a related job's", `<h1>Data Engineer</h1>${other}`], ['two for different jobs', `${job(FORM)}${other}`], ["another job's, with no 'related' words", `<h1>Data Engineer</h1><h2>Backend Engineer</h2><a href="${FORM}">Apply</a>`],
  ['in a list', `<h1>Data Engineer</h1><ul><li><a href="${FORM}">Apply</a></li></ul>`], ['named for another job', job(FORM, 'aria-label="Apply to Backend Engineer"')], ['under another title', job(FORM).replace('Data Engineer', 'Backend Engineer')],
] as const) on(`An Apply that may not be this job's (${name}): nothing filled or cleared`, {trusted, pages: {[POSTING]: html, [FORM]: form(), 'https://jobs.acme.example/form': form()}}, async w => {
  const {address} = await start(w, POSTING); await w.finish(address);
  assert.deepEqual([w.of('/fill-log$').length, w.of('/ready$').length, w.dispatches(), w.submits, report(w).submit], [0, 0, [], 0, 'no']); await untouched(w);
});
on("Apply's answer is lost and the form is on the same address: it's loaded afresh, and stops", {trusted, pages: {[POSTING]: job(FORM), [FORM]: form()}}, async w => {
  const {address} = await start(w, POSTING); Object.assign(w.scripts, {on: /studioOpenApplication/, lose: true}); await w.finish(address);
  assert.deepEqual([w.dispatches(), w.submits, report(w).code], [[], 0, 'identity_unknown']); await untouched(w);
});
on("A field that appears after Fill's last look isn't cleared; one Fill itself revealed is", {pages: {[gh('acme')]: form({more: `<script>
  document.getElementById('email').addEventListener('change', () => { if (!document.getElementById('city')) document.querySelector('fieldset').insertAdjacentHTML('beforebegin', '<label for="city">City</label><input id="city">'); });</script>`})}}, async w => {
  let {address} = await start(w, gh('acme'));
  await w.finish(address);
  const ready = w.of('/ready$')[0].body, log = w.of('/fill-log$').at(-1)!;
  assert.equal(w.of('/fill-log$').length, 2, 'two passes'); assert.equal(ready.attempt, log.reply.attempt);
  assert.deepEqual(log.body.summary.scan, ready.fields.map((f: any) => ({id: f.id, label: f.label}))); assert.ok(ready.fields.some((f: any) => f.id === 'city'));
  assert.equal(w.submits, 1); assert.doesNotMatch(JSON.stringify(log.body.summary.scan), /value|option|Alex/);
});
on('A field added, removed or reworded between Fill and the check is never cleared', {pages: {[gh('acme')]: form()}}, async w => {
  const {address} = await start(w, gh('acme'));
  w.hooks['/fill-log$'] = async ({reply}) => { const r = await reply(); await [...w.tabs.values()][0].evaluate(() => { document.querySelector('form')!.insertAdjacentHTML('beforeend', '<label for="late">Late question</label><input id="late">'); }); return r; };
  await w.finish(address);
  const r = report(w); assert.deepEqual([w.dispatches(), w.submits, r.submit, r.code], [[], 0, 'no', 'page_invalid']);
});
for (const change of ['label', 'control', 'choices', 'option value', 'required'] as const) on(`A changed ${change} after authorization stops Submit`, {
  pages: {[gh('acme')]: form({extra: '<label for="extra">Extra question</label><select id="extra"><option value="">Select</option><option>A</option></select>'})},
}, async w => {
  const {address} = await start(w, gh('acme'));
  w.hooks['/press$'] = async ({reply}) => {
    const r = await reply(); assert.equal(r.body.ok, true);
    await [...w.tabs.values()][0].evaluate(change => {
      const field = document.querySelector<HTMLSelectElement>('#extra')!;
      if (change === 'label') document.querySelector('label[for="extra"]')!.textContent = 'A different question';
      if (change === 'control') { const input = document.createElement('textarea'); input.id = field.id; field.replaceWith(input); }
      if (change === 'choices') field.options[1].text = 'Changed choice';
      if (change === 'option value') field.options[1].value = 'different-value';
      if (change === 'required') field.required = true;
    }, change);
    return r;
  };
  await w.finish(address);
  const r = report(w);
  assert.deepEqual([w.submits, r.outcome, r.submit], [0, 'aborted', 'no']);
  assert.match(r.reason, /question or choices/);
});

on('Switching tabs and refreshing during a pressed Fill leaves the original job and form intact', {
  pages: {[gh('acme')]: form(), [gh('beta')]: form()},
}, async w => {
  await w.add('Acme', gh('acme'));
  await w.add('Beta', gh('beta'));
  const original = await w.tab(gh('acme')), panel = await w.panel();
  await panel.waitForFunction(() => document.getElementById('job')!.textContent!.includes('Acme'));
  let other: Awaited<ReturnType<World['tab']>> | undefined;
  Object.assign(w.scripts, {on: /studioFill\(a\)/, before: async () => {
    other = await w.tab(gh('beta'));
    await panel.locator('#refresh').click();
  }});
  await panel.click('#fill');
  await panel.waitForFunction(() => /filled ·/i.test(document.getElementById('report')!.innerText));
  assert.equal(await original.page.inputValue('#first_name'), 'Alex');
  assert.equal(await other!.page.inputValue('#first_name'), '');
  assert.equal(w.submits, 0);
});
// Greenhouse's form inside a company's page.
const PAGE = 'https://careers.acme.example/job/8402093/apply?gh_jid=8402093', EMBED = 'https://job-boards.greenhouse.io/embed/job_app';
const frame = (token: string) => `<h1>Data Engineer</h1><iframe style="width:600px;height:500px" src="${EMBED}?for=acme&token=${token}"></iframe>
  <script>addEventListener('message', () => { document.body.innerHTML = ${JSON.stringify(THANKS)}; })</script>`;
on("Greenhouse's form in a company page: cleared as that form on that page, pressed once, confirmed",
  {pages: {[PAGE]: frame('8402093'), [EMBED]: form({after: "parent.postMessage('sent', '*');"})}}, async w => {
    const {id, address} = await start(w, PAGE); await w.finish(address);
    const url = `${EMBED}?for=acme&token=8402093`, ready = w.of('/ready$')[0].body;
    assert.deepEqual([ready.url, ready.formUrl, ready.frameUrl], [PAGE, url, url]);
    const r = report(w); assert.deepEqual([w.submits, r.outcome, r.submit, w.run(id).code], [1, 'submitted', 'yes', 'confirmed']);
    assert.equal(w.dispatches()[0].url, url);
  });
on('An embedded thank-you page can confirm the attempt without changing the parent page', {
  pages: {[PAGE]: frame('8402093'), [EMBED]: form()},
}, async w => {
  const {id, address} = await start(w, PAGE); await w.finish(address);
  assert.deepEqual([w.submits, report(w).submit, w.run(id).code], [1, 'yes', 'confirmed']);
  assert.equal(w.of('/submitted$')[0].body.url, `${EMBED}?for=acme&token=8402093`);
});
on('The displayed resume filename can be uppercased without losing upload verification', {
  pages: {[gh('acme')]: form({more: `<script>document.getElementById('resume').addEventListener('change', () => {
    const shown = document.getElementById('uploaded'); shown.textContent = shown.textContent.toUpperCase();
  });</script>`})},
}, async w => {
  const {id, address} = await start(w, gh('acme')); await w.finish(address);
  assert.deepEqual([w.submits, report(w).submit, w.run(id).code], [1, 'yes', 'confirmed']);
});
on('A replaced upload input holding another file with the same name cannot pass the final check', {
  pages: {[gh('acme')]: form()},
}, async w => {
  const {address} = await start(w, gh('acme'));
  w.hooks['/press$'] = async ({reply}) => {
    const r = await reply(); assert.equal(r.body.ok, true);
    await [...w.tabs.values()][0].evaluate(() => {
      const input = document.querySelector<HTMLInputElement>('#resume')!, file = input.files![0];
      const replacement = input.cloneNode() as HTMLInputElement, files = new DataTransfer();
      files.items.add(new File(['other contents'], file.name, {lastModified: file.lastModified}));
      replacement.files = files.files; input.replaceWith(replacement);
    });
    return r;
  };
  await w.finish(address);
  assert.deepEqual([w.submits, report(w).outcome, report(w).submit], [0, 'aborted', 'no']);
});
on('The form in the page is for another posting: conflict, nothing typed', {pages: {[PAGE]: frame('8402094'), [EMBED]: form()}}, async w => {
  const {address} = await start(w, PAGE); await w.finish(address);
  const r = report(w); assert.deepEqual([r.outcome, r.submit, r.code], ['left_for_you', 'no', 'identity_conflict']);
  assert.equal(w.of('/ready$').length, 0); await untouched(w);
});
on("The form's frame is replaced after Studio's last yes: not pressed, and certain of it", {pages: {[PAGE]: frame('8402093'), [EMBED]: form()}}, async w => {
  const {address} = await start(w, PAGE);
  w.hooks['/press$'] = async ({reply}) => { const r = await reply(); assert.equal(r.body.ok, true, JSON.stringify(r.body)); const p = [...w.tabs.values()][0];
    await p.evaluate(() => { const f = document.querySelector('iframe')!; f.src = f.src; }); await p.waitForTimeout(600); return r; };
  await w.finish(address);
  const r = report(w); assert.deepEqual([w.submits, r.outcome, r.submit], [0, 'aborted', 'no']); assert.match(r.reason, /form was replaced/);
});
// ---- Bot checks: a run stops at any it can see.
on('A visible bot check that has already passed stops a run, but not a Fill you press; a hidden one stops neither',
  {pages: {[gh('acme')]: form({extra: turnstile}), [gh('beta')]: form({extra: turnstile.replace('height:65px', 'height:0')})}}, async w => {
    const {address} = await start(w, gh('acme')); await w.finish(address);
    const r = report(w); assert.deepEqual([w.submits, r.outcome, r.submit, r.code], [0, 'left_for_you', 'no', 'wall']); await untouched(w);
    const t = await w.tab(gh('acme')), panel = await w.panel();
    await panel.waitForFunction(() => !(document.getElementById('fill') as HTMLButtonElement).disabled); await panel.click('#fill');
    await panel.waitForFunction(() => /filled ·/i.test(document.getElementById('report')!.innerText), null, {timeout: 30000});
    assert.equal(await t.page.inputValue('#first_name'), 'Alex'); assert.equal(w.submits, 0);
  });
on('A hidden bot check with nothing to solve stops nothing', {pages: {[gh('beta')]: form({extra: turnstile.replace('height:65px', 'height:0').replace('value="passed"', 'value=""')})}}, async w => {
  const {address} = await start(w, gh('beta')); await w.finish(address);
  assert.deepEqual([w.submits, report(w).submit], [1, 'yes']);
});

// ---- The emailed code after Submit.
const boxes = (words = 'We sent a code to your email') => `<fieldset id=ev><legend>${words}</legend>${Array.from({length: 8}, (_, i) => `<input id="security-input-${i}" maxlength="1">`).join('')}</fieldset>`;
// The first Submit shows the code boxes in the same form; the second, with the code in them, confirms.
const coded = (words?: string, then = '') => form({after: `if (!document.getElementById('ev')) { document.querySelector('form').insertAdjacentHTML('afterbegin', ${JSON.stringify(boxes(words))}); ${then} }
  else { did('CODE ' + [...document.querySelectorAll('[id^=security]')].map(i => i.value).join('')); document.body.innerHTML = ${JSON.stringify(THANKS)}; }`});
const send = () => { mailbox.push({from: 'Acme <no-reply@us.greenhouse-mail.io>', subject: 'Security code for your application to Acme', text: 'Your security code is Xy7kPq2m for Acme.'}); };
on('The emailed code: typed in that same form and Submit pressed once more, then confirmed; the code is never kept', {pages: {[gh('acme')]: coded()}}, async w => {
  const {id, address} = await start(w, gh('acme')); send(); await w.finish(address);
  assert.equal(w.submits, 2); assert.ok(w.log.includes('CODE Xy7kPq2m')); assert.equal(w.of('/press$').length, 1, "the code step isn't a new clearance");
  const r = report(w); assert.deepEqual([r.outcome, r.submit, w.run(id).code], ['submitted', 'yes', 'confirmed']);
  assert.doesNotMatch(JSON.stringify([...w.of('/(report|step|fill-stop|fill-log)$').map(c => c.body), w.run(id)]), /Xy7kPq2m/);
});
for (const [name, make, set] of [
  ['the first press was lost', coded(), (w: World) => Object.assign(w.scripts, {on: PRESS(), lose: true})],
  ['it is sent by text message', coded('We sent a text message with your code'), () => {}],
  ['a bot check shows beside it, even a passed one', coded(undefined, `document.body.insertAdjacentHTML('beforeend', ${JSON.stringify(turnstile)});`), () => {}],
  ['the page moved', coded(undefined, "history.pushState({}, '', '?step=code');"), () => {}],
] as const) on(`The emailed code is left for you when ${name}: never typed, Submit never pressed again`, {pages: {[gh('acme')]: make}}, async w => {
  const {address} = await start(w, gh('acme')); send(); set(w); await w.finish(address, 90000);
  assert.equal(w.submits, 1); assert.equal(w.of('/account/code$').length, 0, 'its email is never read');
  const r = report(w); assert.deepEqual([r.outcome, r.submit, r.dispatchId], ['outcome_unknown', /lost/.test(name) ? 'maybe' : 'yes', w.dispatches()[0].id]);
});
function PRESS() { return /studioSubmit\(\{\s*grant: true/; }
on('The document is replaced while the code is read: Submit is never pressed again', {pages: {[gh('acme')]: coded()}}, async w => {
  const {address} = await start(w, gh('acme')); send();
  w.hooks['/account/code/used$'] = async ({reply}) => { const r = await reply(); await [...w.tabs.values()][0].reload(); return r; };
  await w.finish(address, 100000);
  assert.equal(w.submits, 1); const r = report(w); assert.deepEqual([r.outcome, r.submit], ['outcome_unknown', 'yes']);
});

let loads = 0;
on("The document is replaced while its email is waited for: the code is never typed in the new one, though it asks for one too",
  {pages: {[gh('acme')]: () => ++loads === 1 ? coded() : form({extra: boxes()})}}, async w => {
    loads = 0; const {address} = await start(w, gh('acme')); send();
    w.hooks['/account/code$'] = async ({reply}) => { const r = await reply(); assert.ok(r.body.code); await [...w.tabs.values()][0].reload(); return r; };
    await w.finish(address, 100000);
    assert.equal(w.submits, 1); await untouched(w); assert.equal(w.of('/account/code/used$').length, 0, 'never entered, so not used up');
    const r = report(w); assert.deepEqual([r.outcome, r.submit], ['outcome_unknown', 'yes']);
  });

// ---- Choices that decide whether a question is sensitive.
const pick = (n: number) => `<label for="q">Pick one</label><select id="q">${Array.from({length: n}, (_, i) => `<option ${i === 1 ? 'selected' : ''}>Choice ${i}</option>`).join('')}</select>`;
on('More choices than the server can be given: no shortened list, never checked or cleared, and it says which field', {pages: {[gh('acme')]: form()}}, async w => {
  const {address} = await start(w, gh('acme'));
  // It appears after the Fill has read the form (the Fill itself sends every field's choices).
  w.hooks['/fill-log$'] = async ({reply}) => { const r = await reply(); await [...w.tabs.values()][0].evaluate(h => { document.querySelector('form')!.insertAdjacentHTML('beforeend', h); }, pick(5001).replace('selected', 'selected value="1"')); return r; };
  w.hooks['/extension/resolve$'] = async ({body, reply}) => body.fields.some((f: any) => f.options?.length > 5000) ? {status: 200, body: {fields: body.fields.map((f: any) => ({...f, options: undefined, value: 'Choice 1', source: 'kb', status: 'fill'}))}} : reply();
  await w.finish(address);
  const r = report(w); assert.deepEqual([w.of('/ready$').length, w.submits, r.outcome, r.submit], [0, 0, 'left_for_you', 'no']);
  assert.match(r.reason, /"Pick one" has more choices/); assert.equal(w.db.prepare('SELECT count(*) n FROM auto_packet_reviews').pluck().get(), 0);
});
// A list button reads as its choice alone; the words are neutral, so only its choices say it asks about authorization.
const listButton = `<span id="ll">Employment status</span><button type="button" id="lb" aria-haspopup="listbox" aria-controls="drop" aria-labelledby="ll">Select…</button>
  <ul id="drop" role="listbox" hidden><li role="option">I am authorized to work in the US</li><li role="option">I will require visa sponsorship</li></ul>
  <script>(() => { const b = document.getElementById('lb'), d = document.getElementById('drop'); b.onclick = () => { d.hidden = false; }; d.onclick = e => { b.textContent = e.target.textContent; d.hidden = true; }; })()</script>`;
on("A list button's choices reach the check even after it is filled, so a question only they show is sensitive is held", {pages: {[gh('acme')]: form({extra: listButton})}}, async w => {
  const value = 'I am authorized to work in the US';
  w.hooks['/extension/resolve$'] = async ({reply}) => { const r = await reply(); for (const f of r.body.fields) if (f.id === 'lb') Object.assign(f, {value, source: 'answer', status: 'fill'}); return r; };
  const {address} = await start(w, gh('acme')); await w.finish(address);
  const sent = w.of('/ready$')[0].body.fields.find((f: any) => f.id === 'lb');
  assert.deepEqual([sent.value, sent.options], [value, [value, 'I will require visa sponsorship']]);
  const r = report(w); assert.deepEqual([w.submits, r.submit, r.code], [0, 'no', 'approval_missing']);
  assert.doesNotMatch(JSON.stringify(r), /authorized to work/i);
});

// ---- What is written down.
on('No private value reaches a report, a step, a Fill log or the run record', {pages: {[gh('acme')]: form({extra: `
  <label for="pay">Desired salary</label><input id="pay" required><label for="g">Gender</label><select id="g" required><option value="">Select</option><option>Option A</option><option>Option B</option></select>
  <label for="mine">A question of ours</label><input id="mine" value="Typed-Private-Value">`})}}, async w => {
  w.hooks['/extension/resolve$'] = async ({reply}) => { const r = await reply();
    for (const f of r.body.fields) { if (f.id === 'pay') Object.assign(f, {value: 'Secret-Pay-90001', source: 'kb', status: 'confirm', sensitive: true});
      if (f.id === 'g') Object.assign(f, {value: 'Secret-Gender', source: 'answer', status: 'fill', sensitive: true, eeo: true}); } return r; };
  const {id, address} = await start(w, gh('acme')); await w.finish(address);
  assert.equal(report(w).submit, 'no'); assert.equal(w.submits, 0);
  const kept = JSON.stringify([w.of('/(report|auto/[^/]+/step|fill-stop|fill-log)$').map(c => c.body), w.run(id),
    w.db.prepare("SELECT details_json FROM job_events WHERE job_id=? AND kind IN ('auto_step','auto_apply','autofill','fill_stopped')").pluck().all(id)]);
  for (const secret of ['Secret-Pay-90001', 'Secret-Gender', 'Typed-Private-Value', 'alex@example.com']) assert.ok(!kept.includes(secret), `${secret} was kept: ${kept.slice(Math.max(0, kept.indexOf(secret) - 200), kept.indexOf(secret) + 80)}`);
  const open = w.of('/fill-log$')[0].body.open;
  assert.ok(open.includes('Desired salary: OK it under Needs you above, then press Fill these.'), JSON.stringify(open));
  assert.ok(open.includes('Gender: Your answer is not an option here.'), JSON.stringify(open));
  const help = (await w.ask('GET', `/jobs/${id}/fill-help`)).body.groups.map((g: any) => [g.reason.slice(0, 11), g.fields]);
  assert.deepEqual(help.find((g: any) => /^Yours to OK/.test(g[0]))?.[1], ['Desired salary'], "the server's form help still reads it");
});
on("background.js can't open the site: it ends that run itself, with no press", {pages: {[gh('acme')]: form()}}, async w => {
  const id = await w.add('Acme', gh('acme')); await w.schedule(id);
  // Studio's 'all job sites' permission is asked first, then this site's.
  assert.equal(await w.look(p => p.evaluate(() => { (window as any).__noPermission = true; })), null);
  const r = report(w); assert.deepEqual([r.outcome, r.submit, r.runId], ['left_for_you', 'no', w.run(id).id]);
  assert.deepEqual([w.run(id).submit, !!w.run(id).ended_at, w.claims()], ['no', true, []]);
});

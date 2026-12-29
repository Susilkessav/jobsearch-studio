// Today as steps (docs/DASHBOARD-CLEANUP.md phase 4): five next steps of different kinds, a page that stays short
// on data the size of yours, and every item's choices still there one at a time and in the folded list.
import test from 'node:test';
import assert from 'node:assert/strict';
import {oddsLine, weekLine} from '../../apps/web/src/odds.tsx';
import {together} from '../../apps/web/src/rings.tsx';
import {meaning, wrote} from '../../apps/web/src/report-top.tsx';
import {progress} from '../../apps/web/src/stage.tsx';
import {nextFive} from '../../apps/web/src/today.tsx';
import {known} from '../../apps/web/src/know.tsx';
import {goTo, NOW, openMadeUp} from '../../ops/made-up.ts';

test('the five next steps take one of each kind before a second of any', () => {
  const kind = (k: string, n: number) => ({items: Array.from({length: n}, (_, i) => k + i)});
  assert.deepEqual(nextFive([kind('a', 90), kind('b', 1), kind('c', 2)]).map(x => x.item), ['a0', 'b0', 'c0', 'a1', 'c1']);
  assert.deepEqual(nextFive([kind('a', 2)]).map(x => x.item), ['a0', 'a1']);
  assert.deepEqual(nextFive([]), []);
});

test("Today's rings fill with what was done today, against the goals Studio keeps", {timeout: 60000}, async () => {
  const studio = await openMadeUp({scale: .05});
  try {
    const {db, jobs} = studio, sent = db.prepare("INSERT INTO job_events VALUES (?,?,?,'submitted','{}',?)");
    for (const job of jobs.ready.slice(0, 3)) sent.run(`ring-${job}`, job, `ring-${job}`, NOW - 60000);
    const page = await studio.page(), card = page.getByRole('region', {name: 'Studio now'});
    await goTo(page, studio.base, 'today');
    await card.getByRole('img', {name: 'Today: Applications 3 of 5, Messages 0 of 3, Jobs picked 0 of 10'}).waitFor();
    assert.equal(together([{done: 3, goal: 5}, {done: 2, goal: 3}, {done: 4, goal: 10}]), 55); assert.equal(together([{done: 9, goal: 5}, {done: 0, goal: 3}]), 50); assert.equal(together([]), 0);
    assert.equal(await card.locator('.ring-mid').textContent(), '20%done today', 'the middle does not repeat the headline');
    assert.equal(await card.locator('.ring-done').count(), 1, 'a ring with nothing done is empty');
    assert.match((await card.locator('.ring-apply .ring-done').getAttribute('stroke-dasharray'))!, /^60 /);
    // The words keep clear of the inner ring: every corner of them is at least 8 inside it.
    const far = () => card.locator('.ring-mid text').evaluateAll(all => Math.max(...all.map(e => { const b = (e as SVGTextElement).getBBox(); return Math.max(...[b.x, b.x + b.width].flatMap(x => [b.y, b.y + b.height].map(y => Math.hypot(x - 120, y - 120)))); })));
    assert.ok(await far() <= 67 - 6 - 8, `the middle fits: ${await far()}`);
    await card.getByRole('heading', {name: '3 of 5 applications sent today'}).waitFor(); assert.doesNotMatch(await card.innerText(), /things? needs? you/, 'no pile of work at the top');
    await card.getByRole('link', {name: 'Applications 3 of 5'}).click(); await page.waitForURL('**/#applications/ready');
    // Each ring opens the same page as its line, anywhere on it and not only on the filled part.
    for (const [ring, from, to] of [['apply', 111, 'applications/ready'], ['reach', 89, 'people'], ['pick', 67, 'deck']] as const) {
      await goTo(page, studio.base, 'today');
      const box = (await card.locator('.rings svg').boundingBox())!, x = box.x + box.width / 2, y = box.y + (120 - from) * box.width / 240;
      await page.mouse.move(x, y); await card.locator(`.ring-${ring}.on`).waitFor(); assert.equal(await card.locator('li a.on').count(), 1, 'its line lights up');
      assert.equal(await card.locator('.ring-name').textContent(), await card.locator('li a.on').evaluate(a => a.childNodes[1].textContent!.trim()), 'the middle names it');
      await page.mouse.click(x, y); await page.waitForURL(`**/#${to}`);
    }
    assert.deepEqual(studio.errors, []);
  } finally { await studio.close(); }
});

test('This week says in short, plain sentences whether your interviews are normal', () => {
  const say = (total: number, interviews: number, own = false, rate = .03) => oddsLine({thisWeek: 0, total, interviews, rate, own, expectedThisWeek: 0, usualThisWeek: 0, expectedTotal: Math.round(total * rate * 10) / 10});
  assert.equal(say(58, 4), 'You are doing well. Most people get about 2 interviews from 58 applications. You got 4.');
  assert.equal(say(58, 2), 'You are on track. Most people get about 2 interviews from 58 applications.');
  assert.equal(say(120, 1), 'Keep going. Most people get about 4 interviews from 120 applications. You got 1 so far.');
  assert.equal(say(120, 0), 'No interviews yet. Keep going. Most people get about 4 interviews from 120 applications.');
  assert.equal(say(5, 0), 'No interviews yet. This is normal. Most people send about 33 applications to get 1 interview.');
  assert.equal(say(17, 0), 'No interviews yet. This is normal. Most people send about 33 applications to get 1 interview.', 'half an interview is not one');
  assert.equal(say(33, 0), 'No interviews yet. Keep going. Most people get about 1 interview from 33 applications.');
  assert.equal(say(1, 1), 'You are doing well. Most people send about 33 applications to get 1 interview. You got 1.');
  assert.equal(say(400, 20, true, .05), 'You get about 1 interview for every 20 applications.');
  assert.equal(say(210, 0, true, 0), 'You sent 210 applications. You have no interviews yet.');
});

test('See full report opens the report over Today, and closing it leaves you where you were', {timeout: 60000}, async () => {
  const studio = await openMadeUp({scale: .05});
  try {
    const page = await studio.page(), open = page.getByRole('button', {name: 'See full report'}), report = page.getByRole('dialog', {name: 'Full report'});
    await goTo(page, studio.base, 'today');
    // Its button, Escape, the page around it, and its own link back to Today.
    for (const close of [() => report.getByRole('button', {name: 'Close report'}).click(), () => page.keyboard.press('Escape'), () => page.mouse.click(5, 5), () => report.getByRole('link', {name: 'See them on Today'}).click()]) {
      await open.click(); await report.getByRole('heading', {name: 'All your applications'}).waitFor();
      await close(); await report.waitFor({state: 'detached'});
      assert.match(page.url(), /#today$/); assert.ok(await open.evaluate(e => e === document.activeElement), 'the keyboard is back on the button');
    }
    // With motion on it still closes, after its way out.
    await page.emulateMedia({reducedMotion: 'no-preference'});
    await open.click(); await report.getByRole('heading', {name: 'All your applications'}).waitFor(); await page.keyboard.press('Escape'); await report.waitFor({state: 'detached', timeout: 2000});
    assert.deepEqual(studio.errors, []);
  } finally { await studio.close(); }
});

test('Today opens on how the day is going, and the line of weeks answers to the pointer', {timeout: 60000}, async () => {
  assert.deepEqual(progress({done: 0, goal: 5}), ['No applications sent today', 'Your goal is to send 5 applications a day.']);
  assert.deepEqual(progress({done: 3, goal: 5}), ['3 of 5 applications sent today', 'Send 2 more to reach your goal for today.']);
  assert.deepEqual(progress({done: 6, goal: 5}), ['6 applications sent today', 'Well done. You reached your goal for today.']);
  assert.deepEqual(progress(), ['Find a job and apply', 'Studio helps you with each step.']);
  assert.deepEqual(progress({done: 0, goal: 0}), progress(), 'no goal, nothing to be behind on'); assert.equal(progress({done: 2, goal: 0})[0], '2 applications sent today');
  const studio = await openMadeUp({scale: .05});
  try {
    const page = await studio.page(); await goTo(page, studio.base, 'today');
    const stage = page.getByRole('region', {name: 'Studio now'}), line = page.locator('.momentum-line'), says = page.locator('.momentum>span');
    await stage.getByRole('link', {name: 'Start', exact: true}).waitFor();
    await line.scrollIntoViewIfNeeded();
    assert.equal(await says.innerText(), 'applications sent this week');
    await line.hover({position: {x: 2, y: 20}}); assert.match(await says.innerText(), /^sent, week of /);
    await page.mouse.move(5, 5); assert.equal(await says.innerText(), 'applications sent this week');
    assert.deepEqual(studio.errors, []);
  } finally { await studio.close(); }
});

test('a mark in the Jobs list has no stage colour: a colour means a stage, and there it would only mean a company', {timeout: 60000}, async () => {
  const studio = await openMadeUp({scale: .2});
  try {
    const page = await studio.page(); await goTo(page, studio.base, 'inbox');
    const marks = page.locator('.job-list .row-mark'); await marks.first().waitFor();
    assert.equal(await page.locator('.job-list .row-mark[class*=tone-]').count(), 0);
    assert.deepEqual(studio.errors, []);
  } finally { await studio.close(); }
});

test('the week line and its number refresh together, and what is coming up is on Today', {timeout: 60000}, async () => {
  const week = (o: object) => weekLine({thisWeek: 10, own: true, rate: .05, expectedThisWeek: .5, usualThisWeek: .3, ...o});
  assert.equal(week({}), 'Interviews to expect from this week: about 0.5, at your own rate.');
  assert.equal(week({own: false, rate: .03, expectedThisWeek: .3}), 'Interviews to expect from this week: about 0.3, at the usual 3 in 100.');
  assert.equal(week({rate: 0, expectedThisWeek: 0}), 'Interviews to expect from this week: about 0.3, at the usual 3 in 100.', '513 sent and no interview yet');
  assert.equal(week({thisWeek: 0}), 'Interviews to expect from this week: none yet, nothing is sent.');
  const studio = await openMadeUp({scale: .05});
  try {
    const {db, jobs} = studio, job = jobs.ready[0];
    db.prepare("INSERT INTO followups (id,job_id,kind,note,due_at,state,created_at) VALUES ('later',?,'message','Follow up',?,'pending',?)").run(job, NOW + 3 * 86400000, NOW);
    const page = await studio.page(); await page.clock.install(); await goTo(page, studio.base, 'today');
    await page.locator('.counts-row a').filter({hasText: 'Follow-ups due'}).getByText(/^\d+ later$/).waitFor(); await page.getByText(/^Interviews to expect from this week: about /).waitFor();
    const number = page.locator('.momentum>strong'), last = async () => Number((await page.locator('.momentum-line svg').getAttribute('aria-label'))!.split(', ').pop());
    await page.locator('.momentum-line').waitFor(); const before = Number(await number.innerText()); assert.equal(await last(), before);
    db.prepare("INSERT INTO job_events VALUES ('week',?,'week','submitted','{}',?)").run(job, NOW - 60000);
    await page.evaluate(() => fetch('/api/v1/today/hide', {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({key: 'none:none', days: 1})}));
    await page.waitForTimeout(500); await page.clock.fastForward(31000);
    await page.waitForFunction(n => Number(document.querySelector('.momentum>strong')?.textContent) === n + 1, before);
    await page.waitForFunction(n => document.querySelector('.momentum-line svg')?.getAttribute('aria-label')?.endsWith(`, ${n + 1}`), before);
    assert.deepEqual(studio.errors, []);
  } finally { await studio.close(); }
});

test('buttons on a step are one height, and the words sit in the middle of the Next button', {timeout: 60000}, async () => {
  const studio = await openMadeUp({scale: .2});
  try {
    const page = await studio.page(); await goTo(page, studio.base, 'today/submit');
    const next = page.locator('.next-kind'); await next.waitFor();
    const off = await next.evaluate(e => { const r = document.createRange(); r.selectNodeContents(e); const t = r.getBoundingClientRect(), b = e.getBoundingClientRect(); return Math.abs((t.top + t.bottom) / 2 - (b.top + b.bottom) / 2); });
    assert.ok(off <= 1, `the words are ${off}px off the middle`);
    const heights = await page.locator('.one .detail-actions>:is(a,button)').evaluateAll(all => all.map(e => Math.round(e.getBoundingClientRect().height)));
    assert.ok(heights.length > 1); assert.equal(new Set(heights).size, 1, `heights ${heights}`);
    assert.deepEqual(studio.errors, []);
  } finally { await studio.close(); }
});

test('every number tile on Today has the same space on its left and right', {timeout: 60000}, async () => {
  const studio = await openMadeUp({scale: .05});
  try {
    const page = await studio.page(); await goTo(page, studio.base, 'today'); await page.locator('.counts-row a').first().waitFor();
    for (const width of [1440, 1200, 390]) {
      await page.setViewportSize({width, height: 900});
      const tight = await page.locator('.counts-row a').evaluateAll(all => all.filter(a => { const r = document.createRange(); r.selectNodeContents(a.querySelector('span')!.lastChild!);
        const t = r.getBoundingClientRect(), b = a.getBoundingClientRect(); return b.right - t.right < t.left - b.left - 1; }).map(a => a.textContent));
      assert.deepEqual(tight, [], `at ${width}px`);
    }
  } finally { await studio.close(); }
});

test('the report opens with plain numbers, a sentence and a bar for each week', {timeout: 60000}, async () => {
  assert.equal(meaning({n: 0, interview: 0, interviewRate: 0}), 'You have not sent any applications yet. Your results will show here.');
  assert.equal(meaning({n: 5, interview: 1, interviewRate: 20, tooFew: true}), 'It is too early to see a pattern. Send at least 10 applications first.');
  assert.equal(meaning({n: 58, interview: 4, interviewRate: 7}), 'About 7 of every 100 applications led to an interview.');
  assert.equal(wrote(1, 2), '1 reply from employers. 2 replies from people you wrote to.');
  const studio = await openMadeUp({scale: .2});
  try {
    const page = await studio.page(), _ = await goTo(page, studio.base, 'insights'), f = await page.evaluate(async () => (await fetch('/api/v1/insights')).json());
    const all = page.getByRole('region', {name: 'All your applications'}); await all.waitFor();
    assert.deepEqual(await all.locator('dd').allInnerTexts(), [f.all.n, f.all.interview, f.all.offer, f.all.rejected].map(String));
    const bars = page.locator('.week-bars li b'); assert.equal((await bars.allInnerTexts()).reduce((n, x) => n + Number(x), 0), f.all.n, 'the bars add up to all sent');
    assert.deepEqual(studio.errors, []);
  } finally { await studio.close(); }
});

test('Later turns the page to the next one, and the keyboard stays on Later', {timeout: 60000}, async () => {
  const studio = await openMadeUp({scale: .2});
  try {
    const page = await studio.page(); await goTo(page, studio.base, 'today/quiet');
    const card = page.locator('.one'), later = card.getByRole('button', {name: 'Later'}), first = await card.locator('h2').innerText();
    const turns = () => page.evaluate(() => document.getAnimations().filter(a => a.id === 'page-turn').length);
    await page.emulateMedia({reducedMotion: 'reduce'}); await later.click(); assert.notEqual(await card.locator('h2').innerText(), first); assert.equal(await turns(), 0, 'still with Reduce Motion');
    await page.emulateMedia({reducedMotion: 'no-preference'});
    assert.ok(await later.evaluate(b => new Promise(done => { (b as HTMLElement).click(); requestAnimationFrame(() => done(document.getAnimations().some(a => a.id === 'page-turn'))); })), 'the words turn in');
    assert.ok(await later.evaluate(e => e === document.activeElement));
    await page.waitForFunction(() => !document.getAnimations().some(a => a.id === 'page-turn')); assert.deepEqual(studio.errors, []);
  } finally { await studio.close(); }
});

test('Dismiss drops the card once it is saved, and a new card appears', {timeout: 60000}, async () => {
  const studio = await openMadeUp({scale: .2});
  try {
    const page = await studio.page(), card = page.locator('.one:not([inert])'), falling = page.locator('.one[inert]'); await page.emulateMedia({reducedMotion: 'no-preference'});
    await goTo(page, studio.base, 'today/questions'); const first = await card.locator('h2').innerText();
    await page.route('**/api/v1/today/hide', r => r.fulfill({status: 500, json: {error: 'Not saved'}}));
    await card.getByRole('button', {name: 'Dismiss'}).click(); await page.getByText('Not saved').first().waitFor();
    assert.equal(await falling.count(), 0, 'one that was not saved stays'); assert.equal(await card.locator('h2').innerText(), first);
    await page.unroute('**/api/v1/today/hide');
    await card.getByRole('button', {name: 'Dismiss'}).click(); await falling.waitFor(); assert.equal(await falling.locator('h2').innerText(), first, 'the dismissed one falls');
    assert.notEqual(await card.locator('h2').innerText(), first, 'the next one is there'); await falling.waitFor({state: 'detached'});
    // Only Dismiss drops: watch for a falling card while the others are pressed.
    const watch = () => page.evaluate(() => { (window as any).fell = 0; new MutationObserver(all => all.forEach(m => m.addedNodes.forEach(n => { if ((n as HTMLElement).inert) (window as any).fell++; }))).observe(document.body, {childList: true, subtree: true}); });
    const fell = () => page.evaluate(() => (window as any).fell); await watch();
    for (const name of ['Snooze 3 days', 'Later']) { const now = await card.locator('h2').innerText(); await card.getByRole('button', {name}).click(); await page.waitForFunction(t => document.querySelector('.one h2')?.textContent !== t, now); }
    assert.equal(await fell(), 0, 'Snooze and Later never drop the card');
    await goTo(page, studio.base, 'inbox'); await watch(); await page.getByRole('button', {name: 'One at a time'}).or(page.getByRole('link', {name: 'One at a time'})).first().click();
    const job = await card.locator('.job-company').innerText(); await card.getByRole('button', {name: 'Skip (S)'}).click(); await page.waitForFunction(t => document.querySelector('.one .job-company')?.textContent !== t, job);
    assert.equal(await fell(), 0, 'Skip never drops the card');
    assert.deepEqual(studio.errors.filter(e => !/500|Not saved/.test(String(e))), []);
  } finally { await studio.close(); }
});

test('the one thing to do is green and every other button is grey, and each moves its own way when pressed', {timeout: 60000}, async () => {
  const studio = await openMadeUp({scale: .2});
  try {
    const page = await studio.page(), face = (sel: string) => page.locator(sel).first().evaluate(e => getComputedStyle(e).backgroundColor);
    await page.emulateMedia({reducedMotion: 'no-preference'}); await goTo(page, studio.base, 'today/questions');
    const card = Object.fromEntries(await Promise.all(['go', 'snooze', 'dismiss', 'later'].map(async d => [d, await face(`.one [data-do=${d}]`)])));
    assert.equal(card.go, 'rgb(0, 255, 129)'); assert.deepEqual([...new Set([card.snooze, card.dismiss, card.later])].length, 1, 'one grey for the rest'); assert.notEqual(card.later, card.go);
    const press = (name: string) => page.locator('.one').getByRole('button', {name}).evaluate(b => { (b as HTMLElement).click(); return b.getAnimations().map(a => a.id).filter(id => id.startsWith('press-')); });
    assert.deepEqual(await press('Later'), ['press-later']); assert.deepEqual(await press('Snooze 3 days'), ['press-snooze']);
    await goTo(page, studio.base, 'inbox'); await page.locator('.facts-actions [data-do=skip]').waitFor();
    assert.equal(await face('.facts-actions [data-do=go]'), card.go, 'Apply is the same green');
    await goTo(page, studio.base, `application/${studio.jobs.decide[0]}`); await page.locator('.job-card-head [data-do=save]').waitFor();
    assert.equal(await face('.job-card-pane [data-do=go]'), card.go, 'and on the job page'); assert.equal(await face('.job-card-head [data-do=save]'), await face('.job-card-head [data-do=skip]')); assert.notEqual(await face('.topbar .primary'), card.go, 'Import a job is on every page, so it is never the green one');
    assert.deepEqual(studio.errors, []);
  } finally { await studio.close(); }
});

test('the logo has the rings of Today', async () => {
  const studio = await openMadeUp({scale: .05});
  try {
    const page = await studio.page(); await goTo(page, studio.base, 'today');
    const strokes = (sel: string) => page.locator(sel).evaluateAll(all => all.map(e => getComputedStyle(e).stroke));
    assert.deepEqual(await strokes('.brand-mark .logo-track'), await strokes('.rings .ring-track'), 'same colours, same order');
    const r = (sel: string) => page.locator(sel).evaluateAll(all => all.map(e => Number(e.getAttribute('r')))), [logo, ring] = [await r('.brand-mark .logo-track'), await r('.rings .ring-track')];
    logo.forEach((x, i) => assert.ok(Math.abs(x / logo[0] - ring[i] / ring[0]) < .01, 'same spacing'));
  } finally { await studio.close(); }
});

test('the tick shows only when every ring is full, for a moment, and then the 100% comes back', {timeout: 60000}, async () => {
  const studio = await openMadeUp({scale: .05});
  try {
    const page = await studio.page(), card = page.getByRole('region', {name: 'Studio now'}), tick = card.locator('.goal-tick');
    let sent = 2, reads = 0;
    await page.route('**/api/v1/today', async r => { const res = await r.fetch(), t = await res.json(); t.plan.done = {...t.plan.done, submitted: t.plan.applyADay, sent}; reads++; await r.fulfill({response: res, json: t}); });
    await page.route('**/api/v1/deck/progress', async r => { const res = await r.fetch(), d = await res.json(); await r.fulfill({response: res, json: {...d, goal: 10, appliedToday: 10}}); });
    await goTo(page, studio.base, 'today'); await card.getByRole('img', {name: /Applications 5 of 5, Messages 2 of 3, Jobs picked 10 of 10/}).waitFor(); assert.ok(reads);
    assert.equal(await tick.count(), 0, 'not while one ring is open'); assert.match((await card.locator('.ring-mid').textContent())!, /^88%/);
    sent = 3; await page.reload(); await tick.waitFor({state: 'attached'});
    assert.equal(await tick.getAttribute('d'), await page.locator('.brand-mark .logo-tick').getAttribute('d'), 'the tick of the logo');
    await tick.waitFor({state: 'detached'}); assert.equal(await card.locator('.ring-mid').textContent(), '100%done today');
    assert.deepEqual(studio.errors, []);
  } finally { await studio.close(); }
});

test('Settings shows two groups of tabs, You and Studio', async () => {
  const studio = await openMadeUp({scale: .05});
  try {
    const page = await studio.page(); await goTo(page, studio.base, 'answers');
    const names = async (group: string) => (await page.getByRole('group', {name: group, exact: true}).getByRole('button').allTextContents()).map(t => t.replace(/ \d.*/, ''));
    const you = await names('You'), st = await names('Studio');
    assert.deepEqual(you.filter(n => n !== 'Outreach'), ['Profile & answers', 'Setup', 'Auto-apply']); assert.deepEqual(st, ['Sources', 'System', 'Reports']);
    await page.setViewportSize({width: 390, height: 800}); assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, 'fits a phone');
  } finally { await studio.close(); }
});

test('Setup shows its steps as one track, filled where a step is done', async () => {
  const studio = await openMadeUp({scale: .05});
  try {
    const page = await studio.page(); let done = ['ai', 'resume'];
    await page.route('**/api/v1/setup', async r => { const res = await r.fetch(); await r.fulfill({response: res, json: {...await res.json(), done}}); });
    await goTo(page, studio.base, 'setup/facts'); const track = page.getByRole('navigation', {name: 'Setup steps'}), steps = track.getByRole('button');
    await steps.first().waitFor(); assert.equal(await steps.count(), 10); assert.equal(await track.locator('.done:has(.setup-bar)').count(), 2);
    assert.match((await track.locator('[aria-current=page]').textContent())!, /Check the facts/);
    for (const width of [1280, 390]) { await page.setViewportSize({width, height: 800});
      assert.equal(new Set(await steps.evaluateAll(all => all.map(e => Math.round(e.getBoundingClientRect().top)))).size, 1, `one row at ${width}`);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false); }
    await track.getByRole('button', {name: 'Practice'}).click(); await page.waitForURL('**/#setup/practice');
  } finally { await studio.close(); }
});

test("your answer to a line of the posting takes its colour in the bar above, and clears when pressed again", {timeout: 60000}, async () => {
  const studio = await openMadeUp({scale: .05});
  try {
    const page = await studio.page(); await goTo(page, studio.base, `application/${studio.jobs.decide[0]}/fit`);
    const line = page.locator('li:has(.ask-yours)').first(), on = line.locator('[aria-pressed=true]'), faces = new Set<string>(); await line.waitFor();
    const faded = await line.locator('.ask-yours button').evaluateAll(all => all.map(e => getComputedStyle(e).backgroundColor));
    assert.equal(new Set(faded).size, 1, 'grey until you answer');
    for (const name of ['I have it', "It's a gap", "Doesn't matter"]) {
      await line.getByRole('button', {name, exact: true}).click(); await on.filter({hasText: `✓ ${name}`}).waitFor(); await page.waitForTimeout(350);
      assert.equal(await on.count(), 1); faces.add(await on.evaluate(e => getComputedStyle(e).backgroundColor)); }
    assert.equal(faces.size, 3, 'three answers, three colours'); assert.ok(!faded.some(c => faces.has(c)), 'an answer stands out from the grey');
    assert.doesNotMatch(await page.locator('.ask-sum').innerText(), /of 0/, 'a posting with no required section has no empty count');
    await page.route('**/requirements', async r => { const res = await r.fetch(), d = await res.json(); await r.fulfill({response: res, json: {...d, summary: {...d.summary, required: 6, requiredMet: 2, requiredGaps: 1, requiredCheck: 2}}}); });
    await page.reload(); await page.locator('.ask-bar').waitFor(); assert.deepEqual((await page.locator('.ask-sum dd').allTextContents()).slice(0, 3), ['2 of 6', '1', '2']);
    assert.deepEqual(await page.locator('.ask-bar i').evaluateAll(all => all.map(e => (e as HTMLElement).style.flexGrow)), ['2', '1', '2', '1'], 'the bar has the same counts');
    await page.setViewportSize({width: 390, height: 800}); assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, 'fits a phone');
    await on.click(); await on.waitFor({state: 'detached'}); assert.deepEqual(studio.errors, []);
  } finally { await studio.close(); }
});

test('a stage has one colour on every screen', {timeout: 60000}, async () => {
  const studio = await openMadeUp({scale: .05});
  try {
    const page = await studio.page(), color = (sel: string, prop = 'backgroundColor') => page.locator(sel).first().evaluate((e, p) => (getComputedStyle(e) as any)[p] as string, prop);
    const mark: Record<string, string> = {}, dot: Record<string, string> = {};
    await goTo(page, studio.base, 'today');
    for (const [stage, tone] of [['needs', 'answer'], ['resume', 'review'], ['ready', 'go'], ['submitted', 'sent']]) dot[stage] = await color(`.counts-row a[href="#applications/${stage}"] .tone-${tone}`);
    assert.equal(new Set(Object.values(dot)).size, 4, 'four stages, four colours');
    assert.equal(await color('.ring-apply .ring-track', 'stroke'), dot.submitted, 'the Apply ring is the colour of Submitted');
    mark.needs = await color('.row-mark.tone-answer');
    await goTo(page, studio.base, 'applications/needs');
    assert.equal(await color('.stages [aria-current=page] .stage-dot'), dot.needs); assert.equal(await color('.row .row-mark'), mark.needs);
    await goTo(page, studio.base, `application/${studio.jobs.needs[0]}`);
    assert.equal(await page.locator('.job-pane .pill.tone-answer').count(), 1, 'the job says it in the same colour');
    assert.deepEqual(studio.errors, []);
  } finally { await studio.close(); }
});

test('Start leads through the work one item at a time, and nothing is lost on the way', {timeout: 90000}, async () => {
  const studio = await openMadeUp();
  try {
    const page = await studio.page(), main = page.locator('#workspace-content');
    await goTo(page, studio.base, 'today');
    const size = await page.evaluate(() => { const m = document.querySelector('#workspace-content')!;
      return {controls: m.querySelectorAll('a,button,input,select,summary').length, first: m.querySelector('.row')!.getBoundingClientRect().bottom}; });
    assert.ok(size.controls < 150, `${size.controls} controls`); assert.ok(size.first < 900, 'the first step shows without scrolling');
    assert.equal(await main.locator('.row-mark').count(), 5);

    await main.getByRole('link', {name: 'Start', exact: true}).click();
    const one = main.locator('.one'), name = () => one.getByRole('heading').innerText();
    await one.getByText('1 of 60').waitFor(); const first = await name();
    await one.getByRole('button', {name: 'Later'}).click(); await one.getByText('2 of 60').waitFor(); const second = await name();
    assert.notEqual(second, first);
    // Dismissed: it leaves, the next one takes its place, and the rest of the list is one shorter.
    await one.getByRole('button', {name: 'Dismiss'}).click(); await one.getByText('2 of 59').waitFor();
    assert.notEqual(await name(), second);
    const list = main.getByRole('region', {name: /^Every one under/}); await list.locator('summary').click();
    assert.equal(await list.locator('.row-inside .row').count(), 59);
    assert.equal(await list.getByRole('button', {name: 'Snooze 3 days'}).count(), 59, 'each can still be snoozed from the list');
    assert.equal(await list.getByText(second, {exact: true}).count(), 0);

    // On to the next kind; an application opens over the step, and Back returns to it.
    await main.getByRole('link', {name: /^Next: Questions/}).click(); await page.waitForURL('**/#today/questions');
    await goTo(page, studio.base, 'today/followups');
    await one.getByRole('button', {name: 'Done', exact: true}).click(); await one.getByText('1 of 99').waitFor();
    await one.getByRole('link', {name: 'Open the job'}).click(); await page.locator('.job-pane').waitFor();
    await page.locator('.job-pane').getByText('← Back', {exact: true}).click(); await page.waitForURL('**/#today/followups');
    assert.deepEqual(studio.errors, []);
    await page.close();
  } finally { await studio.close(); }
});

test('What to know says only what your own records show, and nothing on an empty Studio', () => {
  const f = (o: object = {}) => ({all: {n: 500, replied: 1, rejected: 37, interview: 0}, cohorts: {14: {n: 240, replied: 0, pending: 257}},
    outreachByChannel: [{channel: 'email', contacted: 3, replied: 0}, {channel: 'linkedin', contacted: 253, replied: 12}], ...o});
  const keys = (x: Parameters<typeof known>[0]) => known(x).map(k => k.key), stages = (o: Record<string, number>) => ({stages: o});
  assert.deepEqual(known({}), []);
  assert.deepEqual(keys({insights: f({all: {n: 0, replied: 0, rejected: 0, interview: 0}, cohorts: {14: {n: 0, replied: 0, pending: 0}}, outreachByChannel: []}), counts: stages({resume: 1}), week: {replies: 0, interviews: 0}}), []);
  const all = known({insights: f(), counts: stages({resume: 132, needs: 58}), week: {replies: 1, interviews: 0}});
  assert.deepEqual(all.map(k => k.title), ['1 reply this week', 'People answer about 5 in 100 messages', '132 resumes wait for your approval', '257 applications can still hear back']);
  assert.equal(all[1].say, '12 of 256 so far. Employers replied to 1 of 500 applications, plus 37 rejections. No interviews yet.');
  assert.deepEqual(all.map(k => k.href), ['#insights', '#people', '#applications/resume', '#insights']);
  assert.deepEqual(keys({insights: f({outreachByChannel: [{contacted: 49, replied: 9}]})}), ['time'], 'too few messages');
  assert.deepEqual(keys({insights: f({outreachByChannel: [{contacted: 90, replied: 0}]})}), ['time'], 'no answer recorded is not proof of anything');
  assert.deepEqual(keys({insights: f({all: {n: 19, replied: 0, rejected: 0, interview: 0}})}), [], 'too few applications');
  const setup = {name: 'Chrome', href: '#setup/chrome'};
  assert.equal(known({insights: f({all: {n: 0}}), setup, counts: stages({resume: 9})})[0].href, '#setup/chrome', 'someone new: the next setup step');
  assert.equal(known({insights: f(), setup, counts: stages({resume: 9})}).find(k => k.key === 'way')!.href, '#applications/resume');
});

test('Today shows What to know with the numbers its buttons open, and a goal of 0 has no ring', {timeout: 60000}, async () => {
  const studio = await openMadeUp({scale: .3});
  try {
    const page = await studio.page(); await goTo(page, studio.base, 'today');
    const get = (path: string) => page.evaluate(async p => (await fetch(`/api/v1${p}`)).json(), path);
    const rows = page.locator('.sect').filter({has: page.getByRole('heading', {name: 'What to know'})}).locator('.row'); await rows.first().waitFor();
    const facts = {insights: await get('/insights'), counts: await get('/counts'), week: (await get('/review')).week};
    const want = known(facts); assert.ok(want.length, 'the made-up Studio has something to say');
    assert.deepEqual(await rows.locator('strong').allInnerTexts(), want.map(k => k.title));
    const way = want.find(k => k.key === 'way')!, n = parseInt(way.title);
    await rows.filter({hasText: way.title}).getByRole('link').click(); await page.waitForURL(`**/${way.href}`);
    await page.locator('.stages [aria-current=page]').filter({hasText: new RegExp(` ${n}\\s*$`)}).waitFor();
    const bare = page.locator('.sect').filter({has: page.getByRole('heading', {name: 'What to know'})}); await goTo(page, studio.base, 'today'); await rows.first().waitFor();
    assert.equal(await bare.evaluate(e => { const c = e.cloneNode(true) as HTMLElement; c.querySelectorAll('.row').forEach(r => r.remove()); document.body.append(c); const d = getComputedStyle(c).display; c.remove(); return d; }), 'none', 'no heading without rows');
    const put = (b: object) => page.evaluate(async b => (await fetch('/api/v1/deck/settings', {method: 'PUT', headers: {'content-type': 'application/json'}, body: JSON.stringify(b)})).status, b);
    assert.equal(await put({reach: 0, apply: 7}), 200); await goTo(page, studio.base, 'today');
    await page.getByRole('img', {name: /^Today: Applications \d+ of 7, Jobs picked 0 of 10$/}).waitFor();
    assert.ok((await page.locator('.stage').boundingBox())!.height < 320, 'the top stays short, so Next steps shows');
    assert.deepEqual(studio.errors, []);
  } finally { await studio.close(); }
});

test('the counts at the top of bulk review go to their part of the page', async () => {
  const studio = await openMadeUp({scale: .1});
  try {
    const page = await studio.page(); await page.setViewportSize({width: 1280, height: 600});
    await goTo(page, studio.base, 'people'); await page.evaluate(() => localStorage.setItem('studio.resume-bulk', 'on'));
    await goTo(page, studio.base, 'applications/resume');
    await page.getByRole('button', {name: /Open one by one/}).click();
    await page.waitForFunction(() => document.getElementById('bulk-out')!.getBoundingClientRect().top < 500);
    assert.equal(new URL(page.url()).hash, '#applications/resume', 'still on the same page');
  } finally { await studio.close(); }
});

// Today as steps (docs/DASHBOARD-CLEANUP.md phase 4): five next steps of different kinds, a page that stays short
// on data the size of yours, and every item's choices still there one at a time and in the folded list.
import test from 'node:test';
import assert from 'node:assert/strict';
import {nextFive} from '../../apps/web/src/today.tsx';
import {goTo, openMadeUp} from '../../ops/made-up.ts';

test('the five next steps take one of each kind before a second of any', () => {
  const kind = (k: string, n: number) => ({items: Array.from({length: n}, (_, i) => k + i)});
  assert.deepEqual(nextFive([kind('a', 90), kind('b', 1), kind('c', 2)]).map(x => x.item), ['a0', 'b0', 'c0', 'a1', 'c1']);
  assert.deepEqual(nextFive([kind('a', 2)]).map(x => x.item), ['a0', 'a1']);
  assert.deepEqual(nextFive([]), []);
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
    const list = main.locator('.step-list'); await list.locator('summary').click();
    assert.equal(await list.locator('.row').count(), 59);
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

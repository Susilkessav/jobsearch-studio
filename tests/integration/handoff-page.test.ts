// The handoff card on the job page (docs/UNIVERSAL-APPLYING.md §4.6), on a made-up Studio in a real browser.
import test from 'node:test';
import assert from 'node:assert/strict';
import {openMadeUp} from '../../ops/made-up.ts';

test('The job page: one action, each button names its job, works from the keyboard, and fits a narrow screen', async () => {
  const s = await openMadeUp({scale: 0.02});
  try {
    const id = s.jobs.needs[0], row = s.db.prepare('SELECT updated_at FROM auto_apply WHERE job_id=?').get(id) as any;
    s.db.prepare("UPDATE job_versions SET normalized_json=json_set(normalized_json,'$.url','https://job-boards.greenhouse.io/madeup/jobs/1') WHERE job_id=?").run(id);
    s.db.prepare("UPDATE auto_apply SET reason='A CAPTCHA' WHERE job_id=?").run(id);
    s.db.prepare("INSERT INTO auto_runs (id,job_id,browser,started_at,ended_at,code,detail,submit,reason) VALUES ('r1',?,'chrome',?,?,'wall','captcha','no','A CAPTCHA')").run(id, row.updated_at - 1000, row.updated_at);
    const p = await s.page(); p.setDefaultTimeout(10000); await p.setViewportSize({width: 390, height: 800}); await p.goto(`${s.base}/#application/${id}/packet`);
    const card = p.getByRole('region', {name: /Auto-apply stopped/}); await card.getByText('Solve the CAPTCHA on the page yourself').waitFor();
    assert.ok(await card.evaluate((e: Element) => e.scrollWidth <= e.clientWidth + 1), 'no sideways scrolling');
    const show = card.getByRole('button', {name: /^Show me Needs Works/}); await show.focus(); await p.keyboard.press('Enter');
    await card.getByText(/That page is gone/).waitFor(); await card.getByRole('link', {name: /Open the posting/}).waitFor();
    assert.equal(await p.getByText('Auto-apply stopped on this application').count(), 0, 'not said twice');
    assert.deepEqual(s.errors, []);
  } finally { await s.close(); }
});

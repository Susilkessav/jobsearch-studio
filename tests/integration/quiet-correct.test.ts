// Steady applying phase 1 (docs/archive/STEADY-APPLYING.md): Studio's own failures stay quiet, a board that keeps
// failing the same permanent way pauses itself, the check before Submit compares values (not page markup), and a
// question label longer than the server keeps is shortened instead of failing the Fill.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import Fastify from 'fastify';
import {chromium} from 'playwright';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {taskRoutes} from '../../apps/server/src/tasks.ts';

test('a board failing 3 times as too big pauses; rate limits never pause; the sidebar counts only yours', async () => {
  const db = database(':memory:'), store = new Store(db), app = Fastify();
  try {
    const big = store.addBoard('SpaceX', 'spacex', 'https://spacex.com/careers', 'greenhouse', {relevantOnly: true});
    const busy = store.addBoard('Acme', 'acme', 'https://acme.com/careers', 'greenhouse', {relevantOnly: true});
    const failOnce = (source: string, n: number, message: string) => {
      store.enqueue('collect', source, `k${n}`);
      const t = store.claim('t')!; assert.equal(t.entity_id, source);
      store.fail(t, message);
      db.prepare("UPDATE tasks SET due_at=0 WHERE state='queued'").run(); // retries mustn't block the next claim
      db.prepare("UPDATE tasks SET state='failed' WHERE id=?").run(t.id);
    };
    for (let n = 0; n < 2; n++) failOnce(big, n, 'Source exceeds the 10 MiB response limit.');
    assert.equal(store.source(big).access_state, 'enabled', 'two failures are not a pattern yet');
    failOnce(big, 2, 'Source exceeds the 10 MiB response limit.');
    assert.equal(store.source(big).access_state, 'paused');
    for (let n = 0; n < 4; n++) failOnce(busy, n, 'Source returned HTTP 429.');
    assert.equal(store.source(busy).access_state, 'enabled', 'a site saying slow down is retried, not paused');

    taskRoutes(app, store);
    let a = (await app.inject({url: '/api/v1/activity'})).json();
    assert.ok(a.failed >= 7); assert.equal(a.yours, 0, 'none of these is yours to do');
    store.enqueue('import', 'manual', 'https://example.com/job', {url: 'https://example.com/job'});
    const t = store.claim('t')!; store.fail(t, 'For this website, paste the job description, title, company and location.');
    a = (await app.inject({url: '/api/v1/activity'})).json();
    assert.equal(a.yours, 1, 'a link you pasted that could not be read is yours');
  } finally { await app.close(); db.close(); }
});

test('before Submit: a redrawn label passes, a changed value is named; long labels are shortened', async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const long = 'I have read the terms '.repeat(40); // 880 characters
    await page.setContent(`<form id="application-form">
      <label for="first_name">First Name</label><input id="first_name" name="first_name">
      <label for="last_name">Last Name</label><input id="last_name" name="last_name">
      <label for="email">Email</label><input id="email" name="email" type="email">
      <label for="resume">Resume</label><input id="resume" name="resume" type="file">
      <label for="long_q">${long}</label><textarea id="long_q" name="long_q"></textarea>
      <label for="pick">Pick one</label><select id="pick" name="pick"><option>${long}</option><option>Short</option></select>
      <button type="submit">Submit application</button></form>`);
    await page.addScriptTag({content: readFileSync('extension/filler.js', 'utf8')});
    const r: any = await page.evaluate(async () => {
      const w = window as any;
      (document.getElementById('first_name') as HTMLInputElement).value = 'Jane';
      const before = await w.studioScan();
      // Rendering changes are fine when the question and its required status stay the same.
      document.querySelector('label[for=first_name]')!.innerHTML = '<span>First Name</span>';
      const redrawn = w.studioFormMoved(before, await w.studioScan());
      (document.getElementById('first_name') as HTMLInputElement).value = 'Someone';
      const changed = w.studioFormMoved(before, await w.studioScan());
      return {redrawn, changed, labels: before.fields.map((f: any) => f.label.length), options: before.fields.flatMap((f: any) => f.options || []).map((o: string) => o.length)};
    });
    assert.equal(r.redrawn, '', 'a redrawn label is not a change');
    assert.match(r.changed, /^"First Name.*" changed$/, 'named, with neither value: this goes in the run record');
    assert.ok(Math.max(...r.labels) <= 600, `labels fit the server's limit: ${r.labels}`);
    assert.ok(r.options.length && Math.max(...r.options) <= 300, `answer choices fit the server's limit: ${r.options}`);
  } finally { await browser.close(); }
});

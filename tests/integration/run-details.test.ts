// What a run keeps beside its main code (docs/UNIVERSAL-APPLYING.md, phase 2): the exact reason, how far it got, what
// each field did and the page it stopped on, and never anything a field holds. Made-up pages; nothing is sent.
import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, mkdtempSync, readdirSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {chromium} from 'playwright';
import {form, gh, PAGES_DIR, world, type World} from './panel-fixture.ts';
import {autoFixture, gh as posting} from './auto-fixture.ts';
import {closeOpenRuns, lastStage, settleRuns, stagesOf} from '../../apps/server/src/auto-dispatch.ts';
import {DETAILS, detailFor, RUN_CODES, stopKind} from '../../packages/contracts/src/run-codes.ts';
import {saveStructure} from '../../apps/server/src/form-samples.ts';
import {coveredShot} from '../../apps/server/src/runner.ts';

test('Every detail belongs under a main code, and nothing decides by reading words', () => {
  for (const [d, mains] of Object.entries(DETAILS)) for (const m of mains) { assert.ok((RUN_CODES as readonly string[]).includes(m), d); assert.equal(detailFor(m, d), d); }
  assert.deepEqual([detailFor('question_open', 'captcha'), detailFor('wall', 'made_up'), detailFor('submit_unknown', 'captcha')], [null, null, 'captcha']);
  for (const c of RUN_CODES) assert.ok(['rule', 'help', 'none'].includes(stopKind(c)));
  // Every detail the extension names is one of them: a misspelt one would be dropped without a word.
  const said = [...readFileSync('extension/sidepanel.js', 'utf8').matchAll(/(?:runDetail = |detail: |'wall', |'other', )(?:[^';\n]*\? )?'([a-z_]+)'/g)].map(m => m[1]);
  assert.ok(said.length > 12, String(said)); for (const d of said) assert.ok(Object.hasOwn(DETAILS, d), d);
});

test('Every kind of ending has one record: main code, detail, reasons, how far it got, the same Submit', async () => {
  const f = await autoFixture();
  const begin = async (name: string) => { const id = await f.add(name, posting(name.toLowerCase())); await f.act(id, 'schedule'); f.clock.t += 6 * 60000; const run = await f.next(); assert.equal(run.jobId, id); return {id, run, row: () => f.run(run.runId)}; };
  const step = (r: any, stage: string) => f.post(`/auto/${r.id}/step`, {stage, runId: r.run.runId});
  try {
    // Left for you by the check: its first reason is the main code, and every one is kept.
    const a = await begin('Alpha'); await step(a, 'opened'); await step(a, 'form'); await step(a, 'filled');
    const no = await f.ready(a.run, {captcha: true, requiredOpen: 1, failed: 1, invalid: ['Email']});
    assert.match(no.why.join('; '), /1 field\(s\) failed to fill \(the page marks "Email" invalid\)/);
    await f.report(a.run, 'left_for_you', {code: 'question_open', submit: 'no', reason: no.why.join('; '), detail: 'captcha'});
    let r = a.row(); assert.deepEqual([r.code, r.detail, r.submit, lastStage(r)], ['question_open', null, 'no', 'checked'], 'a detail of another code is dropped');
    assert.deepEqual(JSON.parse(r.codes_json).sort(), ['page_invalid', 'question_open', 'wall']);
    // A wall, with the exact one; one nobody knows is dropped and the report still counts.
    const b = await begin('Beta'); await step(b, 'opened');
    await f.report(b.run, 'left_for_you', {code: 'wall', submit: 'no', detail: 'sms_or_authenticator'});
    r = b.row(); assert.deepEqual([r.code, r.detail, r.submit, lastStage(r)], ['wall', 'sms_or_authenticator', 'no', 'opened']);
    const c = await begin('Gamma'); assert.equal((await f.report(c.run, 'left_for_you', {code: 'wall', submit: 'no', detail: 'from_the_future'})).status, 200);
    assert.deepEqual([c.row().code, c.row().detail], ['wall', null]);
    // The detail only the check knew is kept when the page repeats its code.
    const d = await begin('Delta'); await f.ready(d.run, {captcha: true}); await f.report(d.run, 'left_for_you', {code: 'wall', submit: 'no'});
    assert.deepEqual([d.row().code, d.row().detail], ['wall', 'captcha']);
    // Never heard from again: how far it got is still there, and stays.
    const e = await begin('Epsilon'); await step(e, 'opened'); await step(e, 'form'); f.clock.t += 26 * 60000; settleRuns(f.store, f.clock.t);
    await step(e, 'filled'); r = e.row(); assert.deepEqual([r.code, r.submit, lastStage(r)], ['interrupted', 'no', 'form']);
    f.db.prepare("UPDATE auto_apply SET state='removed' WHERE job_id=?").run(e.id);
    // Cut off by a restart after the check cleared it.
    const g = await begin('Zeta'); const armed = await f.ready(g.run); assert.equal(armed.ok, true, JSON.stringify(armed)); await f.press(g.run, armed.dispatchId);
    closeOpenRuns(f.store, f.clock.t); r = g.row();
    assert.deepEqual([r.code, r.submit, lastStage(r), r.codes_json], ['submit_unknown', 'maybe', 'cleared', null]);
    assert.ok(stagesOf(r).checked! <= stagesOf(r).cleared!); assert.ok(r.browser && r.started_at <= r.ended_at);
    assert.equal((f.db.prepare('SELECT count(*) n FROM auto_runs').get() as any).n, 6, 'one record each');
  } finally { await f.close(); }
});

const URL1 = gh('acme');
const on = (name: string, body: string, f: (w: World, id: string) => Promise<void>) => test(name, async () => {
  const b = await chromium.launch(), w = await world(b, {pages: {[URL1]: body}});
  rmSync(PAGES_DIR, {recursive: true, force: true});
  try { const id = await w.add('Acme', URL1); await w.schedule(id); await w.finish((await w.look())!); await f(w, id); }
  catch (e) { console.log(`LOG ${w.log.slice(-30).join(' | ')}`); throw e; } finally { await w.close(); await b.close(); }
});

on('One blank and one bad email: one open question and one invalid field, by name, with no value kept',
  form({extra: '<label for="q1">Why this team?</label><input id="q1" required><p id="email-error" hidden></p>',
    more: `<script>{ const e = document.getElementById('email'), p = document.getElementById('email-error'); e.setAttribute('aria-describedby', 'email-error');
      e.addEventListener('input', () => { e.setAttribute('aria-invalid', 'true'); p.hidden = false; p.textContent = e.value + ' is not allowed: use a "work" address, not 5551234567'; }); }</script>`}), async (w, id) => {
    const asked = w.of('/ready$')[0].body, fill = w.of('/fill-log$').at(-1)!.body.summary.fields as any[], by = (l: RegExp) => fill.find(x => l.test(x.label));
    assert.deepEqual([asked.requiredOpen, asked.failed, asked.invalid], [1, 1, ['Email']]);
    assert.deepEqual([by(/team/).state, by(/^Email/).state, by(/^First/).state, by(/^First/).read, by(/Resume/).kind], ['empty', 'invalid', 'ok', 'held', 'file']);
    assert.equal(by(/^Email/).error, 'is not allowed: use a (…) address, not #');
    const kept = (w.db.prepare("SELECT details_json d FROM job_events WHERE job_id=? AND kind='autofill' ORDER BY rowid DESC LIMIT 1").get(id) as any).d;
    assert.equal(JSON.parse(kept).summary.fields.length, fill.length); assert.doesNotMatch(kept, /alex@|"value"/i);
    assert.deepEqual([w.run(id).submit, lastStage(w.run(id))], ['no', 'checked']);
  });

on('A run that finds no form keeps the page\'s structure; one that stops on a question does not', '<h1>Careers</h1><p>Hello Alex, call 6175550100</p><button>Start here</button>', async (w, id) => {
  assert.equal(w.run(id).code, 'form_not_found', w.run(id).reason);
  const files = readdirSync(PAGES_DIR); assert.equal(files.length, 1);
  const text = readFileSync(join(PAGES_DIR, files[0]), 'utf8'); assert.match(text, /button \| Start here/); assert.doesNotMatch(text, /6175550100|Hello/);
});
on('A question left open is expected: no page is kept', form({extra: '<label for="q1">Why this team?</label><input id="q1" required>'}), async (w, id) => {
  assert.equal(w.run(id).code, 'question_open'); assert.equal(existsSync(PAGES_DIR), false);
});

test('Values in text, attributes, scripts, choices and shadow DOM are gone from a kept page, and from the picture after Submit', async () => {
  const b = await chromium.launch(), dir = mkdtempSync(join(tmpdir(), 'run-details-'));
  try {
    const page = await b.newPage(); const secret = 'Zanzibar-Secret';
    const body = (v: string) => `<style>* { font: 14px monospace }</style><script>window.data = "${v}"</script><h2>Applying as ${v}</h2><h3>About you</h3><p>${v}</p>
      <form data-user="${v}" class="${v}"><label for="a">City</label><input id="a" value="${v}" title="${v}"><label><input type="radio" name="g" checked> Male</label>
      <button aria-haspopup="listbox" id="state">${v}</button><select id="s"><option>Other</option><option selected>${v}</option></select><textarea id="t">${v}</textarea><div id="host"></div></form>`;
    const load = async (v: string) => { await page.setContent(body(v)); await page.evaluate(x => { document.getElementById('host')!.attachShadow({mode: 'open'}).innerHTML = `<label for="z">Nickname</label><input id="z" value="${x}"><button>Save ${x}</button>`; }, v); };
    await load(secret); await page.evaluate(readFileSync('extension/filler.js', 'utf8'));
    const got = await page.evaluate(() => (globalThis as any).studioStructure(['Casablanca'])), all = got.lines.join('\n');
    assert.doesNotMatch(all, /Zanzibar|checked/i); assert.match(all, /label for="a" \| City/); assert.match(all, /#shadow/); assert.match(all, /Nickname/); assert.match(all, /h2 \| Applying as \[value\]/);
    // Your own details the page showed elsewhere go on the server; the same controls are kept once.
    const me = {name: {full: 'Ada Example', first: 'Ada', last: 'Example'}, contact: {email: 'ada@example.org', phone: '6175550100'}};
    const lines = ['h2 | Welcome Ada Example', 'a href | ada@example.org', 'button | Call 617-555-0100', 'input id="q_12345678"'];
    const one = saveStructure([{host: 'jobs.example.com', lines}], me, dir), text = readFileSync(join(dir, one.file), 'utf8');
    assert.doesNotMatch(text, /Ada|ada@|617|12345678/);
    assert.equal(saveStructure([{host: 'jobs.example.com', lines: ['h2 | Other words', ...lines.slice(1)]}], me, dir).file, '', 'one file per layout');
    // Two pages that differ only in your details give the same picture (but for a button's edge, one pixel wide), and
    // without the covers they don't: every place that shows them is covered.
    const shots: string[] = [];
    for (const v of ['Adaadaadaada', 'Bobbobbobbob']) { await load(v); const file = join(dir, `${v}.png`); await coveredShot(page, file, {name: {first: v}});
      shots.push(readFileSync(file).toString('base64'), (await page.screenshot({fullPage: true})).toString('base64')); }
    const differ = (a: string, c: string) => page.evaluate(`(async () => { const px = await Promise.all(${JSON.stringify([a, c])}.map(async s => { const i = new Image(); i.src = 'data:image/png;base64,' + s; await i.decode();
      const k = document.createElement('canvas'); k.width = i.width; k.height = i.height; const x = k.getContext('2d'); x.drawImage(i, 0, 0); return x.getImageData(0, 0, i.width, i.height).data; }));
      let n = 0; for (let i = 0; i < px[0].length; i += 4) if (Math.abs(px[0][i] - px[1][i]) > 20) n++; return n; })()`) as Promise<number>;
    const covered = await differ(shots[0], shots[2]), plain = await differ(shots[1], shots[3]);
    assert.ok(covered < 60 && plain > 500, `${covered} covered, ${plain} not`);
  } finally { await b.close(); rmSync(dir, {recursive: true, force: true}); }
});

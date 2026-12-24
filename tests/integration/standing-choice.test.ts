// Universal applying 0.7: saving a sensitive answer ticked "Fill this on every form" by default, and the server took
// any allow. A standing approval now needs your own tick and a flag that says so. One that disagrees with your profile,
// or no longer covers what it did, is listed in Settings; nothing is converted or deleted.
import {useAuthorization} from '../fixtures/answers/use-profile.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import {build} from 'vite';
import {chromium} from 'playwright';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {autoRoutes} from '../../apps/server/src/auto.ts';
import {saveAnswers} from '../../apps/server/src/forms.ts';
import {heldAnswer, norm} from '../../apps/server/src/answers.ts';

test('an approval for every form needs the flag, agrees with your profile, and can always be taken back', async () => {
  useAuthorization('Yes', 'Yes');
  const db = database(':memory:'), store = new Store(db), app = Fastify(); autoRoutes(app, store);
  const save = (l: string, a: string) => db.prepare("INSERT INTO profile_answers (id,question_key,question_text,answer_text,source,confirmed,updated_at) VALUES (?,?,?,?,'user',1,1)").run(l, norm(l), l, a);
  const put = async (question: string, b: object) => { const r = await app.inject({method: 'PUT', url: '/api/v1/auto/answers', payload: {question, ...b}}); return [r.statusCode, r.json().error || r.json().message || '']; };
  const rows = () => db.prepare('SELECT question_key, question_text, answer_text FROM auto_answers ORDER BY question_text').all() as any[];
  const q = 'Will you now or in the future require sponsorship?';
  try {
    save(q, 'Yes');
    assert.equal((await put(q, {allow: true}))[0], 400, 'saving is not choosing'); assert.equal((await put(q, {allow: true, everyForm: false}))[0], 400);
    assert.deepEqual(rows(), []);
    assert.equal((await put(q, {allow: true, everyForm: true, expectedValue: 'No'}))[0], 409);
    assert.deepEqual(rows(), [], 'a stale displayed value grants nothing');
    assert.equal((await put(q, {allow: true, everyForm: true, expectedValue: 'Yes'}))[0], 200); assert.equal(rows().length, 1);
    // Conflicting, two ways to read, or one job's own answer: refused, with nothing saved.
    for (const [l, a] of [['Will you require sponsorship in the future?', 'No'], ['Are you authorized to work in the U.S. without sponsorship?', 'Yes'], ['Are you authorized to work in that country?', 'Yes'],
      ['Can you commute to Austin?', 'Yes'], ["Today's date", '11/30/2026'], ['What is your desired salary?', 'Yes']]) {
      save(l, a); assert.equal((await put(l, {allow: true, everyForm: true}))[0], 409, l);
    }
    assert.equal(rows().length, 1);
    assert.equal((await put(q, {allow: false}))[0], 200); assert.deepEqual(rows(), [], 'no flag to take one back');

    // Approved before this change. Listed with the reason; the rows stay exactly as they were.
    const old: [string, string, string][] = [['sponsorship:future', 'Will you require sponsorship in the future?', 'No'], ['onsite', 'Can you commute to Austin?', 'Yes'],
      [norm('Are you authorized to work in that country?'), 'Are you authorized to work in that country?', 'Yes'], ['sponsorship:now', 'Will you require visa sponsorship?', 'Yes'],
      ['slot:gender', 'Do you identify as transgender?', 'No'], ['slot:race', 'Race', 'Decline to self-identify'], ['work_auth_now', 'Are you legally authorized to work in the US?', 'Yes']];
    for (const r of old) db.prepare('INSERT INTO auto_answers (question_key,question_text,answer_text,approved_at) VALUES (?,?,?,1)').run(...r);
    const before = JSON.stringify(rows()), c = (await app.inject({url: '/api/v1/auto/answers/candidates'})).json();
    const why = Object.fromEntries(c.review.map((x: any) => [x.question_text, x.why]));
    assert.match(why['Will you require sponsorship in the future?'], /doesn't match/);
    for (const l of ['Can you commute to Austin?', 'Are you authorized to work in that country?']) assert.match(why[l], /one job at a time/);
    for (const l of ['Will you require visa sponsorship?', 'Do you identify as transgender?']) assert.match(why[l], /covers less/);
    assert.equal(c.review.length, 5, 'declining and an ordinary approval are fine');
    assert.equal(JSON.stringify(rows()), before);
    for (const [, l] of old) assert.equal((await put(l, {allow: false}))[0], 200);
    assert.deepEqual(rows(), [], 'each can be taken back, under whatever key it was saved');
  } finally { await app.close(); db.close(); }
});

test('an answer saved for one job is approved for that job only', async () => {
  useAuthorization('Yes', 'Yes');
  const db = database(':memory:'), store = new Store(db);
  const add = async (n: string) => { store.enqueue('import', 'manual', n, {url: `https://careers.example.com/jobs/${n}`, title: 'Data Engineer', company: n, location: 'Boston, MA', text: 'Python'});
    await new Worker(store).run(store.claim('t')!); return store.jobs().find(j => j.company === n)!.id; };
  try {
    const [a, b] = [await add('Acme'), await add('Beta')], f = {id: 'q', label: 'Gender', value: 'Male'};
    saveAnswers(store, a, [f]);
    assert.equal(heldAnswer(store, a, f), null);
    assert.match(heldAnswer(store, b, f)!, /isn't approved/);
  } finally { db.close(); }
});

test('Needs you and the sweep: nothing is ticked for you, and only your tick is sent', async () => {
  const bundle: any = await build({configFile: 'apps/web/vite.config.ts', logLevel: 'silent', build: {write: false, modulePreload: false}});
  const files = new Map<string, any>(bundle.output.map((f: any) => ['/' + f.fileName, f]));
  const all = ['Gender', 'Race'].map((label, i) => ({key: `k${i}`, label, sensitive: true, eeo: true, page: false, type: 'text', value: null, source: i ? 'answer' : null, jobs: [{jobId: 'a', company: 'Acme', title: 'SWE', fieldId: `f${i}`}]}));
  const allowed: any[] = []; const questions = all;
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.route('http://studio.test/**', async route => {
      const u = new URL(route.request().url());
      if (u.pathname === '/api/v1/auto/answers') { allowed.push(route.request().postDataJSON()); return route.fulfill({json: {ok: true}}); }
      if (u.pathname === '/api/v1/needs/answer') return route.fulfill({json: {saved: 1, left: []}});
      if (u.pathname === '/api/v1/needs') return route.fulfill({json: {applications: 1, accounts: [], questions}});
      if (u.pathname === '/api/v1/applications') return route.fulfill({json: {applications: []}});
      if (u.pathname === '/api/v1/events') return route.fulfill({contentType: 'text/event-stream', body: 'retry: 600000\n\n'});
      if (u.pathname.startsWith('/api/')) return route.fulfill({status: 503, json: {error: 'Unavailable in fixture'}});
      const f = files.get(u.pathname === '/' ? '/index.html' : u.pathname); if (!f) return route.abort();
      return route.fulfill({contentType: f.fileName.endsWith('.js') ? 'text/javascript' : f.fileName.endsWith('.css') ? 'text/css' : 'text/html', body: f.code ?? Buffer.from(f.source)});
    });
    await page.goto('http://studio.test/#applications/questions');
    const run = async (region: string) => {
      const box = page.getByRole('region', {name: region}); await box.getByLabel('Gender', {exact: true}).waitFor();
      const ticks = box.getByRole('checkbox', {name: /matching questions on future forms/});
      assert.deepEqual([await ticks.count(), await ticks.nth(0).isChecked(), await ticks.nth(1).isChecked()], [2, false, false], region);
      await box.getByLabel('Gender', {exact: true}).fill('Male'); await box.getByLabel('Race', {exact: true}).fill('Asian');
      await ticks.nth(1).check();
      await box.getByRole('button', {name: /^Save (all )?2 answers/}).click();
      await box.getByText(/^Saved 2 answers/).waitFor();
      assert.deepEqual(allowed.splice(0), [{question: 'Race', allow: true, everyForm: true, expectedValue: 'Asian'}], region);
    };
    await run('Needs you');
    await page.getByRole('button', {name: 'Start the answer sweep'}).click();
    await run('Answer sweep');
  } finally { await browser.close(); }
});

// on a sensitive wording that reads two ways, Save was a save that still waited for a second OK, so it looked
// like nothing happened ("I tried to fill and save but it wasn't saving"). Save is now the OK on the jobs listed.
test('Needs you: Save on a two-way wording gives the OK in one press', async () => {
  const bundle: any = await build({configFile: 'apps/web/vite.config.ts', logLevel: 'silent', build: {write: false, modulePreload: false}});
  const files = new Map<string, any>(bundle.output.map((f: any) => ['/' + f.fileName, f]));
  let questions: any[] = [{key: 'auth-without', label: 'Are you legally authorized to work in the U.S. without current or future sponsorship?', sensitive: true, eeo: false,
    page: false, type: 'select', options: ['Yes', 'No'], value: null, source: null, jobs: [{jobId: 'a', company: 'AssemblyAI', title: 'FDE', fieldId: 'f1'}],
    note: 'This wording can be read two ways (authorized today, or sponsorship later). Check what it asks. If your saved answer is right for this job, OK it on the job\'s Questions step in Studio.'}];
  const oks: any[] = [], saves: any[] = [];
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.route('http://studio.test/**', async route => {
      const u = new URL(route.request().url());
      if (u.pathname === '/api/v1/needs/ok') { oks.push(route.request().postDataJSON()); questions = []; return route.fulfill({json: {ok: true, okd: 1, left: [], restarted: 0}}); }
      if (u.pathname === '/api/v1/needs/answer') { saves.push(route.request().postDataJSON()); return route.fulfill({json: {saved: 1, left: []}}); }
      if (u.pathname === '/api/v1/needs') return route.fulfill({json: {applications: 1, accounts: [], questions}});
      if (u.pathname === '/api/v1/applications') return route.fulfill({json: {applications: []}});
      if (u.pathname === '/api/v1/events') return route.fulfill({contentType: 'text/event-stream', body: 'retry: 600000\n\n'});
      if (u.pathname.startsWith('/api/')) return route.fulfill({status: 503, json: {error: 'Unavailable in fixture'}});
      const f = files.get(u.pathname === '/' ? '/index.html' : u.pathname); if (!f) return route.abort();
      return route.fulfill({contentType: f.fileName.endsWith('.js') ? 'text/javascript' : f.fileName.endsWith('.css') ? 'text/css' : 'text/html', body: f.code ?? Buffer.from(f.source)});
    });
    await page.goto('http://studio.test/#applications/questions');
    const box = page.getByRole('region', {name: 'Needs you'});
    await box.getByText(/Save counts as your OK on this job/).waitFor();
    await box.getByRole('combobox').first().selectOption('No');
    await box.getByRole('button', {name: /^Save/}).click();
    for (let t = 0; t < 50 && !oks.length; t++) await page.waitForTimeout(100);
    await box.waitFor({state: 'detached'}); // nothing left to answer: the card is gone
    assert.deepEqual(oks, [{key: 'auth-without', value: 'No'}], 'Save gave the OK');
    assert.deepEqual(saves, [], 'not a save that still waits');
  } finally { await browser.close(); }
});

// 28 of 53 unticked answers couldn't be ticked and only the hover text said why, so the list looked broken.
test('Settings: a locked answer shows its reason, and a tick that fails says so beside its box', async () => {
  const bundle: any = await build({configFile: 'apps/web/vite.config.ts', logLevel: 'silent', build: {write: false, modulePreload: false}});
  const files = new Map<string, any>(bundle.output.map((f: any) => ['/' + f.fileName, f]));
  const one = (key: string, name: string, answer_text: string, problem: string | null) => ({key, name, question_text: name, answer_text, wordings: 1, allowed: false, allowedAnswer: null, problem});
  const answers = [one('hourly', 'Hourly pay?', '90000', 'This asks for pay in another period.'), one('vet', 'Are you a veteran?', 'No', null)];
  const browser = await chromium.launch(); let refuse = true;
  try {
    const page = await browser.newPage();
    await page.route('http://studio.test/**', async route => {
      const u = new URL(route.request().url());
      if (u.pathname === '/api/v1/auto/answers/candidates') return route.fulfill({json: {answers, review: []}});
      if (u.pathname === '/api/v1/auto/answers') {
        if (refuse) return route.fulfill({status: 409, json: {error: 'The saved answer changed.'}});
        answers[1].allowed = true; return route.fulfill({json: {ok: true}});
      }
      if (u.pathname === '/api/v1/auto') return route.fulfill({json: {mode: 'off', submitPaused: null, cap: 1, companyCap: 1, standing: false, prepare: 'ask', runner: 'chrome', today: 0, queue: [], answers: []}});
      if (u.pathname === '/api/v1/events') return route.fulfill({contentType: 'text/event-stream', body: 'retry: 600000\n\n'});
      if (u.pathname.startsWith('/api/')) return route.fulfill({status: 503, json: {error: 'Unavailable in fixture'}});
      const f = files.get(u.pathname === '/' ? '/index.html' : u.pathname); if (!f) return route.abort();
      return route.fulfill({contentType: f.fileName.endsWith('.js') ? 'text/javascript' : f.fileName.endsWith('.css') ? 'text/css' : 'text/html', body: f.code ?? Buffer.from(f.source)});
    });
    await page.goto('http://studio.test/#rules');
    const list = page.getByRole('region', {name: 'Sensitive answers Studio may fill without asking'});
    await list.getByText('0 of 2 allowed · 1 locked, each with its reason').click();
    await list.getByText('Locked: This asks for pay in another period.').waitFor();
    assert.equal(await list.getByRole('checkbox', {name: /Hourly pay/}).isDisabled(), true, 'still locked');
    const vet = list.getByRole('checkbox', {name: /veteran/});
    await vet.click();
    assert.match(await list.locator('label', {hasText: 'veteran'}).getByRole('alert').innerText(), /Not saved: The saved answer changed\./);
    assert.equal(await vet.isChecked(), false);
    refuse = false; await vet.click();
    await list.getByText('1 of 2 allowed').waitFor();
    assert.deepEqual([await vet.isChecked(), await list.getByRole('alert').count()], [true, 0]);
  } finally { await browser.close(); }
});

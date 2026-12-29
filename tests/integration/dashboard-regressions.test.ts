import {readFileSync} from 'node:fs';
import test, {before, after} from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'vite';
import {chromium, type Browser, type Route} from 'playwright';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {createApp} from '../../apps/server/src/api.ts';
import {enroll} from '../../apps/server/src/auto.ts';

let browser: Browser;
let files: Map<string, any>;
before(async () => {
  const bundle: any = await build({configFile: 'apps/web/vite.config.ts', logLevel: 'silent',
    build: {write: false, modulePreload: false}});
  files = new Map(bundle.output.map((f: any) => ['/' + f.fileName, f]));
  browser = await chromium.launch();
});
after(async () => { await browser?.close(); });

type Handler = (route: Route) => Promise<unknown>;
async function dashboard(hash: string, handlers: Record<string, Handler> = {}) {
  const page = await browser.newPage();
  await page.addInitScript(() => {
    (window as any).EventSource = class {
      onmessage: any;
      constructor() {
        (window as any).studioChange = (change: object) => this.onmessage?.({data: JSON.stringify(change)});
        (window as any).studioRefresh = () => (window as any).studioChange({kind: 'reconnect', at: Date.now()});
      }
    };
  });
  const common: Record<string, any> = {
    '/applications': {applications: []}, '/auto': {mode: 'trial', queue: []},
    '/sources': {sources: []}, '/stats': {total: 0, inbox: 0}, '/flip': {cards: []},
    '/deck/progress': {jobs: [], appliedToday: 0}, '/needs': {questions: [], accounts: [], applications: 0},
    '/review': {stalled: [], unapplied: [], week: {submitted: 0, sent: 0, replies: 0, interviews: 0}},
    '/resume/mode': {mode: 'truthful'},
  };
  await page.route('http://studio.test/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (handlers[path]) { await handlers[path](route); return; }
    if (/^\/api\/v1\/jobs\/[^/]+\/resume\/check$/.test(path)) return route.fulfill({json: {token: path.split('/')[4]}});
    if (/^\/api\/v1\/jobs\/[^/]+\/draft\.pdf$/.test(path)) return route.fulfill({contentType: 'application/pdf', body: readFileSync('tests/fixtures/kb/examples/data_engineer_example.pdf')});
    if (path.startsWith('/api/v1/') && common[path.slice(7)]) return route.fulfill({json: common[path.slice(7)]});
    if (path.startsWith('/api/')) return route.fulfill({status: 503, json: {error: 'Unavailable in fixture'}});
    const f = files.get(path === '/' ? '/index.html' : path);
    if (!f) return route.abort();
    return route.fulfill({body: f.code ?? f.source,
      contentType: /\.m?js$/.test(path) ? 'text/javascript' : path.endsWith('.css') ? 'text/css' : 'text/html'});
  });
  await page.goto('http://studio.test/' + hash);
  return page;
}

const resume = (jobId: string, company: string) => ({jobId, company, title: 'Data Engineer', userRevision: 1,
  fit: 80, ok: true, fails: [], warnings: [], texSha256: jobId.repeat(16), mode: 'truthful', writing: false});
const flip = (jobId: string, company: string) => ({jobId, company, title: 'Data Engineer',
  resume: {texSha256: jobId.repeat(16), reworded: [], ok: true, fails: [], mode: 'truthful'},
  letter: null, packet: null, answers: {reused: 0, fresh: []}});

test('duplicate comparison shows approval ownership, keeps a failed decision reviewable, and opens the retained application',async()=>{
  const jobs=['own','ad'].map(id=>({id,company:'Example',title:'Engineer',url:`https://${id}.example/jobs/1`,
    location:'United States',userState:'seen',userRevision:1,reasons:[],description:'A saved posting',firstSeenAt:1}));
  const comparison={left:jobs[0],right:jobs[1],keepId:'ad',revision:'a'.repeat(64),exact:false,blocked:null,
    evidence:'Company and title match; the addresses do not prove this is the same opening.',
    work:jobs.map(j=>({id:j.id,approvedResumes:j.id==='ad'?1:0,savedAnswers:0,historyEvents:2}))};
  let attempts=0;
  const page=await dashboard('#application/own/duplicates',{
    '/api/v1/jobs/own':r=>r.fulfill({json:{job:jobs[0]}}),
    '/api/v1/jobs/ad':r=>r.fulfill({json:{job:jobs[1],canonicalId:'ad'}}),
    '/api/v1/jobs/own/duplicates':r=>r.fulfill({json:{candidates:[comparison],reconciled:[]}}),
    '/api/v1/jobs/ad/duplicates':r=>r.fulfill({json:{candidates:[],reconciled:[{id:'own'}]}}),
    '/api/v1/duplicates/resolve':r=>{
      assert.deepEqual(r.request().postDataJSON(),{left:'own',right:'ad',revision:'a'.repeat(64),decision:'same'});
      return ++attempts===1 ? r.fulfill({status:409,json:{error:'The jobs changed while you reviewed them.'}})
        : r.fulfill({json:{ok:true,canonicalId:'ad'}});
    },
  });
  try{
    await page.getByText(/1 approved resume\(s\)/).waitFor();
    const same=page.getByRole('button',{name:'Same opening · reconcile',exact:true});
    await same.click();await page.getByRole('alert').filter({hasText:'The jobs changed while you reviewed them.'}).waitFor();
    assert.equal(await same.isEnabled(),true);
    await same.click();await page.waitForURL('**/#application/ad');
    await page.getByText('Duplicate records reconciled',{exact:true}).waitFor();
  }finally{await page.close();}
});

test('cover drafting distinguishes failed checks from a checked recorded-wording fallback', async () => {
  let attempts = 0;
  const state = {text: null, textSha: null, checks: null, approved: null, asked: 'optional', writing: false};
  const page = await dashboard('#application/letter/cover', {
    '/api/v1/jobs/letter': route => route.fulfill({json: {job: {id: 'letter', company: 'Example', title: 'Engineer',
      userState: 'seen', userRevision: 1, description: '', reasons: [], firstSeenAt: Date.now()}}}),
    '/api/v1/jobs/letter/cover': route => route.fulfill({json: state}),
    '/api/v1/jobs/letter/cover/draft': route => route.fulfill({json: {text: 'A draft to review', textSha: 'new',
      fallback: ++attempts > 1, checks: {words: 5, warnings: [], fails: attempts === 1 ? ['✗ [C-28] Unsupported claim'] : []}}}),
  });
  try {
    await page.getByRole('button', {name: 'Write from my facts', exact: true}).click();
    await page.getByRole('status').filter({hasText: 'The draft needs corrections before approval.'}).waitFor();
    assert.equal(await page.getByRole('button', {name: 'Approve letter', exact: true}).isDisabled(), true);
    assert.equal(await page.getByText(/Drafted from your facts/).count(), 0);
    await page.getByRole('button', {name: 'Redraft', exact: true}).click();
    await page.getByRole('status').filter({hasText: 'A shorter draft using your recorded fact wording is ready for review.'}).waitFor();
    assert.equal(await page.getByRole('button', {name: 'Approve letter', exact: true}).isEnabled(), true);
    assert.equal(await page.getByText('Approved ✓', {exact: true}).count(), 0);
  } finally { await page.close(); }
});

test('Apply yourself Skip dismisses the job, survives refresh, and supports revision-checked Undo', async () => {
  const db = database(':memory:'), store = new Store(db);
  store.enqueue('import', 'manual', 'skip-ad', {title: 'Data Engineer', company: 'Skip Example',
    location: 'Boston, MA', text: 'Python and SQL.', url: 'https://www.linkedin.com/jobs/view/123456789'});
  await new Worker(store).run(store.claim('test')!);
  const job = store.jobs()[0], app = await createApp(store), writes: string[] = [];
  await app.inject({method: 'PUT', url: '/api/v1/auto/settings', payload: {mode: 'trial'}});
  enroll(store, job.id, 'APPLY'); store.event(job.id, 'prepare_queued', {});
  const proxy: Handler = async route => {
    const request = route.request(), method = request.method();
    if (method !== 'GET') writes.push(new URL(request.url()).pathname);
    const response = await app.inject({method: method as any, url: new URL(request.url()).pathname,
      ...(method !== 'GET' ? {payload: request.postDataJSON()} : {})});
    await route.fulfill({status: response.statusCode, body: response.body, contentType: 'application/json'});
  };
  await app.inject({url: '/api/v1/auto'});
  const page = await dashboard('#applications/yourself', Object.fromEntries([
    '/api/v1/applications', '/api/v1/auto', `/api/v1/jobs/${job.id}`, `/api/v1/jobs/${job.id}/user-state`,
  ].map(path => [path, proxy])));
  try {
    await page.getByRole('link', {name: job.title, exact: true}).waitFor();
    assert.equal(await page.getByRole('button', {name: 'Remove from Auto-apply', exact: true}).count(), 0);
    await page.getByText('More', {exact: true}).click();
    await page.getByRole('button', {name: 'Skip job', exact: true}).click();
    await page.getByRole('link', {name: job.title, exact: true}).waitFor({state: 'detached'});
    assert.equal(store.job(job.id)!.userState, 'dismissed');
    assert.deepEqual(writes, [`/api/v1/jobs/${job.id}/user-state`]);
    await page.evaluate(() => (window as any).studioRefresh());
    assert.equal((await app.inject({url: '/api/v1/applications'})).json().applications.length, 0);
    await page.locator('.toasts').getByRole('button', {name: 'Undo', exact: true}).click();
    await page.locator('.toasts').getByText('Undone.', {exact: true}).waitFor();
    assert.equal(store.job(job.id)!.userState, job.userState);
    assert.equal(store.job(job.id)!.userRevision, job.userRevision + 2);
  } finally { await page.close(); await app.close(); db.close(); }
});

test('resume and flip shortcuts ignore job panes, resume studios, dialogs, links, and repeated keys', async () => {
  const writes: string[] = [];
  const record: Handler = async route => { writes.push(new URL(route.request().url()).pathname); await route.fulfill({json: {ok: true}}); };
  const page = await dashboard('#applications/resume', {
    '/api/v1/resumes/queue': route => route.fulfill({json: {items: [resume('alpha', 'Alpha')]}}),
    '/api/v1/flip': route => route.fulfill({json: {cards: [flip('alpha', 'Alpha')]}}),
    '/api/v1/jobs/alpha/resume/link': record, '/api/v1/jobs/alpha/user-state': record,
    '/api/v1/flip/alpha/approve': record,
    '/api/v1/jobs/other': route => route.fulfill({json: {job: {id: 'other', company: 'Other', title: 'Other job',
      userRevision: 1, userState: 'seen', description: '', firstSeenAt: Date.now(), reasons: []}}}),
  });
  try {
    await page.getByRole('button', {name: 'Start', exact: true}).click();
    await page.evaluate(() => { location.hash = '#application/other'; });
    await page.getByRole('complementary', {name: 'Job'}).getByRole('heading', {name: 'Other job'}).click();
    await page.keyboard.press('u'); await page.keyboard.press('n'); await page.keyboard.press('Enter');
    await page.evaluate(() => {
      history.replaceState(null, '', '#applications/resume');
      document.body.dispatchEvent(new KeyboardEvent('keydown', {key: 'u', bubbles: true}));
      history.replaceState(null, '', '#application/other');
    });
    await page.getByRole('button', {name: 'Close the job (Esc)'}).click();
    await page.getByRole('complementary', {name: 'Job'}).waitFor({state: 'detached'});
    await page.keyboard.press('ControlOrMeta+k');
    await page.getByRole('dialog', {name: 'Command palette'}).waitFor();
    await page.evaluate(() => document.body.dispatchEvent(new KeyboardEvent('keydown', {key: 'u', bubbles: true})));
    await page.getByLabel('Go to or search').focus();
    await page.keyboard.press('Escape');
    await page.getByRole('dialog', {name: 'Command palette'}).waitFor({state: 'hidden'});
    const link = page.getByRole('link', {name: 'Open the job', exact: true});
    await link.focus();
    await page.evaluate(() => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', {key: 'Enter', bubbles: true})));
    await page.evaluate(() => {
      for (const key of ['u', 'n', 'Enter']) document.body.dispatchEvent(new KeyboardEvent('keydown', {key, repeat: true, bubbles: true}));
      history.replaceState(null, '', '#review/other');
      document.body.dispatchEvent(new KeyboardEvent('keydown', {key: 'u', bubbles: true}));
      history.replaceState(null, '', '#applications/resume');
    });
    assert.deepEqual(writes, [], 'no approval or dismissal while another surface owns the keys');
    await page.getByRole('heading', {name: 'Review resumes', exact: true}).click();
    await page.evaluate(() => (document.activeElement as HTMLElement)?.blur());
    await page.getByText('Ready to approve', {exact: true}).waitFor();
    await Promise.all([page.waitForRequest('**/jobs/alpha/resume/link', {timeout: 3000}), page.keyboard.press('u')]);
    assert.deepEqual(writes, ['/api/v1/jobs/alpha/resume/link'], 'the visible queue still supports U');
  } finally { await page.close(); }
});

test('Pipeline search filters both resume approval panels and batch approvals', async () => {
  const linked: string[] = [];
  let submits = 0;
  let batch: any = {id: null, items: []};
  const drafts = [resume('beta', 'Beta'), resume('alpha', 'Alpha'), resume('alpha2', 'Alpha')]
    .map(row => ({...row, reviewVersion: 'version'}));
  const page = await dashboard('#applications/resume', {
    '/api/v1/resumes/queue': route => route.fulfill({json: {items: drafts.filter(row => !linked.includes(row.jobId))}}),
    '/api/v1/resumes/bulk': route => route.fulfill({json: {wordings: [], items: drafts.filter(row => !linked.includes(row.jobId))
      .map(row => ({...row, newWordings: [], eligible: true}))}}),
    '/api/v1/flip': route => route.fulfill({json: {cards: [flip('beta', 'Beta'), flip('alpha', 'Alpha')]}}),
    '/api/v1/resumes/batch': route => {
      if (route.request().method() === 'GET') return route.fulfill({json: batch});
      const {id, items} = route.request().postDataJSON();
      submits++;
      batch = {id, items: items.map((x: any) => ({batch_id: id, job_id: x.jobId, company: 'Alpha',
        title: 'Data Engineer', tex_sha: x.texSha256, review_version: x.reviewVersion, state: 'pending', reason: null}))};
      return route.fulfill({json: batch});
    },
  });
  try {
    await page.locator('.resume-queue').getByText('Beta · Data Engineer', {exact: true}).waitFor();
    const search = page.getByLabel('Find an application');
    await search.fill('Alpha');
    await page.locator('.resume-queue').getByText('Alpha · Data Engineer', {exact: true}).waitFor();
    await page.getByRole('button', {name: 'Start', exact: true}).click();
    await page.getByRole('region', {name: 'Approve one card at a time'}).getByText('Alpha · Data Engineer', {exact: true}).waitFor();
    assert.equal(await page.getByText('Beta · Data Engineer', {exact: true}).count(), 0);
    await page.getByRole('button', {name: 'Review in bulk', exact: true}).click();
    await page.getByText('Alpha · 2 drafts', {exact: true}).waitFor();
    assert.equal(await page.getByText('Beta · 1 draft', {exact: true}).count(), 0);
    await page.getByText('2 of 2 ticked', {exact: true}).waitFor();
    await page.getByRole('button', {name: 'Approve 2 resumes', exact: true}).click();
    const pending = page.getByText('Bulk approval · 0 approved · 0 changed · 0 failed · 2 remaining', {exact: true});
    await pending.waitFor();
    for (const item of batch.items) { item.state = 'approved'; linked.push(item.job_id); }
    await page.getByText('Bulk approval · 2 approved · 0 changed · 0 failed · 0 remaining', {exact: true}).waitFor();
    assert.equal(submits, 1);
    assert.deepEqual(linked.sort(), ['alpha', 'alpha2']);
    await page.getByRole('button', {name: 'One at a time', exact: true}).click();
    await search.fill('Nobody');
    await page.getByText('No applications match your search here.', {exact: true}).waitFor();
    assert.equal(await page.getByRole('button', {name: 'Approve resume', exact: true}).count(), 0);
    assert.equal(await page.getByRole('button', {name: 'Approve and run', exact: true}).count(), 0);
    await search.fill('Beta');
    await page.locator('.resume-queue').getByText('Beta · Data Engineer', {exact: true}).waitFor();
  } finally { await page.close(); }
});

test('Insights recovers from a failed request after a successful live refresh', async () => {
  let available = false, loads = 0;
  const page = await dashboard('#insights', {'/api/v1/insights': async route => {
    loads++;
    await route.fulfill(available ? {json: {all: {n: 0, replied: 0, interview: 0, offer: 0, rejected: 0}, submittedPerWeek: {}}}
      : {status: 503, json: {error: 'Unavailable'}});
  }});
  try {
    await page.getByRole('alert').filter({hasText: 'Insights could not be loaded.'}).waitFor();
    available = true; await page.evaluate(() => (window as any).studioRefresh());
    await page.getByRole('heading', {name: 'More details', exact: true, level: 2}).waitFor({timeout: 10000});
    assert.ok(loads >= 2);
    assert.equal(await page.getByRole('alert').count(), 0);
  } finally { await page.close(); }
});

test('hiring-search edits survive refreshes, failed saves, and edits made during a save', async () => {
  let saved = ['Data engineer'], loads = 0, fail = true, saving: Route | undefined;
  let started!: () => void;
  const saveStarted = new Promise<void>(resolve => { started = resolve; });
  const page = await dashboard('#posts', {
    '/api/v1/posts': route => { loads++; return route.fulfill({json: {posts: [], searches: saved.map(role => ({role}))}}); },
    '/api/v1/posts/leads': route => route.fulfill({json: {leads: []}}),
    '/api/v1/posts/searches': async route => {
      if (fail) return route.fulfill({status: 500, json: {error: 'Save failed'}});
      saving = route; started();
    },
  });
  try {
    await page.getByText(/Capture posts yourself/).click();
    await page.getByText('Edit the roles searched', {exact: true}).click();
    const box = page.getByLabel('Roles, one per line');
    await box.fill('Backend engineer');
    await Promise.all([page.waitForResponse('**/posts'), page.evaluate(() => (window as any).studioRefresh())]);
    assert.equal(await box.inputValue(), 'Backend engineer');
    await page.getByRole('button', {name: 'Save', exact: true}).click();
    await page.getByText('Not saved.', {exact: true}).first().waitFor();
    assert.equal(await box.inputValue(), 'Backend engineer');
    assert.ok(loads >= 2);
    fail = false;
    await page.getByRole('button', {name: 'Save', exact: true}).click();
    await saveStarted;
    assert.ok(saving);
    await box.fill('ML engineer');
    saved = ['Backend engineer']; await saving!.fulfill({json: {ok: true}});
    await page.getByText('Saved.', {exact: true}).first().waitFor();
    assert.equal(await box.inputValue(), 'ML engineer');
    await Promise.all([page.waitForResponse('**/posts'), page.evaluate(() => (window as any).studioRefresh())]);
    assert.equal(await box.inputValue(), 'ML engineer');
  } finally { await page.close(); }
});

test('Deck ignores older filter results and failures after newer results arrive', async () => {
  const pending: Route[] = [];
  const card = (id: string) => ({id, company: id, title: id, location: 'US', arrangement: 'remote', postedDays: 1,
    foundDays: 1, fit: 80, asks: {total: 0, proven: 0, missing: []}});
  const page = await dashboard('#deck', {'/api/v1/deck': async route => {
    if (new URL(route.request().url()).searchParams.get('where') === 'us') { pending.push(route); return; }
    await route.fulfill({json: {cards: [card('Current result')], left: 0}});
  }});
  try {
    const where = page.getByRole('group', {name: 'Where the job is'});
    await where.getByRole('button', {name: 'All my countries', exact: true}).click();
    await page.getByRole('link', {name: 'Current result', exact: true}).waitFor();
    assert.equal(pending.length, 1);
    await pending.shift()!.fulfill({json: {cards: [card('Outdated result')], left: 0}});
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
    assert.equal(await page.getByRole('link', {name: 'Current result', exact: true}).count(), 1);
    assert.equal(await page.getByRole('link', {name: 'Outdated result', exact: true}).count(), 0);
    await where.getByRole('button', {name: 'US', exact: true}).click();
    await page.getByText('Dealing five jobs…', {exact: true}).waitFor();
    await where.getByRole('button', {name: 'All my countries', exact: true}).click();
    await page.getByRole('link', {name: 'Current result', exact: true}).waitFor();
    await pending.shift()!.fulfill({status: 503, json: {error: 'Outdated failure'}});
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
    assert.equal(await page.getByRole('link', {name: 'Current result', exact: true}).count(), 1);
    assert.equal(await page.getByText('Outdated failure', {exact: true}).count(), 0);
  } finally { await page.close(); }
});

test('deck: swiping a card left skips it, and Undo brings it back', async () => {
  const posts: any[] = [];
  const card = (id: string) => ({id, company: id, title: id, location: 'US', arrangement: 'remote', postedDays: 1,
    foundDays: 1, fit: 80, asks: {total: 0, proven: 0, missing: []}});
  const page = await dashboard('#deck', {
    '/api/v1/deck': route => route.fulfill({json: {cards: [card('Swiped Co'), card('Next Co')], left: 0}}),
    '/api/v1/deck/Swiped%20Co': async route => { posts.push(route.request().postDataJSON()); await route.fulfill({json: {ok: true, previous: 'seen', revision: 2}}); },
  });
  try {
    const box = await page.getByRole('article', {name: '1: Swiped Co, Swiped Co'}).boundingBox();
    const y = box!.y + box!.height - 12, x = box!.x + box!.width / 2;
    await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x - 80, y, {steps: 4}); await page.mouse.move(x - 200, y, {steps: 4}); await page.mouse.up();
    await page.getByText('Swiped Co: skipped.', {exact: false}).waitFor();
    assert.equal(posts[0].action, 'skip');
    await page.getByRole('button', {name: 'Undo (U)'}).click();
    await page.getByRole('article', {name: '1: Swiped Co, Swiped Co'}).waitFor();
    assert.equal(posts[1].action, 'undo');
  } finally { await page.close(); }
});

test('answer Save acknowledges persistence before refresh and keeps the edit if refresh fails', async () => {
  let refresh: Route | undefined, refreshStarted!: () => void;
  const refreshing = new Promise<void>(resolve => { refreshStarted = resolve; });
  const sheet = {rows: [{id: 'auth', label: 'Are you legally authorized to work in the U.S.?', type: 'select',
    options: ['Yes', 'No'], sensitive: true, required: true, status: 'ask', value: null, baseValue: null}],
    counts: {required: 1, requiredReady: 0, fields: 1, filled: 0}, ready: false, fetchedAt: Date.now()};
  const writes: any[] = [];
  const page = await dashboard('#application/answer-job/answers', {
    '/api/v1/jobs/answer-job': route => route.fulfill({json: {job: {id: 'answer-job', title: 'Data Engineer', company: 'Example',
      userState: 'seen', userRevision: 1, description: '', reasons: [], firstSeenAt: Date.now()}}}),
    '/api/v1/jobs/answer-job/application': async route => {
      if (new URL(route.request().url()).searchParams.get('cached') === '1') { refresh = route; refreshStarted(); return; }
      await route.fulfill({json: sheet});
    },
    '/api/v1/jobs/answer-job/answers': async route => { writes.push(route.request().postDataJSON());
      await route.fulfill({json: {saved: 1, remembered: 0, restarted: false}});
    },
  });
  try {
    const question = page.getByLabel('Are you legally authorized to work in the U.S.?');
    await question.selectOption('Yes');
    await page.getByRole('button', {name: 'Save answers', exact: true}).click();
    await refreshing;
    await page.getByRole('button', {name: 'Saved · updating form…', exact: true}).waitFor();
    await page.getByRole('status').filter({hasText: 'Saved 1 answer(s)'}).waitFor();
    await refresh!.fulfill({status: 503, json: {error: 'Summary unavailable'}});
    await page.getByRole('status').filter({hasText: 'The form summary could not refresh'}).waitFor();
    assert.equal(await question.inputValue(), 'Yes', 'a refresh failure must not erase the selected answer');
    assert.deepEqual(writes, [{answers: [{id: 'auth', label: sheet.rows[0].label, value: 'Yes', baseValue: null}]}]);
    assert.equal(await page.getByRole('button', {name: 'Save answers', exact: true}).isEnabled(), true);
  } finally { await page.close(); }
});

test('a lost reply-draft response reloads the saved draft without repeating the write', async () => {
  let posted = 0, writes = 0, request: Route | undefined, started!: () => void;
  const pending = new Promise<void>(resolve => { started = resolve; });
  const page = await dashboard('#people/Example/person', {
    '/api/v1/people': route => route.fulfill({json: {people: [{id: 'person', name: 'Alex Example', company: 'Example',
      role: 'Engineer', relationship: 'public', roles: [], alsoWriting: [], sends: [],
      next: posted ? 'Review the draft' : 'They replied: answer them', messages: posted ? [
        {id: 'reply', direction: 'out', state: 'draft', channel: 'linkedin', body: 'Hi Alex, thanks for letting me know.'},
      ] : [{id: 'incoming', direction: 'in', state: 'received', channel: 'linkedin', body: 'I no longer work there.'}],
    }]}}),
    '/api/v1/contacts/person/reply-draft': async route => { writes++; request = route; started(); },
  });
  try {
    await page.getByRole('button', {name: '✦ Draft a reply', exact: true}).click();
    await pending;
    await page.getByRole('button', {name: 'Drafting reply…', exact: true}).waitFor();
    posted++; await request!.abort('failed');
    await page.getByLabel('Draft', {exact: true}).waitFor();
    assert.equal(await page.getByLabel('Draft', {exact: true}).inputValue(), 'Hi Alex, thanks for letting me know.');
    await page.getByText(/The action may have completed/).waitFor();
    assert.equal(writes, 1);
    assert.equal(await page.getByRole('button', {name: '✦ Draft a reply', exact: true}).count(), 0);
  } finally { await page.close(); }
});

test('People keeps text you typed for one person while you look at another, and opens the chat at its end', async () => {
  const person = (id: string, name: string, body: string) => ({id, name, company: 'Example', role: 'Engineer', relationship: 'public', roles: [], alsoWriting: [], sends: [],
    next: 'Review the draft', messages: [{id: `${id}-sent`, direction: 'out', state: 'sent', channel: 'linkedin', body: 'line\n'.repeat(60), sent_at: 1},
      {id: `${id}-draft`, direction: 'out', state: 'draft', channel: 'linkedin', body}]});
  const page = await dashboard('#people', {'/api/v1/people': route => route.fulfill({json: {people: [person('a', 'Alex', 'Hi Alex'), person('b', 'Bo', 'Hi Bo')]}})});
  try {
    const side = page.locator('.col-side'), draft = page.getByLabel('Draft', {exact: true});
    await side.getByRole('heading', {name: 'Alex'}).waitFor();
    assert.ok(await page.getByRole('list', {name: 'Conversation with Alex'}).evaluate(e => e.scrollHeight <= e.clientHeight || e.scrollTop > 0));
    await draft.fill('Hi Alex, not saved yet');
    await page.getByRole('button', {name: 'Bo', exact: true}).click();
    await side.getByRole('heading', {name: 'Bo'}).waitFor();
    assert.equal(await draft.inputValue(), 'Hi Bo');
    await page.getByRole('button', {name: 'Alex', exact: true}).click();
    assert.equal(await draft.inputValue(), 'Hi Alex, not saved yet');
    assert.ok(await page.getByRole('button', {name: 'Copy draft'}).isDisabled(), 'an unsaved edit is never copied as the saved draft');
  } finally { await page.close(); }
});

test('a removed resume shows recovery instead of stale passing checks, approval, or a broken PDF', async () => {
  let dismissed = true, queued = 0;
  const page = await dashboard('#application/gone/resume', {
    '/api/v1/jobs/gone': route => route.fulfill({json: {job: {id: 'gone', company: 'Example', title: 'Engineer',
      userState: dismissed ? 'dismissed' : 'seen', userRevision: dismissed ? 1 : 2, description: '', reasons: [], firstSeenAt: Date.now()}}}),
    '/api/v1/jobs/gone/resume': route => route.fulfill({json: {mode: 'balanced', dismissed, draftMissing: true,
      drafted: {at: 1, ok: true, fails: [], texSha256: 'old', mode: 'balanced', polish: {skipped: 'fixture'}},
      draftTask: queued ? {state: 'queued'} : null}}),
    '/api/v1/jobs/gone/user-state': async route => { assert.equal(route.request().postDataJSON().state, 'seen');
      dismissed = false; await route.fulfill({json: {ok: true}});
    },
    '/api/v1/jobs/gone/draft/regenerate': async route => { queued++; await route.fulfill({json: {taskId: 'new-draft'}}); },
  });
  try {
    await page.getByRole('alert').filter({hasText: 'This job is skipped; restore it above'}).waitFor();
    assert.equal(await page.getByRole('button', {name: 'Approve resume', exact: true}).count(), 0);
    assert.equal(await page.getByRole('button', {name: 'Write a new draft', exact: true}).count(), 0);
    assert.equal(await page.getByText(/every check passes/).count(), 0);
    assert.equal(await page.locator('iframe[title="the draft PDF"]').count(), 0);
    await page.getByRole('button', {name: 'Restore', exact: true}).click();
    await page.evaluate(() => (window as any).studioRefresh());
    const write = page.getByRole('button', {name: 'Write a new draft', exact: true});
    await write.click();
    await page.getByText('Writing the resume draft from your facts… (about 15–60 s)', {exact: true}).waitFor();
    assert.equal(queued, 1); assert.equal(await write.isDisabled(), true);
  } finally { await page.close(); }
});

test('a missing working draft does not hide the separately stored approved resume', async () => {
  const page = await dashboard('#application/approved/resume', {
    '/api/v1/jobs/approved': route => route.fulfill({json: {job: {id: 'approved', company: 'Example', title: 'Engineer',
      userState: 'seen', userRevision: 1, description: '', reasons: [], firstSeenAt: Date.now()}}}),
    '/api/v1/jobs/approved/resume': route => route.fulfill({json: {mode: 'balanced', draftMissing: true,
      drafted: {at: 1, ok: true}, linked: {approved_at: Date.now(), pdf_sha256: 'approved-pdf'}}}),
  });
  try {
    await page.getByRole('button', {name: 'View the approved PDF', exact: true}).waitFor();
    assert.equal(await page.getByRole('button', {name: 'Approve resume', exact: true}).count(), 0);
    assert.equal(await page.getByRole('button', {name: 'Write a new draft', exact: true}).count(), 0);
    assert.equal(await page.getByRole('alert').filter({hasText: 'The previous draft files'}).count(), 0);
  } finally { await page.close(); }
});

test('a 300-draft session keeps its place, tracks confirmed decisions, and revisits later and failed drafts', async () => {
  let drafts = Array.from({length: 300}, (_, i) => ({
    ...resume(`draft-${i + 1}`, `Company ${i + 1}`), reviewVersion: 'original',
    ok: i !== 3, fails: i === 3 ? ['One line wraps.'] : [],
  }));
  const writes: {id: string; body: any}[] = [];
  let accept = false;
  const page = await dashboard('#applications/resume', {
    '/api/v1/resumes/queue': route => route.fulfill({json: {items: drafts}}),
    '/api/v1/jobs/draft-3/resume/link': route => {
      writes.push({id: 'draft-3', body: route.request().postDataJSON()});
      if (!accept) return route.fulfill({status: 503, json: {error: 'Save interrupted'}});
      drafts = drafts.filter(x => x.jobId !== 'draft-3');
      return route.fulfill({json: {ok: true}});
    },
    '/api/v1/jobs/draft-4/user-state': route => {
      writes.push({id: 'draft-4', body: route.request().postDataJSON()});
      drafts = drafts.filter(x => x.jobId !== 'draft-4');
      return route.fulfill({json: {ok: true}});
    },
  });
  const queue = page.locator('.resume-queue');
  const show = (n: number) => queue.getByText(`Company ${n} · Data Engineer`, {exact: true}).waitFor();
  const press = (name: string) => queue.getByRole('button', {name, exact: true}).click();
  const progress = (n: number, left: number) => queue.getByText(`${n} reviewed · ${left} remaining`, {exact: false}).waitFor();
  try {
    await page.getByRole('button', {name: 'One at a time', exact: true}).click();
    await progress(0, 300);
    await show(1);
    await press('Later in this review');
    await show(2);
    await press('Next');
    await show(3);
    await press('Previous');
    await show(2);
    await press('Next');
    await show(3);
    await page.reload();
    await show(3);
    await press('Approve resume');
    await queue.getByRole('alert').getByText('Save interrupted').waitFor();
    await progress(0, 300);
    await show(3);
    await press('Needs attention (2)');
    await show(3);
    accept = true;
    await press('Approve resume');
    await progress(1, 299);
    await show(4);
    await press('Dismiss job');
    await progress(2, 298);
    await press('Later (1)');
    await show(1);
    await page.reload();
    await progress(2, 298);
    await show(1);
    drafts = drafts.map(x => x.jobId === 'draft-1' ? {...x, reviewVersion: 'replacement'} : x).reverse();
    await page.evaluate(() => (window as any).studioRefresh());
    await queue.getByText('No resumes set aside.', {exact: true}).waitFor();
    await press('To review (298)');
    assert.deepEqual(writes.map(x => x.id), ['draft-3', 'draft-3', 'draft-4']);
    assert.ok(writes.slice(0, 2).every(x => x.body.reviewToken === 'draft-3' && x.body.texSha256 === resume('draft-3', '').texSha256));
    assert.deepEqual(writes[2].body, {state: 'dismissed', revision: 1});
  } finally { await page.close(); }
});

test('Documents and the editor approve their displayed proof and recover a lost reply after reload', async () => {
  for (const hash of ['#application/example/resume', '#review/example']) {
    const job = {id: 'example', company: 'Example', title: 'Engineer', description: '', reasons: [], userState: 'seen'};
    const checks = {ok: true, warnings: [], fails: [], pages: 1};
    const texSha256 = 'a'.repeat(64), proof = 'checked-example';
    let saved = false, attempts = 0, lookups = 0, online = false;
    const page = await dashboard(hash, {
      '/api/v1/jobs/example': r => r.fulfill({json: {job}}),
      '/api/v1/jobs/example/resume': r => r.fulfill({json: {mode: 'balanced',
        drafted: {...checks, texSha256, at: 1, polish: {skipped: 'fixture'}},
        linked: saved ? {approved_at: 1, pdf_sha256: 'pdf'} : null}}),
      '/api/v1/jobs/example/draft': r => r.fulfill({json: {job, tex: 'original', jd: 'posting', texSha256, checks,
        linked: saved ? {at: 1, pdfSha256: 'pdf'} : null}}),
      '/api/v1/jobs/example/resume/check': r => {
        assert.deepEqual(r.request().postDataJSON(), {texSha256, surface: 'job'});
        return r.fulfill({json: {token: proof, warnings: []}});
      },
      '/api/v1/jobs/example/resume/link': r => {
        assert.deepEqual(r.request().postDataJSON(), {texSha256, reviewToken: proof, surface: 'job'});
        saved = true; attempts++;
        return r.abort('failed');
      },
      '/api/v1/jobs/example/resume/receipt/checked-example': r => {
        lookups++;
        return online ? r.fulfill({json: {receipt: {texSha256, reviewToken: proof, pdfSha256: 'pdf'}}}) : r.abort('failed');
      },
    });
    try {
      await page.getByRole('img', {name: 'Checked resume for Example · Engineer'}).waitFor();
      await page.getByRole('button', {name: 'Approve resume', exact: true}).click();
      await page.getByText('Checking approval for Example · Engineer.', {exact: false}).waitFor();
      online = true;
      await page.reload();
      await page.getByText('Approval saved for Example · Engineer.', {exact: false}).waitFor();
      assert.equal(attempts, 1);
      assert.ok(lookups > 0);
    } finally { await page.close(); }
  }
});

test('a delayed approval unlocks queue navigation and credits the exact draft after its receipt arrives', async () => {
  const first = resume('first', 'First'), second = resume('second', 'Second');
  let committed = false, writes = 0;
  const page = await dashboard('#applications/resume', {
    '/api/v1/resumes/queue': r => r.fulfill({json: {items: committed ? [second] : [first, second]}}),
    '/api/v1/jobs/first/resume/link': async () => { writes++; /* simulate a reply that never arrives */ },
    '/api/v1/jobs/first/resume/receipt/first': r => r.fulfill({json: {receipt: committed
      ? {reviewToken: 'first', texSha256: first.texSha256, pdfSha256: 'saved'} : null}}),
  });
  try {
    const queue = page.locator('.resume-queue');
    await queue.getByRole('button', {name: 'Approve resume'}).click();
    await queue.getByRole('button', {name: 'Next', exact: true}).click();
    await queue.getByText('Second · Data Engineer').waitFor();
    committed = true;
    await queue.getByText('1 reviewed · 1 remaining', {exact: false}).waitFor();
    await queue.getByText('Second · Data Engineer').waitFor();
    assert.equal(writes, 1);
  } finally { await page.close(); }
});

test('review opens directly, preloads a bounded window, and saves the displayed versions under drafting load', async t => {
  const {mkdtempSync, mkdirSync, writeFileSync, rmSync} = await import('node:fs');
  const {tmpdir} = await import('node:os');
  const {relative, dirname, join} = await import('node:path');
  const {execFile} = await import('node:child_process');
  const {promisify} = await import('node:util');
  const {studio, ROOT} = await import('../../apps/server/src/studio.ts');
  const {default: Fastify} = await import('fastify');
  const large = process.env.STUDIO_REVIEW_BENCH === '1', n = large ? 300 : 6;
  const dir = mkdtempSync(join(tmpdir(), 'studio-fast-review-')), db = database(':memory:'), store = new Store(db);
  const pdf = readFileSync('tests/fixtures/kb/examples/data_engineer_example.pdf');
  const app = Fastify(), handlers: Record<string, Handler> = {};
  let fullReads = 0, checks = 0, unrelated = 0, detailReads = 0, stop = false, generated = 0;
  const jd = 'Data Engineer\nBoston, MA\nBuild data pipelines with Python, SQL and Airflow.';
  const input = join(dir, 'posting.txt');
  writeFileSync(input, jd);
  const background = async () => {
    while (large && !stop) {
      const out = join(dir, 'background'); mkdirSync(out, {recursive: true});
      await promisify(execFile)(process.execPath, ['resume/generate.js', input, out, '--no-polish'],
        {env: {...process.env, NO_NET: '1'}}).catch(e => { if (e.code !== 1) throw e; });
      assert.ok(readFileSync(join(out, 'checks.json')).length, 'generator produced its check results');
      generated++;
    }
  };
  const run = async (route: Route) => {
    const req = route.request(), url = new URL(req.url()), post = req.method() === 'POST';
    if (url.pathname.endsWith('/queue')) {
      if (url.searchParams.has('ids')) { detailReads++; assert.ok(url.searchParams.get('ids')!.split(',').length <= 40); }
      else fullReads++;
    }
    const r = await app.inject({method: post ? 'POST' : 'GET', url: url.pathname + url.search,
      ...(post ? {payload: req.postDataJSON()} : {})});
    if (url.pathname.endsWith('/resume/link') && r.statusCode === 200) {
      const jobId = url.pathname.split('/')[4];
      await route.request().frame().page().evaluate(id => (window as any).studioChange({kind: 'resume_linked', jobId: id}), jobId);
    }
    await route.fulfill({status: r.statusCode, body: r.rawPayload, contentType: String(r.headers['content-type'])});
  };
  studio(app, store, {gates: async file => {
    checks++; writeFileSync(join(dirname(file), 'main.pdf'), pdf);
    return {ok: true, lint: true, keywordGap: true, ats: true, fails: [], warnings: [], pages: 1, pageFill: 95};
  }}, dir);
  handlers['/api/v1/resumes/queue'] = run;
  for (const name of ['applications', 'auto', 'flip', 'sources', 'stats']) handlers['/api/v1/' + name] = r => {
    unrelated++; return r.fulfill({status: 503, json: {error: 'Unrelated list'}});
  };
  for (let i = 0; i < n; i++) {
    const id = 'review-' + i, company = 'Fixture ' + i, title = 'Data Engineer';
    const draft = join(dir, id); mkdirSync(draft); writeFileSync(join(draft, 'main.tex'), id); writeFileSync(join(draft, 'main.pdf'), pdf);
    db.prepare("INSERT INTO jobs(id,kind,first_seen_at,created_at) VALUES (?,'opening',1,1)").run(id);
    db.prepare('INSERT INTO job_versions(id,job_id,version_number,input_hash,title,normalized_json,created_at) VALUES (?,?,1,?,?,?,1)')
      .run(id, id, id, title, JSON.stringify({title, company, description: jd, location: 'Boston, MA'}));
    db.prepare("INSERT INTO job_user_state(job_id,state,updated_at) VALUES (?,'seen',1)").run(id);
    store.event(id, 'resume_drafted', {ok: true, dir: relative(ROOT, draft), mode: 'truthful'});
    for (const path of ['resume/check', 'resume/link', 'draft.pdf']) handlers[`/api/v1/jobs/${id}/${path}`] = run;
  }
  const drafting = background(), opened = performance.now();
  const page = await dashboard('#applications/resume', handlers);
  try {
    await page.locator('figure:not(.preloaded-resume)[data-ready=true]').waitFor();
    const firstReady = performance.now() - opened;
    await page.locator('.preloaded-resume[data-ready=true]').nth(1).waitFor({state: 'attached'});
    const startup = performance.now() - opened;
    assert.equal(checks, 3);
    const times = await page.evaluate(async n => {
      const queue = document.querySelector('.resume-queue')!;
      const samples: {ms: number; warm: boolean}[] = [];
      for (let i = 0; i < n; i++) {
        const current = queue.querySelector('article strong')?.textContent, button = queue.querySelector<HTMLButtonElement>('article button.primary')!;
        const warm = queue.querySelector('.preloaded-resume')?.getAttribute('data-ready') === 'true';
        const start = performance.now();
        button.click();
        while (queue.querySelector('article strong')?.textContent === current || (i < n - 1 && !queue.querySelector('figure:not(.preloaded-resume)[data-ready=true]'))) {
          if (performance.now() - start > 20000) throw new Error('Review did not advance: ' + queue.textContent?.slice(-600));
          await new Promise<void>(r => requestAnimationFrame(() => r()));
        }
        await new Promise<void>(r => requestAnimationFrame(() => r()));
        if (i < n - 1) samples.push({ms: performance.now() - start, warm});
        // Allow a short reading interval, recorded separately from Studio's wait.
        await new Promise(r => setTimeout(r, 100));
      }
      return samples;
    }, n);
    const warm = times.filter(x => x.warm).map(x => x.ms).sort((a,b) => a-b);
    const p95 = warm[Math.ceil(warm.length * .95) - 1];
    t.diagnostic(JSON.stringify({decisions: n, firstReadyMs: Math.round(firstReady), threeReadyMs: Math.round(startup), warm: warm.length,
      cold: times.length-warm.length, warmP95Ms: Math.round(p95), transitionWaitMs: Math.round(times.reduce((a,x)=>a+x.ms,0)),
      fullReads, detailReads, generatedDuringReview: generated}));
    assert.equal(db.prepare("SELECT count(*) FROM job_events WHERE kind='resume_linked'").pluck().get(), n);
    assert.equal(fullReads, 1); assert.equal(unrelated, 0); assert.equal(checks, n);
    if (large) { assert.ok(warm.length >= n / 2); assert.ok(p95 < 500, 'ready click to next painted PDF'); assert.ok(generated > 0); }
  } finally { stop = true; await drafting; await page.close(); await app.close(); db.close(); rmSync(dir, {recursive: true, force: true}); }
});

test('live Pipeline refreshes coalesce while a read is outstanding, and ignore model progress', async () => {
  let reads = 0, held: Route | undefined;
  const page = await dashboard('#applications/closed', {
    '/api/v1/applications': async r => {
      reads++;
      if (reads === 2) { held = r; return; }
      await r.fulfill({json: {applications: []}});
    },
  });
  const change = (kind: string) => page.evaluate(kind => {
    for (let i = 0; i < 5; i++) (window as any).studioChange({kind, jobId: 'example', at: Date.now()});
  }, kind);
  try {
    await page.getByText('Nothing at this stage.').waitFor();
    await change('resume_drafted');
    for (let i = 0; i < 100 && !held; i++) await new Promise(r => setTimeout(r, 50));
    assert.ok(held);
    await change('resume_drafted');
    // Pipeline's live-update interval is three seconds.
    await page.waitForTimeout(3200);
    assert.equal(reads, 2);
    await held.fulfill({json: {applications: []}});
    for (let i = 0; i < 160 && reads === 2; i++) await new Promise(r => setTimeout(r, 50));
    assert.equal(reads, 3);
    await change('model');
    await page.waitForTimeout(3200);
    assert.equal(reads, 3);
  } finally { await page.close(); }
});

test('packet approval and automatic submission are separate choices on a tested site', async () => {
  const job = {id: 'packet-test', company: 'Example', title: 'Engineer', description: '', reasons: [], userState: 'seen'};
  const writes: unknown[] = [];
  let approved = false, mode = 'on';
  const page = await dashboard('#application/packet-test/packet', {
    '/api/v1/jobs/packet-test': r => r.fulfill({json: {job}}),
    '/api/v1/jobs/packet-test/auto/packet': r => {
      if (r.request().method() === 'POST') {
        writes.push(r.request().postDataJSON());
        approved = true;
        return r.fulfill({json: {ok: true}});
      }
      return r.fulfill({json: {state: 'would_submit', mode, tested: true, site: 'Greenhouse', review: {
        id: 'checked', url: 'https://job.example/jobs/1', observedAt: 1, approvedAt: approved ? 2 : null, queuedAt: null, stale: false,
        packet: {jobVersion: {id: 'version', number: 1}, resumeSha256: 'pdf', answers: []},
      }}});
    },
  });
  try {
    await page.getByRole('button', {name: 'Approve and submit automatically'}).waitFor();
    await page.getByRole('button', {name: 'Approve this packet', exact: true}).click();
    await page.getByRole('button', {name: 'Queue automatic submission', exact: true}).waitFor();
    assert.deepEqual(writes, [{id: 'checked', action: 'approve'}]);
    mode = 'trial';
    await page.getByRole('button', {name: 'Refresh', exact: true}).click();
    await page.getByRole('button', {name: 'Queue automatic submission', exact: true}).waitFor({state: 'detached'});
    assert.equal(writes.length, 1);
  } finally { await page.close(); }
});

test('a pending import survives closing the dialog and a failed progress read', async () => {
  let reads = 0, posts = 0, done = false;
  const url = 'https://careers.example/job/11';
  const page = await dashboard('#inbox', {
    '/api/v1/imports': r => { posts++; return r.fulfill({json: {taskId: 'import-11'}}); },
    '/api/v1/tasks': r => {
      if (++reads === 2) return r.fulfill({status: 503, json: {error: 'Temporary outage'}});
      return r.fulfill({json: {tasks: posts ? [{id: 'import-11', kind: 'import', state: done ? 'succeeded' : 'queued',
        posting: {url, title: ''}, result: done ? {jobIds: ['job-11']} : null}] : [],
        jobs: done ? [{id: 'job-11', company: 'Example', title: 'Data Engineer'}] : []}});
    },
  });
  try {
    const open = page.getByRole('button', {name: 'Import a job', exact: true});
    await open.click();
    await page.getByRole('textbox', {name: /Job links/}).fill(url);
    await page.getByRole('button', {name: 'Import job', exact: true}).click();
    await page.getByText('Checking import progress again when Studio reconnects.').waitFor();
    await page.getByRole('button', {name: 'Close dialog'}).click();
    await open.click();
    await page.getByLabel('Import results').getByText('Queued', {exact: true}).waitFor();
    done = true;
    await page.evaluate(() => (window as any).studioRefresh());
    await page.getByLabel('Import results').getByRole('link', {name: 'Example — Data Engineer'}).waitFor();
    assert.equal(posts, 1);
    assert.match(await page.getByLabel('Import results').getByRole('link', {name: 'Example — Data Engineer'}).getAttribute('href') || '', /job-11$/);
  } finally { await page.close(); }
});

test('the extension has the same logo, and an icon of each size Chrome asks for', () => {
  const manifest = JSON.parse(readFileSync('extension/manifest.json', 'utf8')), panel = readFileSync('extension/sidepanel.html', 'utf8');
  assert.deepEqual(Object.keys(manifest.icons), ['16', '32', '48', '128']); assert.deepEqual(manifest.action.default_icon, manifest.icons);
  for (const [size, file] of Object.entries(manifest.icons) as [string, string][]) assert.equal(readFileSync(`extension/${file}`).readUInt32BE(16), Number(size), `${file} is ${size} wide`);
  const shapes = (svg: string) => [...svg.matchAll(/ d="([^"]+)"/g)].map(m => m[1]), logo = shapes(readFileSync('apps/web/public/logo.svg', 'utf8'));
  assert.ok(logo.length > 4); assert.deepEqual(shapes(panel.match(/<svg class="logo"[\s\S]*?<\/svg>/)![0]), logo, 'drawn the same as the dashboard logo');
});
test('the logo is in the sidebar and on the browser tab', async () => {
  const page = await dashboard('#today');
  try {
    const logo = page.getByRole('link', {name: 'JobSearch Studio home'}).locator('svg'), box = (await logo.boundingBox())!, side = (await page.locator('.sidebar').boundingBox())!;
    assert.ok(box.width > 120 && box.x + box.width <= side.x + side.width, 'it fits the sidebar');
    const icon = await page.locator('link[rel=icon]').getAttribute('href'), svg = readFileSync(`apps/web/public${icon}`, 'utf8');
    assert.match(svg, /^<svg [^]*Job Studio/); assert.doesNotMatch(svg, /<script|https?:\/\/(?!www\.w3\.org)/);
  } finally { await page.close(); }
});

test('workspace titles, actions and navigation retain their hierarchy on desktop and phone', async () => {
  const page = await dashboard('#applications/resume');
  try {
    const title = page.locator('.page-title');
    const action = page.locator('.topbar .primary');
    const selected = page.locator('.sidebar nav button.active');
    assert.equal(await selected.innerText(), 'Pipeline');
    const fill = (el: Element) => getComputedStyle(el).backgroundColor;
    assert.notEqual(await selected.evaluate(fill), await page.locator('.sidebar nav button:not(.active)').first().evaluate(fill), 'the open page stands out in the sidebar');
    assert.ok(await title.evaluate(el => parseFloat(getComputedStyle(el).fontSize) >= 24));
    assert.ok(await action.evaluate(el => el.getBoundingClientRect().height >= 40));
    await page.setViewportSize({width: 390, height: 844});
    const toggle = page.getByRole('button',{name:'Toggle navigation'});
    await page.locator('.sidebar').waitFor({state:'hidden'});
    await toggle.click();
    await selected.waitFor();
    assert.equal(await selected.innerText(),'Pipeline');
    await toggle.click();
    await page.locator('.sidebar').waitFor({state:'hidden'});
    assert.ok(await action.evaluate(el => el.getBoundingClientRect().right <= innerWidth));
  } finally {
    await page.close();
  }
});

test('the sidebar button shows a sidebar on a wide window and a menu sign on a narrow one, and says what it will do', async () => {
  const page = await dashboard('#applications/resume');
  try {
    const toggle = page.getByRole('button', {name: 'Toggle navigation'}), icon = toggle.locator('.rail-icon'), menu = toggle.locator('.rail-menu');
    assert.ok(await icon.isVisible()); assert.ok(!await menu.isVisible());
    assert.equal(await toggle.getAttribute('title'), 'Hide sidebar');
    await toggle.click(); await page.locator('.sidebar').waitFor({state: 'hidden'});
    assert.equal(await toggle.getAttribute('title'), 'Show sidebar'); assert.ok(await icon.isVisible());
    await toggle.click(); await page.locator('.sidebar').waitFor();
    await page.setViewportSize({width: 390, height: 844});
    await menu.waitFor(); assert.ok(!await icon.isVisible());
  } finally { await page.close(); }
});

test('Resume Studio keeps navigation, TeX and PDF open while previewing, applying and undoing one bullet', async () => {
  const tex = String.raw`\item Original % f:example.tool`;
  const page = await dashboard('#review/example/keywords', {
    '/api/v1/jobs/example/draft': r => r.fulfill({json:{job:{company:'Example',title:'Engineer'},tex,jd:'SQL',
      texSha256:'a'.repeat(64),checks:{ok:false,fails:[],warnings:[],pages:1}}}),
    '/api/v1/jobs/example/keywords': r => r.fulfill({json:{terms:[{term:'sql',name:'SQL',proven:true}],facts:[],other:[]}}),
    '/api/v1/jobs/example/draft/rewrite-bullet': r => {
      assert.deepEqual(r.request().postDataJSON(),{line:tex,term:'sql'});
      return r.fulfill({json:{line:tex.replace('Original','Used SQL')}});
    },
  });
  try {
    await page.getByLabel('Proven keyword').selectOption('sql');
    await page.getByLabel('Target bullet').selectOption('0');
    await page.getByText('Preview rewrite',{exact:true}).click();
    await page.getByText('Apply to main.tex',{exact:true}).click();
    await page.locator('.cm-content').filter({hasText:'Used SQL'}).waitFor();
    await page.locator('.weave').getByText('Undo',{exact:true}).click();
    await page.locator('.cm-content').filter({hasText:'Original'}).waitFor();
    assert.ok(await page.locator('.fo-pdf').isVisible());
    await page.locator('.sidebar nav').getByText('Pipeline',{exact:true}).click();
    await page.waitForURL('**/#applications');
  } finally { await page.close(); }
});

test('Startups says what it is for, opens the guided queue on Start working, and links to readiness settings',async()=>{
  const lead = {key:'acme',company:'Acme',stage:'today',path:'B',roles:[],people:[],steps:[{key:'reach',done:false}]};
  const page = await dashboard('#startups',{
    '/api/v1/startups':r=>r.fulfill({json:{today:[lead],day:'2026-12-12',perDay:5,done:0,listed:1,
      streak:0,followups:[],inMotion:[],pool:[],poolCount:0,setAside:[]}}),
    '/api/v1/startups/hunter-auto':r=>r.fulfill({json:{connected:true,perMonth:15,used:4}}),
    '/api/v1/sending':r=>r.fulfill({json:{connected:true,mode:'off',cap:5}}),
    '/api/v1/send-rule':r=>r.fulfill({json:{mode:'trial',kinds:{follow_up:'Follow-up'},version:2,intents:{follow_up:{version:2}}}}),
    '/api/v1/startups/resume-bank':r=>r.fulfill({json:{families:['data'],bank:{data:'ok'},choices:[{sha:'ok'}]}}),
  });
  try {
    const why = page.getByRole('region',{name:'What Startups is for'});
    await why.getByText('How this works').click();
    await why.getByText('Write to one person').waitFor();
    // The queue waits for you: it no longer opens over the page by itself.
    assert.equal(await page.getByRole('region',{name:'Approve queue'}).count(),0);
    await page.getByRole('button',{name:/^Start working · 1 step/}).click();
    await page.getByRole('region',{name:'Approve queue'}).waitFor();
    await page.getByText('More: YC roles, email outbox, email setup and daily settings').click();
    const bar = page.getByRole('navigation',{name:'Email readiness'});
    await bar.getByText('Hunter · 11 left').waitFor();
    assert.match(await bar.innerText(),/trial follow up/);
    assert.equal(await bar.getByText('Resumes · 1\/1').getAttribute('href'),'#outreach/bank');
    assert.equal(await page.getByLabel('Email',{exact:true}).count(),0);
    // One thing at a time: the list and the startup's card are back when the queue closes.
    await page.getByRole('button',{name:'Close (Esc)'}).click();
    await page.getByLabel('Email',{exact:true}).waitFor();
  } finally { await page.close(); }
});

test('Startups can move through news and referrals without a contact and recover after a failed load',async()=>{
  const base = {stage:'waiting',people:[],roles:[],steps:[],person:null};
  const news = {...base,key:'newsco',company:'Newsco',roleNews:{id:'job',title:'Engineer',at:1}};
  const referral = {...base,key:'refco',company:'Refco',referral:{name:'Alex',contactId:'gone',at:1,due:{kind:'check'}}};
  let offline = true;
  const page = await dashboard('#startups',{
    '/api/v1/startups':r=>r.fulfill(offline ? {status:503,json:{error:'Temporarily unavailable'}} :
      {json:{today:[],followups:[],inMotion:[news,referral],pool:[],poolCount:0,setAside:[],perDay:5,done:0,streak:0}}),
  });
  try {
    await page.getByText(/Could not refresh startups/).waitFor();
    offline=false;
    await page.getByRole('button',{name:'Retry',exact:true}).click();
    assert.ok(await page.locator('.stage.short').innerText().then(t=>/0 of 5 startups worked today/.test(t)),'the same dark panel as Today, at its small size');
    await page.getByRole('button',{name:/^Start working · 2 steps/}).click();
    const queue=page.getByRole('region',{name:'Approve queue'});
    await queue.getByRole('heading',{name:/Check Alex/}).waitFor();
    await queue.getByRole('button',{name:/^Next/}).click();
    await queue.getByRole('heading',{name:/New role at Newsco/}).waitFor();
    await page.getByRole('button',{name:/^In motion/}).click();
    await page.getByRole('region',{name:'In motion'}).waitFor();
    await page.getByRole('button',{name:/^Pool/}).click();
    await page.getByRole('region',{name:'Pool'}).waitFor();
    assert.equal(await page.getByRole('navigation',{name:'Workspace',exact:true}).isVisible(),true);
  } finally { await page.close(); }
});

test('YC role search opens a chosen application and returns to the same startup for outreach', async () => {
  const company = 'YC Example';
  const job = {id:'yc-job', company, title:'Backend Engineer', url:'https://example.test/jobs/backend',
    userState:'seen', reasons:[], description:'Backend engineering'};
  let prepared = false;
  const lead = {company, company_key:'yc example', status:'researching', details_json:'{"source":"yc"}',
    roles:[{...job,verified:true},{id:'old',title:'Old Role',verified:true,submitted:true}],
    people:[],projectMap:[],next:'Prepare the resume'};
  const page = await dashboard('#startups/yc-roles',{
    '/api/v1/targets': r=>r.fulfill({json:{targets:[lead,{...lead,company:'Other startup',
      company_key:'other',details_json:'{}'}],jobs:[job]}}),
    '/api/v1/jobs/yc-job': r=>r.fulfill({json:{job}}),
    '/api/v1/jobs/yc-job/resume': r=>r.fulfill({json:{}}),
    '/api/v1/deck/yc-job': r=>{
      assert.deepEqual(r.request().postDataJSON(),{action:'apply'});
      prepared=true;
      return r.fulfill({json:{status:'preparing'}});
    },
  });
  try {
    await page.getByLabel('Find a YC role').fill('Backend');
    assert.equal(await page.getByText('Other startup',{exact:true}).count(),0);
    assert.equal(await page.getByText('Old Role',{exact:true}).count(),0);
    await page.getByRole('link',{name:'Backend Engineer',exact:true}).click();
    const card=page.getByRole('complementary',{name:'Job'});
    await card.getByRole('button',{name:'Apply',exact:true}).click();
    await card.getByText(/Preparing\. Studio approves/).waitFor();
    assert.ok(prepared);
    assert.equal(await card.getByRole('link',{name:'Employer page ↗'}).getAttribute('href'),job.url);
    await card.getByRole('link',{name:'Back to startup for outreach'}).click();
    await page.waitForURL('**/#startups/yc%20example');
    await page.getByRole('link',{name:'Open contacts and drafts'}).waitFor();
  } finally { await page.close(); }
});

test('X openings keep the source post through Apply and offer a manual copy fallback', async () => {
  const job = {id:'x-job',company:'Example',title:'Engineer',userState:'seen',reasons:[]};
  const poster = {postId:'x-post',site:'x',author:'Alex',url:'https://x.com/example/status/123'};
  const lead = {key:'lead',company:'Example',roles:['Engineer'],posters:[poster],jobId:job.id};
  const page = await dashboard('#posts/x',{
    '/api/v1/posts':r=>r.fulfill({json:{searches:[],posts:[]}}),
    '/api/v1/posts/leads':r=>r.fulfill({json:{leads:[lead,{...lead,key:'other',company:'Other',
      posters:[{...poster,postId:'li',site:'linkedin'}]}]}}),
    '/api/v1/posts/x-post/reply':r=>r.fulfill({json:{text:'I’d like to hear more about the role.'}}),
    '/api/v1/jobs/x-job':r=>r.fulfill({json:{job}}),
  });
  try {
    await page.getByRole('heading',{name:/^Openings from X posts/}).waitFor();
    await page.getByRole('link',{name:'Open the job'}).click();
    await page.getByRole('link',{name:'Back to hiring post'}).click();
    await page.waitForURL('**/#posts/x-post');
    await page.evaluate("Object.defineProperty(navigator,'clipboard',{value:{writeText:()=>Promise.reject(Error('denied'))}})");
    await page.getByRole('button',{name:'Draft a reply to Alex'}).click();
    await page.getByRole('button',{name:'Copy reply'}).click();
    await page.getByText(/Clipboard access failed/).first().waitFor();
    assert.match(await page.getByRole('textbox',{name:'Reply draft'}).inputValue(),/hear more/);
    assert.equal(await page.getByRole('link',{name:'Open post ↗'}).getAttribute('href'),poster.url);
  } finally { await page.close(); }
});

test('Outbox joins individual and rule approvals and cancels a held email', async () => {
  const sample = {state:'held',to_addr:'person@example.test',name:'Alex',subject:'Engineering',due_at:Date.now(),
    reason:'Daily cap reached',attach_sha:'approved'};
  let sends = [{...sample,id:'individual',by_rule:0},{...sample,id:'rule',by_rule:1}];
  const page = await dashboard('#startups/outbox',{
    '/api/v1/sends/outbox':r=>r.fulfill({json:{sends,mode:'on',connected:true,cap:4}}),
    '/api/v1/sends/individual/cancel':r=>{
      assert.equal(r.request().method(),'POST');
      sends=sends.filter(s=>s.id!=='individual');
      return r.fulfill({json:{ok:true}});
    },
  });
  try {
    const box=page.getByRole('region',{name:'Email Outbox'});
    await box.getByText(/Approved individually/).waitFor();
    await box.getByText(/By rule/).waitFor();
    await box.getByRole('button',{name:'Cancel scheduled email'}).first().click();
    await box.getByText(/Approved individually/).waitFor({state:'detached'});
    assert.equal(await box.getByText('Daily cap reached',{exact:true}).count(),1);
  } finally { await page.close(); }
});

test('Compile PDF preview renders the returned page with failed résumé checks', async () => {
  const pdf = readFileSync('tests/fixtures/kb/examples/data_engineer_example.pdf');
  const page = await dashboard('#review/preview-job', {
    '/api/v1/jobs/preview-job/draft':r=>r.fulfill({json:{
      job:{company:'Example',title:'Engineer'}, tex:'Draft source', jd:'Python',
      texSha256:'a'.repeat(64), checks:{ok:false,fails:['✗ [T-04] Unsupported number'],warnings:[]},
    }}),
    '/api/v1/jobs/preview-job/draft/preview':r=>r.fulfill({contentType:'application/pdf',body:pdf}),
  });
  try {
    await page.getByRole('button',{name:'Compile PDF preview'}).click();
    const canvas = page.getByRole('img',{name:'Compiled resume PDF, page 1',exact:true});
    await canvas.waitFor();
    assert.ok(await canvas.evaluate(node => {
      const c = node as HTMLCanvasElement;
      const pixels = c.getContext('2d')!.getImageData(0,0,c.width,c.height).data;
      return pixels[3] > 0 && pixels.some((v,i) => i%4===0 && v<150);
    }), 'the PDF canvas contains visible content');
    assert.equal(await page.locator('iframe[src^="blob:"]').count(),0);
    await page.getByText('Resume: 1 check fail').waitFor();
  } finally {await page.close();}
});

// Settings (clean-up phase 4): 565 boards were 565 cards and 82,000 pixels.
test('Sources: one line per board, the one that failed first, found by name, and its own address still opens it', async () => {
  const board = (i: number) => ({id: `b${i}`, connector: 'greenhouse', company: `Company ${String(i).padStart(2, '0')}`, config: {board: `c${i}`, careersUrl: ''}, access_state: 'enabled',
    last_success_at: Date.now(), next_due_at: 0, error: i === 29 ? 'The board is gone' : null, runState: i === 29 ? 'failed' : 'complete', verified: true, count: 3, interval: i === 7 ? 604800 : 10800});
  const sent: string[] = [], page = await dashboard('#sources', {
    '/api/v1/sources': route => route.fulfill({json: {sources: Array.from({length: 30}, (_, i) => board(i))}}),
    '/api/v1/sources/b7': route => { sent.push(`${route.request().method()} ${route.request().postData()}`); return route.fulfill({json: {ok: true}}); }});
  try {
    const rows = page.locator('.row', {has: page.getByRole('button', {name: 'Refresh', exact: true})});
    await rows.first().waitFor();
    assert.equal(await rows.count(), 25, 'the rest when asked');
    assert.match(await rows.first().innerText(), /Company 29[\s\S]*The board is gone/);
    await page.getByLabel('Find an employer board').fill('company 07');
    assert.equal(await rows.count(), 1);
    await rows.getByRole('button', {name: 'Check more often'}).waitFor(); // weekly boards only
    await rows.getByRole('button', {name: 'Pause'}).click();
    await page.waitForTimeout(200); assert.deepEqual(sent, ['PATCH {"state":"paused"}']);
    await page.evaluate(() => { location.hash = '#sources/b3'; });
    await page.getByRole('link', {name: 'Show all employer boards'}).waitFor();
    assert.match(await rows.innerText(), /Company 03/);
  } finally { await page.close(); }
});

test('A link to one Outreach setting opens that row, and leaves the others shut', async () => {
  const page = await dashboard('#outreach/bank', {'/api/v1/startups/resume-bank': route => route.fulfill({json: {families: ['data'], bank: {}, choices: []}}),
    '/api/v1/outreach/linkedin-limits': route => route.fulfill({json: {premium: false, notesLimit: 5, notesUsed: 1, invitesUsed: 2, invitesLimit: 100}})});
  try {
    await page.getByLabel(/^Resume bank: /).waitFor();
    await page.getByText(/Notes 1 of 5 this month/).waitFor();
    assert.equal(await page.getByLabel('Notes a month').isVisible(), false);
  } finally { await page.close(); }
});

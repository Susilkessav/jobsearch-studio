// Full-text search and the command palette: one index over jobs, your messages, hiring posts and people,
// ranked jobs first, rebuilt when the tables change; what you type is never read as FTS5 syntax. The palette (⌘K)
// goes to a screen by name or opens a search result with the keyboard.
import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'vite';
import {chromium} from 'playwright';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {createApp} from '../../apps/server/src/api.ts';
import {ftsQuery} from '../../apps/server/src/search.ts';

test('search finds jobs, messages, hiring posts and people, and follows changes', async () => {
  const db = database(':memory:'), store = new Store(db);
  store.enqueue('import', 'manual', 'acme', {url: 'https://careers.acme.example/jobs/42', title: 'Forward Deployed Engineer', company: 'Acme', location: 'Boston, MA', text: 'You will build with PyTorch and Snowflake. '.repeat(10)});
  await new Worker(store).run(store.claim('t')!); const jobId = store.jobs()[0].id;
  db.prepare("INSERT INTO contacts (id,name,role,relationship,source,created_at,company_name) VALUES ('c1','Pat Lee','Recruiter','recruiter','manual',1,'Acme')").run();
  db.prepare("INSERT INTO messages (id,job_id,contact_id,channel,direction,state,subject,body,created_at) VALUES ('m1',?,'c1','email','in','received','Re: your note','Happy to give you a referral next week',2)").run(jobId);
  const post = db.prepare("INSERT INTO hiring_posts (id,site,post_id,url,author,text,captured_at,seen_at,status) VALUES (?,?,?,?,?,?,3,3,?)");
  post.run('p1', 'x', '1', 'https://x.com/a/status/1', 'Sam Kim', 'We are hiring a forward deployed engineer, PyTorch a plus', 'hiring');
  post.run('p2', 'x', '2', 'https://x.com/b/status/2', 'Course Seller', 'Learn PyTorch in my forward deployed bootcamp', 'not_hiring');
  const app = await createApp(store);
  const ask = async (q: string) => (await app.inject({method: 'GET', url: `/api/v1/search?q=${encodeURIComponent(q)}`, headers: {host: '127.0.0.1:4328'}})).json().hits;
  try {
    const fde = await ask('forward deployed');
    assert.deepEqual(fde.map((h: any) => h.kind), ['job', 'post'], 'the job first; a post Studio set aside is left out');
    assert.equal(fde[0].ref, jobId);
    assert.equal(fde[1].href, '#posts/p1');
    assert.match((await ask('pytor'))[0].snippet, /\[PyTorch\]/, 'the word being typed matches as a word start');
    const ref = await ask('referral');
    assert.equal(ref[0].kind, 'message'); assert.match(ref[0].meta, /^from Pat Lee at Acme/);
    assert.equal(ref[0].href, '#people//c1/m1');
    assert.equal((await ask('pat recruiter'))[0].href, '#people//c1');
    const captured = (await app.inject({url: '/api/v1/posts?id=p1', headers: {host: '127.0.0.1:4328'}})).json();
    assert.deepEqual(captured.posts.map((p: any) => p.id), ['p1']);
    assert.deepEqual(await ask('NEAR(" * OR'), [], 'FTS5 syntax in what you type is plain words');
    assert.equal(ftsQuery('h-1b spons'), '"h" "1b" "spons"*');
    // A company brief opens your newest job there at Company research; interview notes at Interview prep.
    db.prepare("INSERT INTO company_briefs (company_key,company,brief_json,updated_at) VALUES ('acme','Acme',?,5)").run(JSON.stringify({facts: {funding: {value: 'Series B, $40M', quote: 'x'}},
      stack: [{term: 'kafka', postings: 2}], interviewQuestions: [{question: 'How would you debug a flaky pipeline?'}], askThem: ['How do you measure success?']}));
    db.prepare("INSERT INTO interview_notes (id,job_id,round,at,note,created_at) VALUES ('n1',?,1,NULL,'Asked about idempotent retries in Airflow',6)").run(jobId);
    const brief = (await ask('kafka'))[0];
    assert.equal(brief.kind, 'brief'); assert.equal(brief.ref, jobId);
    assert.equal((await ask('series b'))[0].kind, 'brief');
    assert.equal((await ask('flaky pipeline'))[0].kind, 'brief', 'its likely interview questions too');
    const note = (await ask('idempotent'))[0];
    assert.equal(note.kind, 'note'); assert.equal(note.ref, jobId); assert.match(note.meta, /round 1/);
    // A message added later is found without a restart.
    db.prepare("INSERT INTO messages (id,job_id,contact_id,channel,direction,state,body,created_at) VALUES ('m2',?,'c1','email','out','sent','Thanks for the Kubernetes tips',9)").run(jobId);
    assert.equal((await ask('kubernetes'))[0].ref, jobId);
    // One search (phase 4): a job says where it stands and opens at its step; companies, saved answers and
    // approved resumes are found too, and each kind's best match shows even among many jobs.
    const jobHit = async () => (await ask('forward deployed')).find((h: any) => h.kind === 'job');
    let job = await jobHit();
    assert.equal(job.stage, 'To decide'); assert.match(job.meta, /^To decide · Acme/); assert.equal(job.href, `#application/${jobId}`);
    store.event(jobId, 'submitted', {evidence: 'user_report'});
    job = await jobHit();
    assert.equal(job.stage, 'Submitted'); assert.equal(job.href, `#application/${jobId}/people`, 'opens where it waits: follow up');
    // A startup is found by name or by its hiring signal's words, and opens on its own row in Startups.
    db.prepare("INSERT INTO targets (company_key,company,status,note,signal_kind,signal_text,created_at,updated_at) VALUES ('zeta','Zeta Robotics','researching','','hiring','Founding engineer, Rust and Kafka',1,1)").run();
    assert.deepEqual((await ask('zeta'))[0], {...(await ask('zeta'))[0], kind: 'startup', href: '#startups/zeta'});
    assert.ok((await ask('founding engineer rust')).some((h: any) => h.kind === 'startup' && h.href === '#startups/zeta'), 'found by its signal');
    db.prepare("INSERT INTO profile_answers (id,question_key,question_text,answer_text,source,confirmed,updated_at) VALUES ('a1','desired salary','Desired salary','90000','user',1,1)").run();
    const pay = await ask('desired salary');
    assert.ok(pay.some((h: any) => h.kind === 'answer' && h.href === '#answers'), 'a saved answer');
    db.prepare("INSERT INTO artifacts (id,job_id,tex_sha256,pdf_sha256,facts_sha256,author,gates_json,path,approved_at,created_at) VALUES ('r1',?,'t','p','f','manual','{}','x/',5,1)").run(jobId);
    assert.ok((await ask('forward deployed')).some((h: any) => h.kind === 'resume' && h.href === `#application/${jobId}/resume`), 'its approved resume');
  } finally { await app.close(); db.close(); }
});

test('⌘K opens the palette: a screen by name, then a search result, by keyboard', async () => {
  const bundle: any = await build({configFile: 'apps/web/vite.config.ts', logLevel: 'silent', build: {write: false, modulePreload: false}});
  const files = new Map<string, any>(bundle.output.map((f: any) => ['/' + f.fileName, f]));
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage(), asked: string[] = [];
    await page.route('http://studio.test/**', async route => {
      const u = new URL(route.request().url());
      if (u.pathname === '/api/v1/search') { asked.push(u.searchParams.get('q')!); return route.fulfill({json: {hits: [{kind: 'job', ref: 'job-7', title: 'Forward Deployed Engineer Acme', snippet: 'build with [PyTorch]', meta: 'Acme · Boston'}]}}); }
      if (u.pathname.startsWith('/api/')) return route.fulfill({status: 503, json: {error: 'Unavailable in fixture'}});
      const f = files.get(u.pathname === '/' ? '/index.html' : u.pathname); if (!f) return route.abort();
      return route.fulfill({body: f.type === 'chunk' ? f.code : f.source, contentType: u.pathname.endsWith('.js') ? 'application/javascript' : u.pathname.endsWith('.css') ? 'text/css' : 'text/html'});
    });
    await page.goto('http://studio.test/#today');
    await page.getByLabel('Search everything').waitFor(); // the dashboard is up and listening
    await page.keyboard.press('ControlOrMeta+k');
    const box = page.getByRole('dialog', {name: 'Command palette'}).getByRole('textbox');
    await box.fill('repor'); await box.press('Enter'); // Insights is called Reports (phase 6)
    await page.waitForFunction(() => location.hash === '#insights');
    assert.equal(await page.getByRole('dialog').count(), 0, 'it closes after going');
    await page.keyboard.press('ControlOrMeta+k');
    await box.fill('pytorch');
    await page.getByRole('dialog').getByText('Forward Deployed Engineer Acme').waitFor();
    assert.equal(await page.getByRole('dialog').locator('b').first().textContent(), 'PyTorch', 'the matched word is bold');
    await box.press('Enter');
    await page.waitForFunction(() => location.hash === '#application/job-7');
    assert.ok(asked.includes('pytorch'));
  } finally { await browser.close(); }
});

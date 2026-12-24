import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import Fastify from 'fastify';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {cover, checkLetter, coverRules, draftLetter, recordedLetter, letterTex, requisition} from '../../apps/server/src/cover.ts';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';

const JD = 'Data Engineer I at Example. You will build Airflow pipelines in Python and SQL. 1 year of experience.';
const CLEAN = [
  "Example's plan to run its reporting on Airflow pipelines written in Python and SQL is the data work I want to own next. I finished an MS in Data Analytics and Policy at Example State, and at Copperfern I cut failed loads 31% across 9 nightly Airflow workflows.",
  "Those failures looked random until I compared 5 weeks of failed runs by depot, hour and error. The pattern pointed at a clock change and not at slow depots, so I stored scan times in UTC and the lost parcel scans came back. Late-night pages stopped being about cleanup. Later I moved 7 PySpark pipelines to Databricks for 18M+ parcel scans a day, and I learned to treat schema checks and retries as part of the pipeline from the first commit rather than something added after an outage.",
  "Your team wants pipelines in Python and SQL that stay reliable as the data grows, and that is the work I have been doing every week. I would bring the same habit to your team: find the cause in the run history first, then change the load so the failure cannot come back, and write down why. I would welcome a conversation about the role and how I could help. Thank you for reading.",
].join('\n\n');
const ids = (text: string, jd = JD) => { const c = checkLetter(text, jd, 'Example'); return [...c.fails, ...c.warnings].map(x => /\[(C-\d\d)\]/.exec(x)![1]); };
const failsOf = (text: string, jd = JD) => checkLetter(text, jd, 'Example').fails.map(x => /\[(C-\d\d)\]/.exec(x)![1]);
const [p1, p2, p3] = CLEAN.split('\n\n');
// One broken copy of the clean letter per checked rule in COVER_RULES.md.
const CASES: Record<string, [string, string?]> = {
  'C-28': [CLEAN + ' I trained multilingual text-to-speech models for millions of listeners.'],
  'C-01': [CLEAN.replace('31%', '87%')],
  'C-02': [CLEAN.replace('Later I moved', 'I also wrote Rust services. Later I moved')],
  'C-03': [CLEAN.replace('Late-night pages stopped being about cleanup.', 'At Copperfern, I taught a Claude agent to find its way through an old invoice portal, then saved the route so the next run needs Python and no model.')],
  'C-04': [CLEAN.replace('Thank you for reading.', 'I will need H-1B sponsorship. Thank you for reading.')],
  'C-06': [CLEAN.replace("Example's plan to run its reporting", 'Running reporting').replace('Example State', 'graduate school')],
  'C-07': [CLEAN, 'Data Engineer I at Example. You will build Kafka, Flink, Snowflake and dbt models on GCP with Terraform and Looker.'],
  'C-08': [CLEAN, JD + ' In your cover letter, tell us about a pipeline you rescued.'],
  'C-11': [CLEAN.replace(/\n\n/g, ' ')],
  'C-12': [[p1, p2, p2, p2, p2, p3].join('\n\n')],
  'C-14': [CLEAN.replace(/\d+[%+M]*\+?/g, 'many')],
  'C-15': [[p1 + ' Cut failed loads 31% across 9 nightly Airflow workflows by linking them to a daylight-saving shift and storing scan times in UTC. Moved 7 PySpark data pipelines to Azure Synapse and Databricks, taking in 18M+ parcel scans a day with loads on time 99.5% of nights. Shortened the overnight batch 35% by running 10 Airflow DAGs side by side in Docker, so depot managers start the day with a finished report.', p2, p3].join('\n\n')],
  'C-16': [CLEAN.replace('I would welcome a conversation about the role and how I could help. Thank you for reading.', 'That is what I bring.')],
  'C-17': [CLEAN.replace('Late-night pages stopped being about cleanup.', 'Nights on call stopped being about cleanup and started being about the next improvement to the alerting and the dashboards and the retry policy and the runbooks that the whole team used every single week for the rest of the year.')],
  'C-18': ['I am writing to apply for the Data Engineer I role. ' + CLEAN],
  'C-19': [CLEAN.replace('the data work I want to own next', 'the cutting-edge data work I am passionate about')],
  'C-20': [CLEAN.replace('Thank you for reading.', 'I believe I am a fit. Thank you for reading.')],
  'C-21': [CLEAN.replace('Thank you for reading.', 'It would be an opportunity to grow my skills. Thank you for reading.')],
  'C-22': [CLEAN.replace('Late-night pages stopped being about cleanup.', 'This demonstrates my reliability focus.')],
  'C-05': [CLEAN.replace('Late-night pages stopped being about cleanup.', 'I have used Python extensively.')],
};
test('the clean letter passes every cover letter rule', () => assert.deepEqual(ids(CLEAN), []));
test('recorded letter preserves the source employer, volunteer label, and results', () => {
  const job = {id: 'lite', company: 'LiteLLM', title: 'Forward Deployed Engineer',
    description: 'Debug developer tools and Airflow workflows. Trace root causes and solve surface-level failures.'};
  const d = recordedLetter(job, ['copperfern.late-scan', 'mapleroot.reminders']);
  assert.deepEqual(d.checks.fails, []);
  assert.match(d.text, /At Copperfern, I cut failed loads 31% across 9 nightly Airflow workflows/);
  assert.match(d.text, /As a volunteer at Mapleroot/);
  assert.doesNotMatch(d.text, /critical usability|surface-level/);
  assert.deepEqual(d.facts, ['copperfern.late-scan', 'mapleroot.reminders']);
  assert.throws(() => recordedLetter(job, ['not-a-fact']), /No replacement was saved/);
});

test('failed model rewrites produce checked recorded wording, without approving it', async () => {
  let calls = 0;
  const srv = createServer((req, res) => { req.resume(); req.on('end', () => {
    calls++; res.end(JSON.stringify({message: {content: JSON.stringify({letter:
      'Example builds developer tools. I trained multilingual text-to-speech models for millions of listeners.'})}}));
  }); });
  await new Promise<void>(r => srv.listen(0, '127.0.0.1', r));
  try {
    const d = await draftLetter({id: 'fallback', company: 'Example', title: 'Data Engineer', description: JD},
      `http://127.0.0.1:${(srv.address() as AddressInfo).port}`, 'fake');
    assert.equal(calls, 3); assert.equal(d.fallback, true);
    assert.deepEqual(d.checks.fails, []);
    assert.doesNotMatch(d.text, /multilingual|millions of listeners/);
    assert.equal(d.facts.length, 2);
  } finally { srv.close(); }
});
test('each checked rule catches its broken copy; truth and fit rules block approval', () => {
  for (const [id, [text, jd]] of Object.entries(CASES)) assert.ok(ids(text, jd).includes(id), `${id} should fire: ${JSON.stringify(checkLetter(text, jd || JD, 'Example'))}`);
  for (const id of ['C-01', 'C-02', 'C-03', 'C-04', 'C-05']) assert.ok(failsOf(CASES[id][0], CASES[id][1]).includes(id), `${id} blocks approval`);
  //: style and length only warn; the one-page PDF limit (C-13) still stops a long letter.
  for (const id of ['C-06', 'C-18']) assert.ok(!failsOf(CASES[id][0], CASES[id][1]).includes(id), `${id} only warns`);
  assert.ok(!failsOf([p1, p2, p2, p2, p2, p2, p2, p3].join('\n\n')).includes('C-12'), 'over 450 words only warns');
});
test('every rule checkLetter enforces in COVER_RULES.md has a case', () => {
  const checked = coverRules().filter(r => r.by.startsWith('checkLetter')).map(r => r.id);
  assert.ok(checked.length >= 15); assert.deepEqual(checked.filter(id => !CASES[id]), []);
});
test('template: requisition number, named hiring manager, else Dear Hiring Manager', () => {
  assert.equal(requisition('Great team. Job ID: JR2013271. Apply now.'), 'JR2013271');
  const named = letterTex(CLEAN, {company: 'Example', title: 'Data Engineer I', description: 'Req #4821'}, 'Pat Doe', 'Sam Lee');
  assert.match(named, /Dear Sam Lee,/); assert.match(named, /Re: Data Engineer I, Req\. 4821/);
  assert.match(letterTex(CLEAN, {company: 'Example', title: 'Data Engineer I'}, 'Pat Doe'), /Dear Hiring Manager,/);
});

test('cover letter: draft, blocked approval, edit, approve to a PDF, attach for the job, unapprove on edit', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cover-')), db = database(join(dir, 'd.sqlite')), store = new Store(db);
  const app = Fastify(); cover(app, store, {draft: async () => ({text: CLEAN.replace('31%', '87%'), checks: {} as any, facts: []})}, dir);
  try {
    store.enqueue('import', 'manual', 'cover-test-1', {title: 'Data Engineer I', company: 'Example', location: 'Chicago, IL', text: JD});
    await new Worker(store).run(store.claim('t')!); const jobId = store.jobs()[0].id;
    const get = async () => (await app.inject({url: `/api/v1/jobs/${jobId}/cover`})).json();
    assert.equal((await get()).text, null);
    const drafted = (await app.inject({method: 'POST', url: `/api/v1/jobs/${jobId}/cover/draft`, payload: {}})).json();
    assert.ok(drafted.checks.fails.some((f: string) => f.includes('[C-01]')), 'the invented 87% is flagged');
    // brief=1 (In progress, Review resumes): where the letter stands, without running its checks.
    const brief = (await app.inject({url: `/api/v1/jobs/${jobId}/cover?brief=1`})).json(), full = await get();
    assert.deepEqual([brief.checks, brief.aiBan, brief.textSha, brief.approved], [null, null, full.textSha, full.approved]);
    assert.ok(full.checks.fails.length, 'the full read still checks');
    assert.equal((await app.inject({method: 'POST', url: `/api/v1/jobs/${jobId}/cover/approve`, payload: {textSha: drafted.textSha}})).statusCode, 422);
    const saved = (await app.inject({method: 'PUT', url: `/api/v1/jobs/${jobId}/cover`, payload: {text: CLEAN, baseSha:drafted.textSha}})).json();
    assert.equal((await app.inject({method: 'POST', url: `/api/v1/jobs/${jobId}/cover/approve`, payload: {textSha: drafted.textSha}})).statusCode, 409, 'approving an older text is refused');
    const approve = () => app.inject({method: 'POST', url: `/api/v1/jobs/${jobId}/cover/approve`, payload: {textSha: saved.textSha}});
    const [ok, joined] = await Promise.all([approve(), approve()]);
    assert.equal(joined.statusCode, 200, joined.body);
    assert.equal(joined.json().pdfSha, ok.json().pdfSha);
    assert.equal((await approve()).json().pdfSha, ok.json().pdfSha);
    assert.equal(db.prepare("SELECT count(*) FROM job_events WHERE job_id=? AND kind='cover_approved'").pluck().get(jobId), 1);
    assert.equal(ok.statusCode, 200, ok.body); assert.match(ok.json().file, /_Cover_Letter\.pdf$/);
    assert.ok(existsSync(join(dir, 'data', 'covers', jobId, 'cover.pdf')));
    assert.equal((await app.inject({url: `/api/v1/jobs/${jobId}/cover.pdf`})).headers['content-type'], 'application/pdf');
    const docs = async () => (await app.inject({url: `/api/v1/documents?jobId=${jobId}`})).json().documents.map((d: any) => d.name);
    assert.ok((await docs()).includes('cover-letter'));
    await app.inject({method: 'PUT', url: `/api/v1/jobs/${jobId}/cover`, payload: {text: CLEAN + ' Thanks.', baseSha:saved.textSha}});
    assert.equal((await app.inject({method:'PUT',url:`/api/v1/jobs/${jobId}/cover`,payload:{text:CLEAN,baseSha:saved.textSha}})).statusCode,409,'stale editor must not overwrite a newer save');
    assert.equal((await get()).approved, null); assert.ok(!(await docs()).includes('cover-letter'), 'an edited letter is not attached until approved again');
  } finally { await app.close(); db.close(); rmSync(dir, {recursive: true, force: true}); }
});

test('a delayed cover draft cannot overwrite a manual edit', async () => {
  const dir=mkdtempSync(join(tmpdir(),'cover-race-')), db=database(join(dir,'db.sqlite')), store=new Store(db), app=Fastify();
  let release!:()=>void, entered!:()=>void;
  const waiting=new Promise<void>(r=>{release=r;}), started=new Promise<void>(r=>{entered=r;});
  cover(app,store,{draft:async()=>{entered();await waiting;return {text:CLEAN,checks:{} as any,facts:[]};}},dir);
  try{
    store.enqueue('import','manual','cover-race',{title:'Data Engineer I',company:'Example',location:'Chicago',text:JD});
    await new Worker(store).run(store.claim('t')!);
    const url=`/api/v1/jobs/${store.jobs()[0].id}/cover`;
    assert.deepEqual((({writing,asked})=>({writing,asked}))((await app.inject({url})).json()),{writing:false,asked:'unknown'},'no form read yet');
    const pending=app.inject({method:'POST',url:url+'/draft',payload:{}}).then(r=>r);
    await started;
    // While the model writes, any panel opened anywhere says so (it used to say so only in the tab that asked).
    assert.equal((await app.inject({url})).json().writing,true);
    assert.equal((await app.inject({method:'POST',url:url+'/draft',payload:{}})).statusCode,409,'no second draft while one is being written');
    // Whether the form asks: an optional upload is not a reason to write one.
    store.event(store.jobs()[0].id,'form_schema',{fields:[{id:'cover_letter',label:'Cover Letter',type:'file',required:false}]});
    assert.equal((await app.inject({url})).json().asked,'optional');
    const edit=CLEAN+' My manual correction.';
    assert.equal((await app.inject({method:'PUT',url,payload:{text:edit,baseSha:null}})).statusCode,200);
    release();assert.equal((await pending).statusCode,409);
    assert.equal((await app.inject({url})).json().text,edit);
  }finally{release();await app.close();db.close();rmSync(dir,{recursive:true,force:true});}
});

test('Cover checker: an employer\'s work called "another project", and overclaiming words, fail the letter', async () => {
  const {checkLetter} = await import('../../apps/server/src/cover.ts');
  const facts = JSON.parse((await import('node:fs')).readFileSync('tests/fixtures/kb/facts.json', 'utf8')), roles = facts.roles;
  const g = facts.facts.find((f: any) => roles[f.role]?.employer === 'Copperfern');
  const sentence = `In another project, I ${g.how.replace(/^[A-Z]/, (c: string) => c.toLowerCase())}.`;
  const r = checkLetter(`Dear team,\n\nAcme builds data pipelines.\n\n${sentence}\n\nThank you; I'd welcome a conversation.`, 'Data engineer, Python, Airflow', 'Acme');
  assert.ok(r.fails.some((f: string) => /calls work from Copperfern a project/.test(f)), JSON.stringify(r.fails));
  const o = checkLetter(`Dear team,\n\nAcme builds data pipelines.\n\nI have extensively used Python and I'm an expert in data work.\n\nThank you; I'd welcome a conversation.`, 'Python', 'Acme');
  assert.ok(o.fails.some((f: string) => /\[C-05\].*overclaims \(extensively, expert\)/.test(f)), JSON.stringify(o.fails));
});

test('a company whose name is part of your employer\'s name doesn\'t hide a claim credited to the wrong employer', () => {
  // Applying to "Copper" turned "At Copperfern" into "At the companyfern", so the wrong employer went unseen.
  const letter = CASES['C-03'][0].replaceAll('Example', 'Copper');
  const {fails} = checkLetter(letter, JD.replace('Example', 'Copper'), 'Copper');
  assert.ok(fails.some(x => x.includes('[C-03]')), JSON.stringify(fails));
});

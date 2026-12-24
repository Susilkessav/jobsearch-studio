import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'node:http';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {buildBrief, briefOf, companyKey, sitePages} from '../../apps/server/src/briefs.ts';

test('company brief: sourced facts only, numbers tied to quotes, stack from postings, links and notes kept', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'brief-test-')); const db = database(join(dir, 'd.sqlite')); const store = new Store(db);
  let prompt = '';
  const srv = createServer((req, res) => { let b = ''; req.on('data', c => b += c); req.on('end', () => { prompt = JSON.parse(b).messages[0].content; res.end(JSON.stringify({message: {content: JSON.stringify({
    product: {value: 'Applied AI systems for Fortune 500 operations teams.', quote: 'We build applied AI systems for Fortune 500 operations teams', source: 'S1'},
    stage: {value: 'Series B', quote: 'raised a $175M Series B', source: 'S3'},
    funding: {value: '$175M Series B led by Lightspeed', quote: 'Distyl raised a $175M Series B led by Lightspeed', source: 'S3'},
    teamSize: {value: '120 people', quote: 'a team of 80 engineers and operators', source: 'S1'},          // number not in the quote
    founded: {value: '2022', quote: 'Founded by former Palantir engineers in 2022', source: 'S2'},        // quote not in S2
    headquarters: {value: 'New York', quote: 'a team of 80 engineers and operators', source: 'S1'}, // quote not about an HQ
    interviewQuestions: [{question: 'How would you design a retry policy for a flaky Python ETL job?', why: 'posting: Python pipelines'}],
    askThem: ['How do forward-deployed engineers split time between customers?'],
  })}})); }); });
  await new Promise<void>(r => srv.listen(0, r)); const ollama = `http://127.0.0.1:${(srv.address() as any).port}`;
  try {
    store.addBoard('Distyl AI', 'distyl', 'https://distyl.ai/careers', 'ashby');
    const fetcher = async (url: string) => {
      if (url === 'https://distyl.ai/careers') return {body: '<a href="https://jobs.ashbyhq.com/distyl">Jobs</a>', url, status: 200};
      if (url.startsWith('https://api.ashbyhq.com/')) return {body: JSON.stringify({jobs: [1, 2].map(n => ({id: `a906a364-236d-4c41-a844-dced0c39493${n}`, title: `Software Engineer ${n}`, location: 'New York', isListed: true, workplaceType: 'Onsite', jobUrl: `https://jobs.ashbyhq.com/distyl/a906a364-236d-4c41-a844-dced0c39493${n}`, descriptionHtml: `<p>Build Python pipelines${n === 1 ? ' on AWS with Kubernetes' : ' and SQL'}. 0-2 years.</p>`}))}), url, status: 200};
      if (url === 'https://distyl.ai/') return {body: `<html><nav>menu</nav><main><p>We build applied AI systems for Fortune 500 operations teams. We are a team of 80 engineers and operators.</p>${'<p>More about our work with customers across industries.</p>'.repeat(5)}</main></html>`, url, status: 200};
      if (url === 'https://distyl.ai/about') return {body: `<p>Our story. ${'We care about outcomes for customers. '.repeat(10)}</p>`, url, status: 200};
      if (url === 'https://news.example.com/distyl') return {body: `<p>Distyl raised a $175M Series B led by Lightspeed this year. ${'Coverage continues here. '.repeat(10)}</p>`, url, status: 200};
      throw new Error('HTTP 404');
    };
    const source = (store.sources()[0]).id; store.enqueue('collect', source, 'k'); await new Worker(store, fetcher as any).run(store.claim('w')!);
    const job = store.jobs().find(j => j.title === 'Software Engineer 1')!;
    assert.equal(companyKey('Distyl AI, Inc.'), 'distyl');
    assert.deepEqual(sitePages(store, job.company, store.jobs()), {guessed: false, urls: ['https://distyl.ai/', 'https://distyl.ai/about']});
    // A link added before the first build is used by it.
    store.db.prepare("INSERT INTO company_briefs (company_key,company,urls_json,updated_at) VALUES ('distyl','Distyl AI','[\"https://news.example.com/distyl\"]',0)").run();
    const b = await buildBrief(store, job.id, {fetch: fetcher as any, ollama});
    assert.match(prompt, /\[S3\] https:\/\/news\.example\.com\/distyl/); assert.doesNotMatch(prompt, /menu/);
    assert.equal(b.brief.facts.product.value, 'Applied AI systems for Fortune 500 operations teams.');
    assert.equal(b.brief.facts.stage.value, 'Series B'); assert.equal(b.brief.facts.funding.source, 'S3');
    assert.equal(b.brief.facts.teamSize, null); assert.equal(b.brief.facts.founded, null);
    assert.deepEqual(b.brief.dropped.sort(), ['founded', 'headquarters', 'teamSize']);
    assert.equal(b.brief.startup, true); // Series B (seed to Series D counts as a startup)
    assert.deepEqual(b.brief.stack.slice(0, 1), [{term: 'python', postings: 2}]);
    assert.equal(b.brief.interviewQuestions.length, 1); assert.equal(b.brief.askThem.length, 1);
    // The other job at the same company shares the brief.
    const other = store.jobs().find(j => j.title === 'Software Engineer 2')!;
    assert.equal(briefOf(store, other.id).brief.facts.stage.value, 'Series B');
    // The model being down leaves sourced facts empty but keeps the stack.
    const down = await buildBrief(store, job.id, {fetch: fetcher as any, ollama: 'http://127.0.0.1:1'});
    assert.equal(down.brief.facts.stage, null); assert.ok(down.brief.stack.length); assert.match(down.error!, /did not answer/);
    // A company known only by ATS links: <name>.com is tried, and kept only when it names the company.
    const guess = {fetch: (async (url: string) => { if (url === 'https://acme.com/') return {body: `<p>${'Welcome to Widgets Inc, the widget people. '.repeat(10)}</p>`, url}; if (url === 'https://acme.ai/') return {body: `<p>${'Acme builds agents for logistics teams. '.repeat(10)}</p>`, url}; if (url === 'https://acme.ai/about') return {body: `<p>${'About Acme. '.repeat(30)}</p>`, url}; throw new Error('HTTP 404'); }) as any, ollama: 'http://127.0.0.1:1'};
    store.db.prepare("UPDATE job_versions SET normalized_json=json_set(normalized_json,'$.company','Acme') WHERE job_id=?").run(other.id);
    const g = await buildBrief(store, other.id, guess);
    assert.deepEqual(g.sources.filter((s: any) => s.kind === 'site').map((s: any) => [s.url, !s.error]), [['https://acme.com/', false], ['https://acme.ai/', true], ['https://acme.ai/about', true]]);
  } finally { srv.close(); db.close(); rmSync(dir, {recursive: true, force: true}); }
});

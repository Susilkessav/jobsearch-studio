// One list of lanes (resume/kb/role_profiles.json) decides both the Inbox family and the resume profile, so an
// entry-level FDE posting is no longer hidden and a Product Analyst no longer gets a software engineer resume.
import test from 'node:test';
import assert from 'node:assert/strict';
import {recorded} from './recorded.ts';
import {createRequire} from 'node:module';
import {family} from '../../apps/server/src/classify.ts';
const {roleFor, RP} = createRequire(import.meta.url)('../../resume/checks/jd_terms.js');

test('each title lands in one lane, the same for the Inbox and the resume', () => {
  const cases: [string, string, string][] = [
    ['Forward Deployed Engineer - Entry Level', 'backend', 'fde'],
    ['Forward Deployed AI Engineer', 'backend', 'fde'],
    ['Solutions Engineer', 'backend', 'fde'],
    ['Data Scientist', 'ai', 'data_scientist'],
    ['Analytics Engineer', 'data', 'data_engineer'],
    ['Product Analyst', 'analytics', 'market_analyst'],
    ['Marketing Analyst', 'analytics', 'market_analyst'],
    ['Data Analyst (Ads & Sponsorships)', 'analytics', 'data_analyst'],
    ['Software Engineer - Machine Learning', 'ai', 'ml_engineer'],
    ['AI Engineer, New Grad', 'ai', 'ai_engineer'],
    ['MLOps Engineer', 'ai', 'mlops'],
    ['Software Engineer, Data Platform', 'data', 'data_engineer'],
    ['Software Engineer I', 'backend', 'software_engineer'],
  ];
  for (const [title, fam, role] of cases) {
    assert.equal(family(title), fam, title);
    assert.equal(roleFor(title), role, title);
    assert.equal(RP.profiles[role].family, fam, `${role} is labeled ${fam} in the Inbox`);
  }
});

test('titles outside your lanes stay out of the Inbox', () => {
  for (const t of ['Business Analyst', 'AI Trainer - Writing', 'Account Executive, Enterprise', 'Salesforce Developer', 'Product Manager, AI'])
    assert.equal(family(t), 'other', t);
  assert.equal(roleFor('Platform Engineer'), 'software_engineer', 'a title no profile knows gets the SWE resume');
});

test('a title naming two specialties is routed by what the posting asks for; the generic SWE profile never wins that', () => {
  const agentic = 'Build LLM agents with RAG, embeddings and a vector database; prompt engineering and LLM evaluation in Python.';
  assert.equal(roleFor('Data Scientist (Agentic AI)'), 'data_scientist', 'no posting text: first in order');
  assert.equal(roleFor('Data Scientist (Agentic AI)', agentic), 'ai_engineer');
  assert.equal(roleFor('Full Stack Software Engineer', 'Java, SQL, REST APIs, microservices, distributed systems, unit testing, AWS, Docker, Git.'), 'full_stack');
});

test('F-02 in triage: the top 3 asks proven by a fact decide apply, reach out first, or skip', async () => {
  const {mkdtempSync, writeFileSync} = await import('node:fs');
  const {join} = await import('node:path');
  const {tmpdir} = await import('node:os');
  const {spawnSync} = await import('node:child_process');
  const dir = mkdtempSync(join(tmpdir(), 'f02-'));
  const fit = (name: string, body: string) => {
    const f = join(dir, `${name}_jd.txt`); writeFileSync(f, body);
    return JSON.parse(spawnSync(process.execPath, ['resume/checks/jd_fit.js', f], {encoding: 'utf8'}).stdout);
  };
  const de = fit('acme', 'Data Engineer\nAcme\nBoston, MA\n\nRequirements\nPython and SQL for data pipelines\nAirflow orchestration\nPython, SQL, Airflow daily');
  assert.equal(de.role, 'data_engineer');
  assert.equal(de.topAsksProven, '3/3');
  assert.ok(de.topAsks.every((a: any) => a.fact), 'each ask names the fact that proves it');
  assert.ok(!de.warnings.some((w: string) => w.includes('F-02')));
  const stats = fit('beta', 'Data Scientist\nBeta\nBoston, MA\n\nRequirements\nStatistics and A/B testing\nStatistics, A/B testing, Scala\nStatistics');
  assert.equal(stats.topAsksProven, '0/3', 'a known gap is never proof, even when a fact carries its alias');
  assert.equal(stats.verdict, 'SKIP');
  // "C++, Java or Python" asks for one of them: Python is proven, so all three are met (before, a referral).
  const swe = fit('gamma', 'Software Engineer I\nGamma\nBoston, MA\n\nRequirements\nC++, Java or Python\nC++ and Java services\nC++');
  assert.equal(swe.topAsksProven, '3/3', 'alternatives met by Python');
  assert.ok(!swe.warnings.some((w: string) => w.includes('F-02')));
  const both = fit('delta', 'Software Engineer I\nDelta\nBoston, MA\n\nRequirements\nC++ and Java services\nPython scripting\nC++ and Java daily');
  assert.equal(both.topAsksProven, '1/3', 'Java is SKILLS-only: no job or project proves it');
  assert.notEqual(both.verdict, 'SKIP', 'one proven ask is a referral, not a skip');
  assert.ok(both.warnings.some((w: string) => w.includes('F-02')));
});

test('every project\'s roles are real profiles, and every profile\'s SKILLS rows are real', () => {
  const {readFileSync} = require('node:fs') as typeof import('node:fs');
  const facts = JSON.parse(readFileSync('tests/fixtures/kb/facts.json', 'utf8'));
  for (const [k, p] of Object.entries(facts.projects) as [string, any][]) for (const role of p.roles || []) assert.ok(RP.profiles[role], `${k}: role ${role}`);
  const rows = new Set(JSON.parse(readFileSync('resume/kb/skill_categories.json', 'utf8')).rows.map((r: any) => r.label));
  for (const [k, p] of Object.entries(RP.profiles) as [string, any][]) {
    for (const r of p.rows) assert.ok(rows.has(r), `${k}: row ${r}`);
  }
});

test('a data scientist resume draws on its own projects, and its role rows follow Languages as the posting orders them', async () => {
  const {execFile} = await import('node:child_process');
  const {mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync} = await import('node:fs');
  const {join} = await import('node:path');
  const {tmpdir} = await import('node:os');
  const {promisify} = await import('node:util');
  const dir = mkdtempSync(join(tmpdir(), 'rp3-')), input = join(dir, 'in');
  try {
    mkdirSync(input);
    // A posting whose generic words (Python, SQL, REST APIs, unit testing) the iPhone app's bullets also carry.
    writeFileSync(join(input, 'jd.txt'), 'Data Scientist\nAcme\nBoston, MA\n\nRequirements\nPython and SQL\nTime series forecasting, feature engineering, machine learning\nREST APIs, unit testing, PostgreSQL\n');
    await promisify(execFile)(process.execPath, ['resume/generate.js', join(input, 'jd.txt'), join(dir, 'out'), '--no-polish'], {timeout: 240000}).catch(() => null);
    const tex = readFileSync(join(dir, 'out', 'main.tex'), 'utf8'), c = JSON.parse(readFileSync(join(dir, 'out', 'checks.json'), 'utf8'));
    assert.equal(c.roleType, 'data_scientist');
    assert.ok(tex.includes('Shelfwise'), 'the forecasting project is on the page');
    // Every project shown is from the role's own pool (role_profiles.json).
    const names = ['Kiln Lab', 'Shelfwise', 'ChefNotes', 'Lift Watch'];
    const section = tex.slice(tex.indexOf('\\section{PROJECTS}'), tex.indexOf('\\section{', tex.indexOf('\\section{PROJECTS}') + 1));
    const shown = [...section.matchAll(/^\\textbf\{([^}]*)\}/gm)].map(m => m[1]);
    assert.ok(shown.length >= 2 && shown.every(n => names.includes(n)), `projects: ${shown}`);
    assert.ok(!tex.includes('Trail Log'), 'the hiking app is not, while the role has its own projects to show');
    const labels = (tex.match(/^[A-Za-z\\& ]+(?= & )/gm) || []).map(s => s.replace(/\\/g, '').trim());
    const pool = RP.profiles.data_scientist.rows as string[], n = labels.filter(l => pool.includes(l)).length;
    assert.equal(labels[0], 'Languages');
    assert.ok(labels.slice(1, 1 + n).every(l => pool.includes(l)), `the role's rows come next: ${labels.join(', ')}`);
    assert.ok(labels.includes('Machine Learning') && labels.indexOf('Machine Learning') <= n, 'Machine Learning is among them');
    assert.equal(c.ok, true, c.fails.join('; '));
  } finally { rmSync(dir, {recursive: true, force: true}); }
});

test('a posting about a project\'s subject brings that project into the role\'s pool; perks don\'t count', async () => {
  const {execFile} = await import('node:child_process');
  const {mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync} = await import('node:fs');
  const {join} = await import('node:path');
  const {tmpdir} = await import('node:os');
  const {promisify} = await import('node:util');
  const {subjectHits} = require('../../resume/checks/jd_terms.js');
  const words = ['health', 'wellness'];
  assert.equal(subjectHits('We offer health, dental and vision insurance. Wellness stipend. Health benefits.', words), 0);
  assert.equal(subjectHits('We build health tools. Health data. Healthspan. Wellness.\nGreat health benefits.', words), 4);
  const dir = mkdtempSync(join(tmpdir(), 'rp-subj-')), input = join(dir, 'in');
  try {
    mkdirSync(input);
    // A product analyst (market_analyst) posting at a health wearable company; the role's own pool is shelfwise and kilnlab.
    writeFileSync(join(input, 'jd.txt'), 'Product Analyst\nPulseband\nBoston, MA\n\nAbout us\nPulseband makes a health wearable. Members track health, sleep and fitness. Our health science team studies recovery. We turn health data into wellness insights.\n\nRequirements\nSQL and Python\nA/B testing, dashboards, product metrics\n');
    await promisify(execFile)(process.execPath, ['resume/generate.js', join(input, 'jd.txt'), join(dir, 'out'), '--no-polish'], {timeout: 240000}).catch(() => null);
    const tex = readFileSync(join(dir, 'out', 'main.tex'), 'utf8'), c = JSON.parse(readFileSync(join(dir, 'out', 'checks.json'), 'utf8'));
    assert.equal(c.roleType, 'market_analyst');
    assert.ok(!JSON.parse(readFileSync('tests/fixtures/kb/facts.json', 'utf8')).projects.traillog.roles.includes('market_analyst'), 'the health app is outside this role\'s pool');
    assert.ok(tex.includes('Trail Log'), 'the health app is on the page');
    assert.equal(c.ok, true, c.fails.join('; '));
  } finally { rmSync(dir, {recursive: true, force: true}); }
});

test('every project that can be shown names its subject words, each a working pattern', () => {
  const {readFileSync} = require('node:fs') as typeof import('node:fs');
  const {subjectHits} = require('../../resume/checks/jd_terms.js');
  for (const [k, p] of Object.entries(JSON.parse(readFileSync('tests/fixtures/kb/facts.json', 'utf8')).projects) as [string, any][]) {
    if (p.status === 'unavailable') continue;
    assert.ok(Array.isArray(p.subject) && p.subject.length, `${k} has subject words`);
    assert.ok(subjectHits('We make games.', p.subject) >= 0, `${k}: the words make a valid pattern`);
  }
  assert.equal(subjectHits('Our recipe platform. Cooking videos. Grocery lists. Baking tips. Kitchen tools.', JSON.parse(readFileSync('tests/fixtures/kb/facts.json', 'utf8')).projects.chefnotes.subject), 5);
});

test('every profile has a role guide, and every fact a guide names is a real fact', () => {
  const {readFileSync} = require('node:fs') as typeof import('node:fs');
  const guide = readFileSync('resume/kb/ROLE_GUIDES.md', 'utf8');
  const ids = new Set(JSON.parse(readFileSync('tests/fixtures/kb/facts.json', 'utf8')).facts.map((f: any) => f.id));
  const sections = new Set([...guide.matchAll(/^## (\w+)$/gm)].map(m => m[1]));
  assert.deepEqual([...RP.order].sort(), [...sections].sort());
  assert.doesNotMatch(guide, /`[a-z]+\.[a-z-]+`(?<!\.json`)/, 'the shared guide names nobody\'s facts');
  const own = readFileSync('tests/fixtures/kb/ROLE_ANGLES.md', 'utf8');
  for (const [, id] of own.matchAll(/`([a-z]+\.[a-z-]+)`/g)) if (!id.endsWith('.json')) assert.ok(ids.has(id), `${id} is in facts.json`);
});

test('Balanced: each rewrite gets its role guide, and a guide Avoid word its fact never says is refused', async () => {
  const {execFile} = await import('node:child_process');
  const {createServer} = await import('node:http');
  const {mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync} = await import('node:fs');
  const {join} = await import('node:path');
  const {tmpdir} = await import('node:os');
  const {promisify} = await import('node:util');
  const prompts: string[] = [];
  const ollama = createServer((req, res) => {
    let body = ''; req.on('data', d => body += d); req.on('end', () => {
      if (req.url === '/api/tags') return void res.end('{"models":[]}');
      const p = JSON.parse(body).messages[0].content; prompts.push(p);
      const current = (/Current bullet: (.*)/.exec(p) || [])[1] || '';
      // The current bullet with one word swapped for "production": same numbers and terms, so only the guide refuses it
      // (projects are personal and peer-tested; no project fact says production).
      res.end(JSON.stringify({message: {content: current.replace(/\b(the|a|an)\b/i, 'production')}}));
    });
  });
  await new Promise<void>(r => ollama.listen(0, '127.0.0.1', r));
  const dir = mkdtempSync(join(tmpdir(), 'rpa-')), input = join(dir, 'in');
  try {
    mkdirSync(input);
    writeFileSync(join(input, 'jd.txt'), 'AI Engineer\nAcme\nBoston, MA\n\nRequirements\nPython, LLM agents and RAG with guardrails and embeddings.\nLLM evaluation, prompt engineering, vector databases, CI/CD and pytest.\nOpenAI and REST APIs.\n');
    await promisify(execFile)(process.execPath, ['resume/generate.js', join(input, 'jd.txt'), join(dir, 'out')],
      {env: {...process.env, OLLAMA_URL: `http://127.0.0.1:${(ollama.address() as any).port}`}, timeout: 240000}).catch(() => null);
    const c = JSON.parse(readFileSync(join(dir, 'out', 'checks.json'), 'utf8'));
    assert.equal(c.roleType, 'ai_engineer');
    assert.ok(prompts.length > 0, 'the lead entry was reworded');
    assert.ok(prompts.every(p => p.includes('Who reads this resume') && p.includes('Reader: an applied AI lead')), 'every rewrite carries the ai_engineer guide');
    assert.ok(prompts.every(p => p.includes('strongest relevant accomplishment') && p.includes('qualitative result')),
      'every rewrite receives the permanent evidence policy, not only a role-specific example');
    assert.ok(prompts.every(p => p.includes('STAR (Situation, Task, Action, Result)')
      && p.includes('What you did:') && p.includes('Your part:')),
      'every rewrite receives compressed STAR guidance and the recorded contribution');
    assert.ok(prompts.some(p => p.includes('The problem:') && p.includes('Why it mattered:')),
      'rewrites receive recorded context and result rather than inventing a STAR story');
    assert.ok(prompts.some(p => /^- [a-z]+\.[a-z-]+: /m.test(p)), "a rewrite gets the guide's line about its own fact");
    assert.ok(c.polish.results.some((r: any) => !r.kept && r.why.some((w: string) => w.includes('"production"'))), 'the guide Avoid word is refused');
    assert.equal(c.polish.accepted, 0);
    assert.equal(c.ok, true);
  } finally { ollama.close(); rmSync(dir, {recursive: true, force: true}); }
});

test("the 30-second check scores 6 points: a story first and a link to click join title, asks, number and scale", async () => {
  const {readFileSync} = await import('node:fs');
  const {glance} = await import('../../apps/server/src/requirements.ts');
  const gold = readFileSync('tests/fixtures/kb/examples/data_engineer_example.tex', 'utf8');
  const job = {title: 'Data Engineer', description: 'Requirements\nPython, SQL and Airflow data pipelines.\n'};
  const g = glance(gold, job), c = Object.fromEntries(g.checks.map((x: any) => [x.name, x]));
  assert.equal(g.checks.length, 6);
  assert.equal(c['A story first'].ok, true, 'the example opens on the failure root cause, its hook');
  assert.equal(c['A link to click'].ok, true, c['A link to click'].detail);
  assert.match(g.score, /^\d\/6$/);
  // The same page opening on a duty, and its projects stripped of links.
  const duty = gold.replace(/(\\section\{WORK EXPERIENCE\}[\s\S]*?\\item )[^\n]*?(?<!\\)(% f:)[\w.,-]+/, '$1Linked Microsoft Fabric to the Databricks catalog for 60 governed tables, back to the scanner each one came from. $2copperfern.governance')
    .replace(/\\href\{https:\/\/(?:github|example)[^}]*\}\{[^\n]*?\}\}/g, '');
  const d = Object.fromEntries(glance(duty, job).checks.map((x: any) => [x.name, x]));
  assert.equal(d['A story first'].ok, false, d['A story first'].detail);
  assert.match(d['A story first'].detail, /reads as a duty/);
  assert.equal(d['A link to click'].ok, false, d['A link to click'].detail);
});

test('the benchmark has role cases for every profile, each a stored posting by job id', recorded('docs/WRITING-QUALITY-BENCHMARK.md'), () => {
  const {readFileSync} = require('node:fs') as typeof import('node:fs');
  const doc = readFileSync('docs/WRITING-QUALITY-BENCHMARK.md', 'utf8');
  // The same row shape ops/writing-benchmark.ts reads.
  const rows = [...doc.matchAll(/^\| (R\d\d) \| (\w+) \| ([0-9a-f]{8}) \| ([^|]+)\| ([^|]+)\|$/gm)];
  assert.equal(rows.length, 19);
  assert.deepEqual([...new Set(rows.map(r => r[2]))].sort(), [...RP.order].sort(), 'every role profile has a case');
  assert.equal(new Set(rows.map(r => r[3])).size, rows.length, 'one posting per case');
  assert.ok(rows.every((r, i) => r[1] === `R${String(i + 1).padStart(2, '0')}` && r[5].trim().length > 20));
});

test("the lead is whichever entry matches the posting more, not the role's usual lead", async () => {
  const {execFile} = await import('node:child_process');
  const {mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync} = await import('node:fs');
  const {join} = await import('node:path');
  const {tmpdir} = await import('node:os');
  const {promisify} = await import('node:util');
  const dir = mkdtempSync(join(tmpdir(), 'lead-')), input = join(dir, 'in');
  try {
    mkdirSync(input);
    // An FDE posting about integrations and data: Copperfern's 5 carrier systems and pipelines prove it more than a project.
    writeFileSync(join(input, 'jd.txt'), 'Forward Deployed Engineer\nAcme\nBoston, MA\n\nRequirements\nPython and SQL, integrating REST APIs from many source systems into data pipelines.\nETL, data quality checks and Airflow orchestration.\nDebugging failures with cross-functional teams.\n');
    await promisify(execFile)(process.execPath, ['resume/generate.js', join(input, 'jd.txt'), join(dir, 'out'), '--no-polish'], {timeout: 240000}).catch(() => null);
    const c = JSON.parse(readFileSync(join(dir, 'out', 'checks.json'), 'utf8'));
    assert.equal(RP.profiles.fde.lead, 'projects', "the FDE profile's usual lead is a project");
    assert.deepEqual([c.roleType, c.lead, c.ok], ['fde', 'work', true]);
  } finally { rmSync(dir, {recursive: true, force: true}); }
});

test('a level written as a Roman-numeral character never reaches the headline', () => {
  const {titleCore} = require('../../resume/checks/jd_terms.js');
  assert.equal(titleCore('Software Engineer Ⅰ'), 'Software Engineer', 'Ⅰ (U+2160) reads as I, a level word');
  assert.equal(titleCore('Data Engineer Ⅱ, Platform'), 'Data Engineer');
});

test('Truthful drafts lead Copperfern with proof of the job’s work despite repeated technology names', async () => {
  const {execFile} = await import('node:child_process');
  const {mkdtempSync, writeFileSync, readFileSync, rmSync} = await import('node:fs');
  const {join} = await import('node:path');
  const {tmpdir} = await import('node:os');
  const {promisify} = await import('node:util');
  const dir = mkdtempSync(join(tmpdir(), 'resume-evidence-'));
  try {
    const input = join(dir, 'jd.txt'), output = join(dir, 'out');
    const jd = 'Data Engineer\nAcme\nUS\n\nResponsibilities:\nDiagnose failed loads and lost scans in nightly runs.\n'
      + 'Requirements:\nPython, SQL, and Airflow.\nNice to have:\nDatabricks, Parquet, and data contracts.\n';
    writeFileSync(input, jd + 'Databricks and Parquet.\n'.repeat(6));
    writeFileSync(join(dir, 'mode.json'), '"truthful"');
    await promisify(execFile)(process.execPath, ['resume/generate.js', input, output, '--no-polish'],
      {env: {...process.env, NO_NET: '1'}, timeout: 240_000});
    const tex = readFileSync(join(output, 'main.tex'), 'utf8');
    const checks = JSON.parse(readFileSync(join(output, 'checks.json'), 'utf8'));
    const facts = JSON.parse(readFileSync('tests/fixtures/kb/facts.json', 'utf8'));
    const rca = facts.facts.find((f: any) => f.id === 'copperfern.late-scan');
    const intern = tex.slice(tex.indexOf('extended from Co-op'), tex.indexOf('Data Platform Co-op'));
    const first = /^\\item (.+) % f:(.+)$/m.exec(intern);
    assert.equal(first?.[2], rca.id);
    assert.ok(rca.bullets.includes(first?.[1]), 'the selected line uses approved wording');
    assert.match(first?.[1] ?? '', /31\\%|clock change/, 'the lead shows the outcome or the cause that was found');
    assert.equal(checks.ok, true);
  } finally { rmSync(dir, {recursive: true, force: true}); }
});

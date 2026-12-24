// Phase 19: the match in the posting's own lines, against the resume's own bullets (shown, only in SKILLS, not on
// it), Node / Go / full-stack in the dictionary, a recruiter's 30-second check on the top third of the page, and
// Insights by resume mode, match and referral, with the mode the numbers favour. And no headline under the contact line
// (L-16, removed by the owner).
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, relative} from 'node:path';
import Fastify from 'fastify';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {ROOT} from '../../apps/server/src/studio.ts';
import {skillsIn} from '../../apps/server/src/answers.ts';
import {requirementRoutes} from '../../apps/server/src/requirements.ts';
import {insightRoutes} from '../../apps/server/src/insights.ts';

const JD = `REQUIRED QUALIFICATIONS
Experience with Python and SQL.
Experience with Docker in production.
Experience with TensorFlow.
Experience shipping full-stack products alongside Node, Python, or Go.`;
const TEX = String.raw`\begin{document}
{\Large\textbf{TEST PERSON}}\\
\section{SKILLS}
Languages & \mbox{Python}, \mbox{SQL}, \mbox{Docker}. \\
\section{WORK EXPERIENCE}
\textbf{Copperfern} -- \textit{Regional freight network} \hfill Toledo, OH \\
\textit{Junior Data Engineer} \hfill \textbf{Jul 2024 -- Apr 2025}
\begin{itemize}
\item Moved 7 PySpark pipelines in \textbf{Python} to \textbf{18M+} parcel scans a day, on time 99.5\% of nights. % f:copperfern.scan-volume
\item Cut failed loads \textbf{31\%} across 9 Airflow workflows by storing scan times in UTC. % f:copperfern.late-scan
\end{itemize}
\section{PROJECTS}
\textbf{A project} \hfill \textbf{2025}
\begin{itemize}
\item Wrote a long project sentence about a classifier, its training data, its evaluation and its release to users. % f:shelfwise.split
\item Wrote another long project sentence about orchestration, retries, alerting and the reports it sends each day. % f:shelfwise.dags
\item Wrote a third long project sentence about a dashboard of ratings across train, validation and test sets. % f:shelfwise.loans
\item Wrote a fourth long project sentence so the work entry above sits inside the first third of the page text. % f:shelfwise.split
\end{itemize}
\end{document}`;

test('Node, Go and full-stack are read only as names', () => {
  assert.deepEqual([...skillsIn('TypeScript and React alongside Node, Python, or Go')].sort(), ['go', 'node.js', 'python', 'react', 'typescript']);
  assert.deepEqual([...skillsIn('Experience shipping full-stack products')], ['full stack']);
  for (const t of ['Go above and beyond', 'Our Go-to-market team', 'We go fast', 'Nodes in a graph']) assert.equal(skillsIn(t).size, 0, t);
});

test('Requirement lines against the resume, the 30-second check, and Insights by mode, match and referral', async () => {
  const db = database(':memory:'), store = new Store(db), app = Fastify(); requirementRoutes(app, store); insightRoutes(app, store);
  const dir = mkdtempSync(join(tmpdir(), 'match-')); writeFileSync(join(dir, 'main.tex'), TEX);
  const ids: string[] = [];
  for (let i = 0; i < 10; i++) {
    store.enqueue('import', 'manual', `c${i}`, {title: 'Senior Data Engineer, Platform', company: `Co${i}`, location: 'US', text: JD, url: `https://job-boards.greenhouse.io/co${i}/jobs/${i}`});
    await new Worker(store).run(store.claim('t')!);
  }
  for (const j of store.jobs()) ids.push(j.id);
  try {
    for (const id of ids) store.event(id, 'resume_drafted', {dir: relative(ROOT, dir), ok: true, mode: 'aggressive'});
    const r = (await app.inject({url: `/api/v1/jobs/${ids[0]}/requirements`})).json();
    const line = (t: string) => r.required.find((x: any) => x.line.startsWith(t));
    assert.deepEqual([line('Experience with Python').resume, line('Experience with Python').proof.length > 0], ['shown', true], 'a bullet shows it');
    assert.match(line('Experience with Python').proof[0], /Python/);
    assert.equal(line('Experience with Docker').resume, 'listed', 'only the SKILLS list names it');
    assert.equal(line('Experience with TensorFlow').resume, 'missing', 'your facts back it, this page does not say it');
    // Met: Grant Desk's facts back full stack and Node.js.
    assert.deepEqual([line('Experience shipping').status, line('Experience shipping').gaps], ['met', []]);
    assert.deepEqual([r.summary.required, r.summary.resume], [4, {shown: 2, listed: 1, missing: 1}]);
    // The recruiter's check on the top third: the title's own words, a number, a scale; the top asks named.
    const c = Object.fromEntries(r.glance.checks.map((x: any) => [x.name, x]));
    assert.equal(c["The posting's title"].ok, true, '"Data Engineer" is in the first title read');
    assert.deepEqual([c['A number'].ok, c['A scale or employer someone can place'].ok], [true, true]);
    assert.match(c['A scale or employer someone can place'].detail, /Copperfern, 18M\+/);
    assert.match(c['Its top asks'].detail, /python ✓/);
    // By meaning, with the local embedding model down: the card says why, nothing fails.
    const saved = process.env.OLLAMA_URL; process.env.OLLAMA_URL = 'http://127.0.0.1:9';
    try {
      const m = (await app.inject({url: `/api/v1/jobs/${ids[0]}/meaning`})).json();
      assert.deepEqual([m.available, m.lines.length], [false, 0]);
      assert.match(m.why, /ollama pull nomic-embed-text/);
    } finally { if (saved === undefined) delete process.env.OLLAMA_URL; else process.env.OLLAMA_URL = saved; }

    // Insights: ten applications drafted in Aggressive, three interviews, one referral before applying.
    db.prepare("INSERT INTO messages (id,job_id,channel,direction,state,body,created_at,outreach_evidence) VALUES ('m1',?,'email','in','received','Happy to refer you',?,?)")
      .run(ids[0], Date.now() - 1000, JSON.stringify({outcome: 'referred'}));
    for (const id of ids) store.event(id, 'submitted', {evidence: 'user_report'});
    for (const id of ids.slice(0, 3)) store.event(id, 'status', {status: 'interviewing'});
    const f = (await app.inject({url: '/api/v1/insights'})).json();
    assert.deepEqual([f.byMode.aggressive.n, f.byMode.aggressive.interview, f.byMode.aggressive.tooFew], [10, 3, false]);
    assert.equal(f.byMatch['every required line'].n, 10, '4 of 4 required lines met (full stack and Node.js backed since Nov 20)');
    assert.deepEqual([f.byReferral.referred.n, f.byReferral['no referral'].n], [1, 9]);
    assert.equal(f.modePick, null, 'recent applications in only one mode cannot justify a comparison');
  } finally { await app.close(); db.close(); rmSync(dir, {recursive: true, force: true}); }
});

test('A draft has no headline, fixed bullets per entry (4/3/3/3, projects 3, Kiln Lab its 2) and no fact in more than 2 bullets', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'headline-'));
  try {
    writeFileSync(join(dir, 'jd.txt'), `Senior Data Engineer, Platform\nAcme\nUS\n\n${JD}\nBuild Airflow data pipelines in Python and SQL.`);
    await promisify(execFile)(process.execPath, ['resume/generate.js', join(dir, 'jd.txt'), join(dir, 'out'), '--no-polish'], {timeout: 240000}).catch(() => null);
    const tex = readFileSync(join(dir, 'out', 'main.tex'), 'utf8'), c = JSON.parse(readFileSync(join(dir, 'out', 'checks.json'), 'utf8'));
    assert.equal(tex.split('\n').some(l => /%\s*headline\s*$/.test(l)), false);
    assert.match(tex, /\n\\end\{center\}/, 'the contact block closes right after the contact line');
    assert.deepEqual(c.fails.filter((x: string) => /\[(L-0[456]|L-16|A-0[12]|P-0[26])\]/.test(x)), []);
    assert.equal(c.pages, 1);
    const counts = tex.split('\\begin{itemize}').slice(1).map(b => (b.split('\\end{itemize}')[0].match(/\\item /g) || []).length);
    const work = c.lead === 'work' ? counts.slice(0, 5) : counts.slice(-5), projects = c.lead === 'work' ? counts.slice(5) : counts.slice(0, -5);
    assert.deepEqual(work, [2, 4, 3, 3, 3], 'Mapleroot 2 (newest, on top), Intern 4, Co-op 3, Quillon 3, Brightkelp 3');
    assert.match(tex, /\\section\{WORK EXPERIENCE\}\n\\vspace\{1pt\}\n\\textbf\{Mapleroot\} \\hfill Remote/);
    assert.match(tex, /\\textit\{Web Developer\} -- Volunteer \\hfill \\textbf\{Sep 2026/, 'volunteer work says so');
    assert.deepEqual(c.fails.filter((x: string) => /L-10/.test(x)), []);
    // Kiln Lab has only 2 proven bullets and shows both; every other project has 3.
    const kiln = tex.split('\\begin{itemize}').slice(1).findIndex((_, i, all) => (tex.split('\\begin{itemize}')[i] || '').includes('Kiln Lab'));
    assert.ok(projects.length >= 2 && projects.every((n, i) => n === 3 || (n === 2 && (c.lead === 'work' ? i + 5 : i) === kiln)), `projects: ${projects}`);
    const uses: Record<string, number> = {};
    for (const m of tex.matchAll(/% f:([\w.,-]+)/g)) for (const id of m[1].split(',')) uses[id] = (uses[id] || 0) + 1;
    assert.ok(Math.max(...Object.values(uses)) <= 2, 'no fact behind a third bullet (W-24)');
  } finally { rmSync(dir, {recursive: true, force: true}); }
});

test('a full-stack project is drafted with its repo link and passes every check', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'private-'));
  try {
    writeFileSync(join(dir, 'jd.txt'), 'Full Stack Engineer\nAcme\nBoston, MA\n\nRequirements\nTypeScript, React and Node.js; REST APIs; integration testing and end-to-end testing with Playwright.\nLLM features with guardrails and LLM observability; caching; SQL.\n');
    await promisify(execFile)(process.execPath, ['resume/generate.js', join(dir, 'jd.txt'), join(dir, 'out'), '--no-polish'], {timeout: 240000}).catch(() => null);
    const tex = readFileSync(join(dir, 'out', 'main.tex'), 'utf8'), c = JSON.parse(readFileSync(join(dir, 'out', 'checks.json'), 'utf8'));
    const head = tex.split('\n').find(l => l.startsWith('\\textbf{Grant Desk}')) || '';
    assert.ok(head, 'Grant Desk is on a full-stack page');
    assert.ok(head.includes('github.com/janedoe/grant-desk'), 'its repo link');
    assert.deepEqual(c.fails, []);
  } finally { rmSync(dir, {recursive: true, force: true}); }
});

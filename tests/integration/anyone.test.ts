// Studio works from anyone's facts, not only the sample's. Three made-up people: Jane, a new graduate on a visa
// (tests/fixtures/kb); a US citizen with eight years of work and no projects; a career changer with one job and a
// certificate (tests/fixtures/people). Each gets a one-page resume of their own sections, and fit results by their rules.
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile, execFileSync} from 'node:child_process';
import {cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';

const PEOPLE = {jane: 'tests/fixtures/kb', veteran: 'tests/fixtures/people/veteran', changer: 'tests/fixtures/people/changer'};
type Who = keyof typeof PEOPLE;
const dir = mkdtempSync(join(tmpdir(), 'anyone-'));
test.after(() => rmSync(dir, {recursive: true, force: true}));
// A copy of the person's own folder, with its facts built, so nothing is written beside the fixtures.
function folder(who: Who, template?: string) {
  const kb = join(dir, `${who}-${template || 'own'}`), file = join(kb, 'profile.json');
  cpSync(PEOPLE[who], kb, {recursive: true});
  if (template) writeFileSync(file, JSON.stringify({...JSON.parse(readFileSync(file, 'utf8')), resume: {template}}));
  const said = execFileSync(process.execPath, ['resume/kb/build.js'], {env: env(kb), encoding: 'utf8'});
  assert.doesNotMatch(said, /won't be used|not on a resume/, `${who}: every line can be used`);
  return kb;
}
const env = (kb: string) => { const e: NodeJS.ProcessEnv = {...process.env, STUDIO_KB: kb, NO_NET: '1'}; delete e.STUDIO_PROFILE; return e; };
const node = (kb: string, ...args: string[]) => new Promise<string>(done => execFile(process.execPath, args, {env: env(kb), timeout: 240_000}, (_e, out, err) => done(out + err)));

const BACKEND = 'Backend Engineer\nExample Co\nDenver, CO\n\nRequirements:\nJava, SQL, PostgreSQL, REST API and Kafka experience.\nCI/CD, Docker and unit testing.\nYou will build backend services and debug outages.\n';
const ANALYST = 'Data Analyst\nExample Co\nAkron, OH\n\nRequirements:\nSQL, Excel, Tableau and data analysis.\nYou will build dashboards and check data quality.\nPython is a plus.\n';
async function resume(who: Who, jd: string, template?: string) {
  const kb = folder(who, template), out = join(dir, `out-${who}-${template || 'own'}`), jdFile = join(kb, 'jd.txt');
  writeFileSync(jdFile, jd);
  const said = await node(kb, 'resume/generate.js', jdFile, out, '--no-polish');
  const c = JSON.parse(readFileSync(join(out, 'checks.json'), 'utf8')), tex = readFileSync(join(out, 'main.tex'), 'utf8');
  assert.equal(c.ok, true, `${who} ${template || ''}: ${c.fails.join('\n')}${said}`);
  assert.equal(c.pages, 1);
  return {c, tex, sections: [...tex.matchAll(/\\section\{([^}]+)\}/g)].map(m => m[1])};
}

test('each person gets a one-page resume with only the sections they have', async () => {
  const [vet, changer, classic] = await Promise.all([resume('veteran', BACKEND), resume('changer', ANALYST), resume('jane', BACKEND, 'classic')]);
  assert.deepEqual(vet.sections, ['SKILLS', 'WORK EXPERIENCE', 'EDUCATION']);
  assert.match(vet.tex, /ALEX SAMPLE/);
  assert.equal(vet.tex.match(/\\textbf\{Harborline Freight\}/g)?.length, 1, 'two jobs at one employer share its header');
  for (const title of ['Senior Backend Engineer', 'Backend Engineer', 'Software Engineer', 'Junior Developer']) assert.ok(vet.tex.includes(`\\textit{${title}}`), title);
  assert.deepEqual(changer.sections, ['SKILLS', 'WORK EXPERIENCE', 'CERTIFICATIONS', 'EDUCATION']);
  assert.equal(changer.c.bullets.length, 5, 'one job shows everything it has');
  assert.match(changer.tex, /Maple \\& Main School District/);
  assert.deepEqual([...classic.sections].sort(), ['EDUCATION', 'PROJECTS', 'PUBLICATIONS', 'SKILLS', 'WORK EXPERIENCE']);
  for (const {tex} of [vet, changer]) assert.doesNotMatch(tex, /jane|copperfern|mapleroot|quillon|data structures and/i, 'nothing of the sample person');
});

test('the roomy template, and your own LaTeX', async () => {
  await resume('veteran', BACKEND, 'roomy');
  const kb = folder('changer', 'compact'), out = join(dir, 'own-tex'), jd = join(kb, 'jd.txt');
  writeFileSync(jd, ANALYST);
  writeFileSync(join(kb, 'template.tex'), readFileSync('resume/templates/classic.tex', 'utf8').replace('\\begin{document}', '\\begin{document}% mine'));
  await node(kb, 'resume/generate.js', jd, out, '--no-polish');
  assert.match(readFileSync(join(out, 'main.tex'), 'utf8'), /\\begin\{document\}% mine/, 'a template.tex in your folder comes before the built-in ones');
  assert.equal(JSON.parse(readFileSync(join(out, 'checks.json'), 'utf8')).ok, true);
});

test('the fit check follows each person\'s own visa, citizenship and years', async () => {
  const kbs = {jane: folder('jane', 'x'), veteran: folder('veteran', 'x'), changer: folder('changer', 'x')};
  const fit = async (who: Who, title: string, body: string, n: number) => {
    const file = join(kbs[who], `jd-${n}.txt`);
    writeFileSync(file, `${title}\nExample Co\nDenver, CO\n\n${body}\n`);
    return JSON.parse(await node(kbs[who], 'resume/checks/jd_fit.js', file));
  };
  const SKILLS = 'Requirements:\nSQL and data analysis.\n';
  // [title, posting, who a rule of it stops, what the reason says]
  const cases: [string, string, Who[], RegExp][] = [
    ['Data Analyst', SKILLS, [], /./],
    ['Data Analyst', `${SKILLS}We do not sponsor visas.`, ['jane'], /NOT sponsor/],
    ['Data Analyst', `${SKILLS}US citizenship is required. Must be a citizen.`, ['jane'], /citizenship/],
    ['Data Analyst', `${SKILLS}Must be able to obtain a security clearance.`, ['jane'], /clearance/i],
    ['Data Analyst', `${SKILLS}An active Top Secret clearance.`, ['jane', 'veteran'], /clearance/i],
    ['Data Analyst', `${SKILLS}Subject to ITAR.`, ['jane'], /ITAR/],
    ['Data Analyst', `${SKILLS}This is a W2 only contract.`, ['jane'], /Contract/],
    ['Senior Data Analyst', `${SKILLS}5+ years of experience.`, ['jane', 'changer'], /experience range/],
    ['Data Analyst', `${SKILLS}12+ years of experience.`, ['jane', 'veteran', 'changer'], /experience range/],
  ];
  await Promise.all(cases.map(async ([title, body, stopped, why], n) => {
    for (const who of Object.keys(PEOPLE) as Who[]) {
      const r = await fit(who, title, body, n), hit = r.blockers.some((b: string) => why.test(b));
      assert.equal(hit, stopped.includes(who), `${who}: ${title} / ${body.replace(SKILLS, '')} -> ${r.verdict} ${r.blockers}`);
      if (!stopped.length) assert.notEqual(r.verdict, 'SKIP', `${who} can apply: ${r.blockers}`);
      if (who !== 'jane') assert.doesNotMatch(JSON.stringify(r), /H-1B|lottery|LCA|cap-exempt/i, 'no visa advice for someone who needs none');
    }
  }));
});

test('an empty profile skips nothing: it says what to check', async () => {
  const kb = folder('veteran', 'y'), file = join(kb, 'jd.txt');
  writeFileSync(join(kb, 'profile.json'), '{}');
  writeFileSync(file, 'Senior Data Analyst\nExample Co\nDenver, CO\n\nRequirements:\nSQL and data analysis.\n10+ years of experience.\nMust be a US citizen. We do not sponsor visas.\n');
  const r = JSON.parse(await node(kb, 'resume/checks/jd_fit.js', file));
  assert.deepEqual(r.blockers, []);
  assert.equal(r.notes.filter((n: string) => /your profile doesn't say/.test(n)).length, 2);
});

test('letters and answers work without the optional notes about you', async () => {
  const kb = folder('changer', 'z'), file = join(dir, 'models.ts');
  writeFileSync(file, `import {kbForModels} from ${JSON.stringify(resolve('apps/server/src/answers.ts'))};\nconsole.log(kbForModels());`);
  const said = await node(kb, '--import', 'tsx', file);
  assert.match(said, /Attendance and Data Coordinator at Maple & Main School District/);
  assert.doesNotMatch(said, /jane|copperfern|ENOENT/i);
});

test('the Jobs list follows your countries, visa need and years', async () => {
  const {relevantJob} = await import('../../apps/server/src/store.ts');
  const job = (o: object) => ({title: 'Data Engineer', description: '', location: 'Austin, TX', family: 'data', geography: 'us_compatible', sponsorship: 'unknown', availability: 'open', userState: 'unread', ...o}) as any;
  const file = join(dir, 'me.json'), before = process.env.STUDIO_PROFILE;
  const as = (p: object, j: object) => { writeFileSync(file, JSON.stringify(p)); return relevantJob(job(j)); };
  process.env.STUDIO_PROFILE = file;
  try {
    const visa = {workAuthorization: {sponsorshipNowOrFuture: 'Yes'}}, none = {workAuthorization: {sponsorshipNowOrFuture: 'No'}};
    assert.equal(as(visa, {sponsorship: 'explicit_no'}), false);
    assert.equal(as(none, {sponsorship: 'explicit_no'}), true);
    assert.equal(as({jobSearch: {years: 8}}, {title: 'Senior Data Engineer'}), true);
    assert.equal(as({jobSearch: {years: 1}}, {title: 'Senior Data Engineer'}), false);
    // The level kept with a job was judged on other years, so it is judged again.
    assert.equal(as({jobSearch: {years: 8}}, {description: '6+ years of experience.', earlyCareer: {status: 'out', evidence: '', requiredYears: 6, you: '1/null'}}), true);
    const toronto = {location: 'Toronto, Canada', geography: 'explicit_conflict'};
    assert.equal(as({}, toronto), false);
    assert.equal(as({jobSearch: {countries: ['Canada']}}, toronto), true);
    assert.equal(as({jobSearch: {countries: ['Canada']}}, {}), false, 'and only there');
  } finally { if (before === undefined) delete process.env.STUDIO_PROFILE; else process.env.STUDIO_PROFILE = before; }
});

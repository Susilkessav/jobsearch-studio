// The setup page (setup.ts): a new person goes from an empty folder to a checked résumé, and nothing they didn't say is
// used. Everyone here is made up.
import test, {after, before} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {Read} from '../../apps/server/src/read-resume.ts';

const home = mkdtempSync(join(tmpdir(), 'setup-')); after(() => rmSync(home, {recursive: true, force: true}));
process.env.STUDIO_KB = join(home, 'kb'); process.env.OLLAMA_URL = 'http://127.0.0.1:9'; delete process.env.STUDIO_PROFILE;
let store: any, app: any, m: any;
before(async () => { // after STUDIO_KB is set: where.js reads it once
  m = {...await import('../../apps/server/src/db.ts'), ...await import('../../apps/server/src/store.ts'), ...await import('../../apps/server/src/api.ts'), ...await import('../../apps/server/src/read-resume.ts'),
    ...await import('../../apps/server/src/worker.ts'), ...await import('../../apps/server/src/studio.ts'), ...await import('../../apps/server/src/answers.ts')};
  store = new m.Store(m.database(':memory:')); app = await m.createApp(store);
});
after(() => app.close());
const api = async (method: 'GET' | 'PUT' | 'POST' | 'DELETE', url: string, payload?: object) => { const r = await app.inject({method, url: `/api/v1${url}`, payload: method === 'GET' ? undefined : payload ?? {}}); return {code: r.statusCode, body: r.headers['content-type']?.includes('json') ? r.json() : r.rawPayload as any}; };
const text = (f: string) => readFileSync(`tests/fixtures/resumes/${f}.txt`, 'utf8'), kb = (f: string) => JSON.parse(readFileSync(join(process.env.STUDIO_KB!, f), 'utf8'));

test('reads two layouts: marks and columns, or neither', () => {
  const a: Read = m.readResume(text('spaced')), b: Read = m.readResume(text('plain'));
  assert.deepEqual(a.jobs.map(j => [j.employer, j.title, j.dates, j.location, j.lines.length]), [['Northwind Traders', 'Senior Data Analyst', 'Jan 2022 -- Present', 'Austin, TX', 2],
    ['Northwind Traders', 'Data Analyst', 'Jun 2019 -- Dec 2021', 'Austin, TX', 1], ['Contoso Ltd.', 'Reporting Intern', 'Summer 2018 -- Aug 2018', 'Dallas, TX', 1]]);
  assert.match(a.jobs[0].lines[0].text, /spreadsheet that took two days to update\.$/, 'a wrapped bullet is one bullet');
  assert.deepEqual([a.person.first, a.person.last, a.person.email, a.person.location], ['Morgan', 'Example', 'morgan@example.com', 'Austin, TX']);
  assert.deepEqual(a.projects.map(p => [p.name, p.lines.length]), [['Bus Tracker', 2]]);
  assert.deepEqual(b.jobs.map(j => [j.employer, j.title, !!j.volunteer, j.lines.length]), [['Fabrikam Inc', 'Software Engineer', false, 2], ['Example Community College', 'Tutor', false, 1], ['Animal Shelter', 'Webmaster', true, 1]]);
  assert.deepEqual(b.education, [{school: 'Example State University', degree: 'B.S. Computer Science', dates: '2020'}]);
  // A bullet that ends at the page's edge doesn't take in the next employer.
  const edge = 'Experience\nAcme                         Dayton, OH\nEngineer                 Jan 2020 - Jan 2021\n• Moved ten nightly jobs to one queue so the morning report is ready.\nZebra Tools                  Austin, TX\nAnalyst                  Jan 2019 - Dec 2019\n• Checked every order.';
  assert.deepEqual((m.readResume(edge) as Read).jobs.map(j => [j.employer, j.lines.length]), [['Acme', 1], ['Zebra Tools', 1]]);
  // A place after a comma takes nothing from the name before it.
  assert.deepEqual(a.education.map(e => e.school), ['University of Example']);
  const named = (l: string, h: string) => { const r: Read = m.readResume(`${h}\n${l}\n`); return h === 'Education' ? r.education[0]?.school : [r.jobs[0]?.employer, r.jobs[0]?.location]; };
  for (const [l, name] of [['University of Example, Austin, United States  2019', 'University of Example'], ['Example College, Boston, MA  2019', 'Example College'], ['University of Austin, TX  2019', 'University of Austin, TX'], ['Example Institute      Toronto, Ontario, Canada  2019', 'Example Institute']]) assert.equal(named(l, 'Education'), name);
  for (const [l, was] of [['Northwind Traders, Austin, TX\nAnalyst  Jan 2020 - Jan 2021\n• Kept the books.', ['Northwind Traders', 'Austin, TX']], ['Contoso      Bengaluru, Karnataka, India\nAnalyst  Jan 2020 - Jan 2021\n• Kept the books.', ['Contoso', 'Bengaluru, Karnataka, India']]] as const) assert.deepEqual(named(l, 'Experience'), was);
  // Nothing is written by Studio: every bullet is in the source.
  const flat = (s: string) => s.replace(/\s+/g, ' ');
  for (const [r, src] of [[a, text('spaced')], [b, text('plain')]] as const) for (const l of [...r.jobs, ...r.projects].flatMap(e => e.lines)) assert.ok(flat(src).includes(l.text), l.text);
});

test('reads the layouts people use: a side column, Google Docs, and one job cut in two', async () => {
  // A side column comes first in the text, so "Contact" isn't the name.
  const side: Read = m.readResume('CONTACT\n(555) 010-0199\njordan.sample@example.com\nColumbus, OH\nSKILLS\nPython\nEDUCATION\nB.S. Computer Science\nExample State University\nJORDAN SAMPLE\nWORK EXPERIENCE\nAnalyst\nContoso | June 2023 - Present\n• Kept the books.');
  assert.deepEqual([side.person.first, side.person.last, side.person.location, side.jobs[0].employer], ['Jordan', 'Sample', 'Columbus, OH', 'Contoso']);
  const docs: Read = m.readResume('Jordan Sample\nColumbus, OH 43004\n(555) 010-0199\njordan.sample@example.com\nEXPERIENCE\nFabrikam Insurance, Columbus — Software Engineer\nJUNE 2023 - PRESENT\n● Kept the books.');
  assert.deepEqual([docs.person.phone, docs.person.location, docs.jobs[0].employer, docs.jobs[0].title, docs.jobs[0].location], ['(555) 010-0199', 'Columbus, OH', 'Fabrikam Insurance', 'Software Engineer', 'Columbus']);
  const job = {employer: 'Contoso', title: 'Intern', dates: '2022', location: '', lines: []}, of = (jobs: object[]) => m.understood({...docs, jobs});
  assert.ok(of([job]) > of([{...job, dates: ''}, {...job, title: ''}]), 'one whole job beats the same job cut in two');
});

test('an empty Studio opens, and says nothing about you', async () => {
  const s = (await api('GET', '/setup')).body;
  assert.equal(s.entered, false); assert.deepEqual(s.done, []);
  const asked = m.resolve(store, ['Degree', 'Do you have experience with Python?', 'Experience level', 'First name', 'Gender'].map((label, i) => ({id: `q${i}`, label, type: 'text', options: /Do you/.test(label) ? ['Yes', 'No'] : undefined, required: true})) as any) as any[];
  assert.deepEqual(asked.filter(x => x.value != null).map(x => [x.label, x.value]), []);
  assert.equal((await api('GET', '/profile/blanks')).code, 200);
  assert.equal((await api('POST', '/setup/preview', {look: 'classic'})).code, 409);
});

test('from a résumé to a checked one, without opening a file', async () => {
  // Word, by the tool already on a Mac; elsewhere the pasted text.
  if (existsSync('/usr/bin/textutil')) {
    writeFileSync(join(home, 'r.txt'), text('spaced')); execFileSync('/usr/bin/textutil', ['-convert', 'docx', join(home, 'r.txt')]);
    const r = await api('POST', '/setup/read', {name: 'r.docx', file: readFileSync(join(home, 'r.docx')).toString('base64')});
    assert.deepEqual([r.code, r.body.jobs], [200, 3], JSON.stringify(r.body));
  }
  assert.equal((await api('POST', '/setup/read', {text: text('spaced')})).code, 200);
  let s = (await api('GET', '/setup')).body;
  assert.equal(s.facts.jobs.length, 3, 'read twice, there once'); assert.equal(s.proposed, true);
  assert.equal(kb('facts.json').facts.length, 0, 'nothing is used until you save it');
  assert.ok(!Object.keys(s.suggested).some(k => /eeo|workAuth|jobSearch|preferences/.test(k)), 'a sensitive answer is never read from a résumé');
  assert.equal(s.suggested['education.latest.major'], 'Statistics');

  s.facts.jobs[0].lines[0].measured = 'Compared both reports for a month.';
  assert.equal((await api('PUT', '/setup/facts', {version: 'x', facts: s.facts})).code, 409);
  assert.equal((await api('PUT', '/setup/facts', {version: s.version, facts: s.facts})).code, 200);
  assert.equal((await api('PUT', '/setup/profile', {values: {...s.suggested, 'eeo.race': null, 'jobSearch.families': ['analytics'], 'jobSearch.countries': ['US'], 'jobSearch.years': '4'}})).code, 200);
  assert.equal((await api('PUT', '/setup/profile', {values: {'resume.own': 'x'}})).code, 400, 'only the fields the page shows');
  const p = kb('profile.json');
  assert.deepEqual([p.name.full, p.location.display, p.location.state, p.education.latest.degreeLevel, p.education.latest.graduationYear, p.experience.lastEmployer], ['Morgan Example', 'Austin, TX', 'Texas', "Bachelor's", '2019', 'Northwind Traders']);
  assert.deepEqual([p.workAuthorization.authorizedNow, p.eeo.race], [undefined, null]);

  const looks = await Promise.all(['classic', 'compact', 'roomy'].map(look => api('POST', '/setup/preview', {look})));
  for (const c of [looks[0], looks[2]]) assert.deepEqual([c.code, c.body.ok, c.body.fails], [200, true, []], JSON.stringify(c.body));
  assert.deepEqual([looks[1].body.ok, /P-0[45]/.test(looks[1].body.fails[0])], [false, true], 'compact is only for bullets that each fill one line, and says so');
  assert.match(execFileSync('pdftotext', [join(process.env.STUDIO_KB!, 'setup-preview/classic.pdf'), '-'], {encoding: 'utf8'}), /Languages[\s\S]*Python/);
  const pdf = await app.inject({url: '/api/v1/setup/preview/classic'});
  assert.equal(pdf.rawPayload.subarray(0, 5).toString(), '%PDF-'); assert.equal(pdf.headers['x-frame-options'], 'SAMEORIGIN');
});

test('an edit keeps what you wrote by hand; a removed line is gone', async () => {
  const s = (await api('GET', '/setup')).body, job = s.facts.jobs[0];
  assert.equal(job.lines[0].measured, 'Compared both reports for a month.');
  job.lines[1].text = 'Wrote SQL checks that caught 15% of orders missing a tax code before month end.'; s.facts.jobs.pop();
  assert.equal((await api('PUT', '/setup/facts', {version: s.version, facts: s.facts})).code, 200);
  const f = kb('facts.json'), said = JSON.stringify(f);
  assert.match(said, /15\\\\%/); assert.doesNotMatch(said, /12\\\\%|12%|Contoso/);
  assert.equal(f.facts[0].measured, 'Compared both reports for a month.');
});

test('saving facts you wrote by hand, unchanged, changes nothing', () => {
  const copy = mkdtempSync(join(home, 'hand-')); cpSync('tests/fixtures/kb', copy, {recursive: true});
  const code = "import {currentFacts, saveFacts} from './apps/server/src/setup.ts'; saveFacts(currentFacts()); process.exit(0);";
  execFileSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', code], {env: {...process.env, STUDIO_KB: copy}});
  assert.equal(readFileSync(join(copy, 'facts.json'), 'utf8'), readFileSync('tests/fixtures/kb/facts.json', 'utf8'));
});

test('your own PDF goes to a job byte for byte, and still needs your approval', async () => {
  const mine = readFileSync(join(process.env.STUDIO_KB!, 'setup-preview/roomy.pdf'));
  assert.equal((await api('POST', '/setup/own', {name: 'a.docx', file: Buffer.from('PK not a pdf').toString('base64')})).code, 415);
  const r = await api('POST', '/setup/own', {name: 'mine.pdf', file: mine.toString('base64')});
  assert.deepEqual([r.code, r.body.pages, r.body.warnings], [200, 1, []], JSON.stringify(r.body));
  store.enqueue('import', 'manual', 'm', {title: 'Data Analyst', company: 'Example', location: 'Austin, TX', text: 'Requirements\nTwo years of SQL and Python.'});
  await new m.Worker(store).run(store.claim('t')!); const job = store.jobs()[0], d = await m.tailor(store, job.id, home), dir = join(m.ROOT, d.dir);
  // Only the kinds of work you ticked (analysis, above), and any job you imported yourself.
  assert.deepEqual([{family: 'analytics', yoursAt: null}, {family: 'backend', yoursAt: null}, {family: 'backend', yoursAt: 1}].map(x => m.relevantJob({...job, ...x})), [true, false, true]);
  assert.equal(d.ok, true); assert.ok(readFileSync(join(dir, 'main.pdf')).equals(mine));
  assert.equal(store.db.prepare('SELECT count(*) n FROM artifacts WHERE approved_at IS NOT NULL').get().n, 0);
  writeFileSync(join(home, 'jd.txt'), 'x'); writeFileSync(join(home, 'main.tex'), readFileSync(join(dir, 'main.tex')));
  assert.equal((await m.gates(join(home, 'main.tex'), join(home, 'jd.txt'), false)).ok, true, 'the check before approval');
  assert.ok(readFileSync(join(home, 'main.pdf')).equals(mine));
  rmSync(join(process.env.STUDIO_KB!, 'own'), {recursive: true});
  assert.equal((await m.gates(join(home, 'main.tex'), join(home, 'jd.txt'), false)).ok, false, 'your PDF is gone: say so, never send something else');
});

test('a PDF in two columns is read in the order it was written', async () => { // last: a reading adds to the facts
  const r = await api('POST', '/setup/read', {name: 'r.pdf', file: readFileSync('tests/fixtures/resumes/two-columns.pdf').toString('base64')});
  assert.deepEqual([r.code, r.body.jobs, r.body.lines], [200, 2, 5], JSON.stringify(r.body));
});

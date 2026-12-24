// What an automatic run may open, and the recorded path that proves a page with no posting id of its own
// (UNIVERSAL-APPLYING.md 1.2 and 1.3). A path starts on the job's own posting, follows only Studio's own
// presses in its own tab, and any sign of another posting ends it. Time, an application system's address or a page's
// words never prove anything. Made-up data.
import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {autoTarget, jobsOfPosting, proofFor, unproven} from '../../apps/server/src/target.ts';

async function setup() {
  const db = database(':memory:'), store = new Store(db);
  const add = async (company: string, title: string, url?: string, more: object = {}) => {
    store.enqueue('import', 'manual', `${company}${title}${url}`, {title, company, location: 'Austin, TX', text: `${title}\nPython and SQL.`, ...(url ? {url} : {})});
    await new Worker(store).run(store.claim('t')!); const id = store.jobs().find(j => j.title === title && j.company === company)!.id;
    for (const [k, v] of Object.entries(more)) db.prepare('UPDATE job_versions SET normalized_json=json_set(normalized_json,?,json(?)) WHERE job_id=?').run(`$.${k}`, JSON.stringify(v), id);
    return id; };
  return {db, store, add};
}
const OWN = 'https://careers.acme.com/jobs/data-engineer', ICIMS = 'https://careers-acme.icims.com/jobs/1234567/login';

test('Only the job’s own posting is a target', async () => {
  const {db, store, add} = await setup();
  try {
    const gh = await add('Acme', 'Data Engineer', 'https://job-boards.greenhouse.io/acme/jobs/123?gh_src=x');
    const t = autoTarget(store, gh); assert.deepEqual([t.url && t.key, t.url && t.how], ['greenhouse:acme:123', 'own']);
    const ad = await add('Beta', 'AI Engineer', 'https://www.linkedin.com/jobs/view/ai-engineer-at-beta-4447000001');
    store.event(ad, 'employer_link', {url: 'https://job-boards.greenhouse.io/beta/jobs/9', how: 'found by the resolver', title: 'AI Engineer'});
    const code = (id: string) => { const x = autoTarget(store, id); return x.url === null ? x.code : x.url; };
    assert.equal(code(ad), 'identity_unknown', 'an ad, whatever link was saved for it');
    assert.equal(proofFor(store, {jobId: ad, url: 'https://job-boards.greenhouse.io/beta/jobs/9', formUrl: 'https://job-boards.greenhouse.io/beta/jobs/9', fresh: true}), null);
    for (const host of ['jobfound.org', 'jobspresso.co', 'www.optnation.com', 'hackajob.com'])
      assert.equal(code(await add(host, 'Engineer I', `https://${host}/job/12345-engineer`)), 'identity_unknown', `${host} lists other employers' jobs`);
    assert.equal(code(await add('NoLink', 'Engineer I')), 'identity_unknown');
    assert.equal(code(await add('Front', 'Engineer I', 'https://front.example.com/careers')), 'identity_unknown', 'a list of jobs');
    assert.equal(code(await add('Login', 'Engineer I', 'https://www.amazon.jobs/en/account/signin')), 'identity_unknown', 'a sign-in page');
    assert.equal(code('gone'), 'identity_unknown'); assert.equal(code(''), 'identity_unknown', 'no id is no job, not the first one');
    // One address saved for two roles says which job it is for neither.
    const one = await add('Shared', 'Data Engineer', 'https://shared.example.com/apply-here/open'), two = await add('Shared', 'Platform Engineer', 'https://shared.example.com/apply-here/open?utm_source=x');
    assert.deepEqual([code(one), code(two)], ['identity_conflict', 'identity_conflict']);
    // The board an import read its posting from disagrees with the link.
    assert.equal(code(await add('Odd', 'Engineer I', 'https://odd.example.com/jobs/engineer?gh_jid=5', {provider: {board: 'odd', id: '6'}})), 'identity_conflict');
  } finally { db.close(); }
});

test('Proof by id: the same posting, with its board; a Greenhouse form inside a company page', async () => {
  const {db, store, add} = await setup();
  try {
    const job = await add('Formco', 'Data Engineer', 'https://careers.formco.com/job/data?gh_jid=8402093', {provider: {board: 'formco', id: '8402093'}});
    const proof = (url: string, jobId = job) => proofFor(store, {jobId, url, formUrl: url, fresh: true});
    assert.equal(proof('https://careers.formco.com/job/data/apply?gh_jid=8402093'), null, "the employer's page isn't its form");
    assert.equal(proof('https://job-boards.greenhouse.io/embed/job_app?for=formco&token=8402093'), 'id', 'its form, by the board Studio read it from');
    assert.equal(proof('https://job-boards.greenhouse.io/embed/job_app?for=other&token=8402093'), null);
    assert.equal(proof('https://evil.example/apply?gh_jid=8402093'), null, "a number anyone can put in an address");
    assert.equal(proof('http://careers.formco.com/job/data?gh_jid=8402093'), null);
    assert.deepEqual(jobsOfPosting(store, 'https://job-boards.greenhouse.io/formco/jobs/8402093'), [job]);
    // No board known: only its own page framing that posting proves it (path-safety.test.ts).
    const bare = await add('Bareco', 'Data Engineer', 'https://careers.bareco.com/job/data?gh_jid=77');
    assert.equal(proof('https://job-boards.greenhouse.io/embed/job_app?for=bareco&token=77', bare), null);
    assert.equal(unproven(store, {jobId: bare, url: 'https://job-boards.greenhouse.io/embed/job_app?for=bareco&token=77'}).code, 'identity_unknown');
    assert.equal(unproven(store, {jobId: bare, url: 'https://job-boards.greenhouse.io/embed/job_app?for=bareco&token=78'}).code, 'identity_conflict');
    const words = await add('Acme', 'Data Engineer', OWN);
    assert.equal(proof(OWN, words), null, 'a page with no id needs a path, even at its own address');
  } finally { db.close(); }
});

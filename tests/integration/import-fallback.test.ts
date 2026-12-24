// The extension sends the page as you saw it with every import. A Greenhouse job still comes from its API (Fill needs
// it); when the server can't fetch the job (Workday's 429, a page built in JavaScript), the page text is used instead.
import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';

const text = 'Data Engineer. Build pipelines in Python, SQL and Spark for our analytics platform. '.repeat(20);
const page = {title: 'Data Engineer', company: 'Torch Technologies', location: 'Huntsville, AL', text};

test('import: page text is the fallback when fetching the job fails, never a reason to skip the API', async () => {
  const db = database(':memory:'), store = new Store(db);
  try {
    const run = async (key: string, payload: any, fetcher: any) => { const id = store.enqueue('import', 'manual', key, payload); await new Worker(store, fetcher).run(store.claim('t')!);
      return db.prepare('SELECT state, last_error_json FROM tasks WHERE id=?').get(id) as any; };
    const refuse = async () => { throw new Error('Source returned HTTP 429.'); };
    // Workday rate-limits the server: the text you saw imports the job.
    const wd = 'https://starfish.wd501.myworkdayjobs.com/Careers/job/Huntsville-AL/Entry-Level-Software-Engineer_R2206-1';
    assert.equal((await run('wd', {url: wd, ...page}, refuse)).state, 'succeeded');
    assert.match(store.jobs().find(j => j.company === 'Torch Technologies')!.description, /Build pipelines/);
    // A company page with ?gh_jid=: the Greenhouse API wins over the text when it answers...
    const gh = 'https://www.bridgewaybentech.com/job-posting?gh_jid=8917005002';
    const api = async (u: string) => {
      if (u === gh) return {url: u, status: 200, body: '<script src="https://boards.greenhouse.io/embed/job_board/js?for=bridgeway"></script>'};
      if (u === 'https://boards-api.greenhouse.io/v1/boards/bridgeway/jobs/8917005002') return {url: u, status: 200, body: JSON.stringify({id: 8917005002, title: 'Data Engineer (API)', company_name: 'Bridgeway Benefit Technologies',
        absolute_url: gh, location: {name: 'Remote'}, content: '&lt;p&gt;' + 'Own our data platform. '.repeat(30) + '&lt;/p&gt;', updated_at: '2026-11-18T00:00:00Z', questions: []})};
      throw new Error(`unexpected fetch ${u}`);
    };
    assert.equal((await run('gh', {url: gh, ...page, company: 'Bridgeway'}, api)).state, 'succeeded');
    assert.ok(store.jobs().some(j => j.title === 'Data Engineer (API)'), 'from the Greenhouse API, so Fill knows the form');
    // ...and the text is used when it doesn't.
    const gh2 = 'https://www.example-co.com/careers?gh_jid=1234567';
    assert.equal((await run('gh2', {url: gh2, ...page, company: 'Example Co'}, refuse)).state, 'succeeded');
    assert.ok(store.jobs().some(j => j.company === 'Example Co'));
    // No text and no way to fetch: it still fails with the reason (and is retried later, being a rate limit).
    assert.equal((await run('bare', {url: 'https://acme.wd5.myworkdayjobs.com/Careers/job/X/Y_R1'}, refuse)).state, 'queued');
  } finally { db.close(); }
});

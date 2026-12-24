// The same role at the same employer under another link (Tenex's LinkedIn listings per city) is flagged
// as already applied; a different title or employer is not, and nothing is merged.
import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createApp} from '../../apps/server/src/api.ts';
import {extensionToken} from '../../apps/server/src/extension.ts';
import {appliedTwins, employerKey} from '../../apps/server/src/stage.ts';

test('a job with the title and employer of one you applied to is flagged, never merged', async () => {
  const store = new Store(database(':memory:'));
  const add = async (title: string, company: string, url: string) => {
    store.enqueue('import', 'manual', url, {title, company, location: 'US', text: 'Build things with Python.', url});
    await new Worker(store).run(store.claim('t')!);
    return store.jobs().find(j => j.url === url)!.id;
  };
  const applied = await add('Forward Deployed AI Engineer', 'TENEX.AI', 'https://www.linkedin.com/jobs/view/forward-deployed-ai-engineer-at-tenex-ai-4419685024');
  const city = await add('Forward Deployed AI Engineer', 'TENEX.AI', 'https://www.linkedin.com/jobs/view/forward-deployed-ai-engineer-at-tenex-ai-4419682055');
  const ashby = await add('Forward Deployed AI Engineer', 'Tenex', 'https://jobs.ashbyhq.com/tenex/98bbb579-2007-48e4-b1cb-c6e39727505d');
  const other = await add('Forward Deployed Engineer', 'TENEX.AI', 'https://www.linkedin.com/jobs/view/forward-deployed-engineer-at-tenex-ai-4419000001');
  const elsewhere = await add('Forward Deployed AI Engineer', 'Bertram Capital Management', 'https://job-boards.greenhouse.io/bertram/jobs/1');
  store.event(applied, 'submitted', {evidence: 'user_report'});

  assert.equal(employerKey('TENEX.AI'), employerKey('Tenex, Inc.'));
  const twins = appliedTwins(store, [applied, city, ashby, other, elsewhere]);
  assert.equal(twins.get(city)?.id, applied);
  assert.equal(twins.get(ashby)?.id, applied, 'the employer page under its own ATS');
  assert.equal(twins.get(city)?.label, 'Submitted');
  assert.ok(!twins.has(applied), 'the application itself is not its own twin');
  assert.ok(!twins.has(other), 'a different title');
  assert.ok(!twins.has(elsewhere), 'a different employer');
  assert.equal(new Set([applied, city, ashby].map(id => store.job(id)!.id)).size, 3, 'still three jobs');
});

test('the side panel and the job page get the role you already applied to', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'twin-')), store = new Store(database(join(dir, 'd.sqlite'))), app = await createApp(store);
  try {
    const add = async (url: string) => {
      store.enqueue('import', 'manual', url, {title: 'Forward Deployed AI Engineer', company: 'TENEX.AI', location: 'US', text: 'Python.', url});
      await new Worker(store).run(store.claim('t')!);
      return store.jobs().find(j => j.url === url)!.id;
    };
    const applied = await add('https://www.linkedin.com/jobs/view/forward-deployed-ai-engineer-at-tenex-ai-4419685024');
    const city = 'https://www.linkedin.com/jobs/view/forward-deployed-ai-engineer-at-tenex-ai-4419682055', copy = await add(city);
    store.event(applied, 'submitted', {evidence: 'user_report'});
    const headers = {host: '127.0.0.1:4328', origin: 'chrome-extension://abcdefghijklmnop', 'x-studio-token': extensionToken()};
    const m = (await app.inject({method: 'GET', headers, url: `/api/v1/extension/match?url=${encodeURIComponent(city)}`})).json().match;
    assert.equal(m.id, copy);
    assert.equal(m.appliedTwin.id, applied);
    const d = (await app.inject({method: 'GET', headers: {host: '127.0.0.1:4328'}, url: `/api/v1/jobs/${copy}`})).json();
    assert.equal(d.appliedTwin.id, applied);
  } finally { await app.close(); rmSync(dir, {recursive: true, force: true}); }
});

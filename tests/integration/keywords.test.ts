// Keyword picker: the JD's skill terms are listed (proven or not, plus tool names Studio doesn't know), the picks are
// saved per job, and every draft of that job is written with them (must.json beside the JD the generator reads).
import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import Fastify from 'fastify';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {studio, tailor} from '../../apps/server/src/studio.ts';

test('picked JD keywords are listed, saved and passed to the resume generator', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'keywords-')), db = database(':memory:'), store = new Store(db), app = Fastify();
  try {
    store.enqueue('import', 'manual', 'kw', {title: 'Data Engineer', company: 'Example', location: 'Boston, MA',
      text: 'Requirements\nPython and SQL pipelines on Snowflake. Kubernetes a plus. Reports in DuckDB and DuckDB dashboards.'});
    await new Worker(store).run(store.claim('kw-test')!);
    const job = store.jobs()[0];
    studio(app, store, undefined as any, dir);
    const k = (await app.inject({url: `/api/v1/jobs/${job.id}/keywords`})).json();
    const terms = new Map(k.terms.map((t: any) => [t.term, t]));
    assert.equal(k.hasDraft, false);
    assert.ok((terms.get('python') as any)?.proven, 'Python is backed by a fact');
    assert.ok(k.other.some((o: any) => o.name === 'DuckDB'), 'an unknown tool name is listed separately');
    const weave = (term:string) => app.inject({method:'POST',url:`/api/v1/jobs/${job.id}/draft/rewrite-bullet`,
      payload:{line:'\\item Unverified 99999 users % f:copperfern.late-scan',term}});
    const preview = await weave('python');
    assert.equal(preview.statusCode,200);
    assert.match(preview.json().line,/Python.*% f:copperfern.late-scan/i);
    assert.doesNotMatch(preview.json().line,/99999/);
    assert.equal((await weave('kubernetes')).statusCode,422);
    const put = await app.inject({method: 'PUT', url: `/api/v1/jobs/${job.id}/keywords`, payload: {must: ['python', 'snowflake', 'python']}});
    assert.equal(put.statusCode, 200);
    assert.deepEqual((await app.inject({url: `/api/v1/jobs/${job.id}/keywords`})).json().terms.filter((t: any) => t.picked).map((t: any) => t.term).sort(), ['python', 'snowflake']);
    let seen: string[] = [];
    await tailor(store, job.id, dir, async (input, output) => {
      const f = join(dirname(input), 'must.json'); seen = existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : [];
      writeFileSync(join(output, 'main.tex'), 'tex');
      writeFileSync(join(output, 'checks.json'), JSON.stringify({ok: true, polish: {}, bullets: [], must: {asked: seen, used: seen, missing: [], unproven: []}}));
    });
    assert.deepEqual(seen, ['python', 'snowflake'], 'the generator reads the picks');
    const drafted = JSON.parse((db.prepare("SELECT details_json FROM job_events WHERE kind='resume_drafted'").get() as any).details_json);
    assert.deepEqual(drafted.must.used, ['python', 'snowflake']);
    const gen = (await app.inject({method: 'PUT', url: `/api/v1/jobs/${job.id}/keywords`, payload: {must: ['python'], generate: true}})).json();
    assert.ok(gen.taskId, 'Generate queues a new draft');
  } finally { await app.close(); db.close(); rmSync(dir, {recursive: true, force: true}); }
});

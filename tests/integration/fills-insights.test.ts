// Autofill in Insights: Fills counted by site (complete when no required question was left open), the questions left
// open most (without the side panel's "answer it under Needs you" tail), and only within the chosen days.
import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {insightRoutes} from '../../apps/server/src/insights.ts';

test('Insights fills: by site, complete or not, and what was left open most', async () => {
  const db = database(':memory:'), store = new Store(db), app = Fastify(); insightRoutes(app, store);
  store.enqueue('import', 'manual', 'f', {title: 'Data Engineer', company: 'Acme', location: 'US', text: 'Python.'});
  await new Worker(store).run(store.claim('t')!); const jobId = store.jobs()[0].id;
  const fill = (url: string, requiredOpen: number, open: string[], at = Date.now()) =>
    db.prepare("INSERT INTO job_events (id,job_id,event_key,kind,details_json,created_at) VALUES (?,?,?,'autofill',?,?)").run(`e${Math.random()}`, jobId, `k${Math.random()}`, JSON.stringify({url, summary: {requiredOpen, needsYou: open.length}, open}), at);
  fill('https://job-boards.greenhouse.io/acme/jobs/1', 0, []);
  fill('https://job-boards.greenhouse.io/acme/jobs/2', 2, ['Country: Answer it under Needs you above.', 'Pronouns: No answer yet']);
  fill('https://boards.greenhouse.io/acme/jobs/3', 1, ['Country: Answer it under Needs you above.']);
  fill('https://jobs.ashbyhq.com/acme/x', 1, ['Have you worked at a startup?']);
  fill('https://job-boards.greenhouse.io/acme/jobs/4', 1, ['Old question'], Date.now() - 60 * 86400000); // older than 30 days
  // A recipe step logged on its own (no required count), and a stopped Fill with no count: neither is a complete Fill.
  db.prepare("INSERT INTO job_events (id,job_id,event_key,kind,details_json,created_at) VALUES ('r1',?,'kr1','autofill',?,?)").run(jobId, JSON.stringify({url: 'https://job-boards.greenhouse.io/acme/jobs/1', summary: {recipe: 'workday/my-experience', filled: 30}}), Date.now());
  db.prepare("INSERT INTO job_events (id,job_id,event_key,kind,details_json,created_at) VALUES ('r2',?,'kr2','autofill',?,?)").run(jobId, JSON.stringify({url: 'https://jobs.ashbyhq.com/acme/y', summary: {filled: 2}}), Date.now());
  try {
    const r = (await app.inject({url: '/api/v1/insights/fills'})).json();
    const gh = r.sites.find((s: any) => s.site === 'Greenhouse');
    assert.deepEqual([gh.fills, gh.complete, gh.leftForYou, gh.top[0]], [3, 1, 3, {label: 'country', n: 2}]);
    assert.deepEqual(r.sites.map((s: any) => [s.site, s.fills, s.complete]), [['Greenhouse', 3, 1], ['Ashby', 2, 0]], 'a recipe step is no Fill; no count is not complete');
    assert.equal((await app.inject({url: '/api/v1/insights/fills?days=90'})).json().sites[0].fills, 4);
  } finally { await app.close(); db.close(); }
});

// One set of numbers (whole-Studio plan phase 2). Every screen's number for a thing equals the server's one count
// of it (counts.ts): Pipeline's stages, To decide in the Inbox and the sidebar, follow-ups due on Today, and "this week"
// (since Monday) and replies on Today and in Insights. Before, Applied read 157, 198 and 131 and "this week" 20 and 59.
import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {createApp} from '../../apps/server/src/api.ts';
import {studioState, weekStart} from '../../apps/server/src/counts.ts';

const TEXT = 'Requirements\nExperience with Python, SQL and Airflow data pipelines.\n0-2 years of experience.';

test('each screen shows the server\'s one count of each thing', async () => {
  process.env.OLLAMA_URL = 'http://127.0.0.1:9';
  const db = database(':memory:'), store = new Store(db), now = Date.now(), DAY = 86400000;
  for (const [i, title] of ['Data Engineer I', 'ML Engineer (New Grad)', 'Software Engineer I', 'Analytics Engineer I', 'AI Engineer I'].entries()) {
    store.enqueue('import', 'manual', `j${i}`, {title, company: `Co${i}`, location: 'Boston, MA, US', text: `${title}\n${TEXT}`});
    await new Worker(store).run(store.claim('t')!);
  }
  const [a, b, c, d] = store.jobs().map(j => j.id), app = await createApp(store);
  try {
    // One sent this week and answered, one sent an hour before Monday (last week), one being prepared, one with a follow-up due; one to decide.
    const at = (jobId: string, kind: string, when: number, details = {}) =>
      db.prepare('INSERT INTO job_events (id,event_key,job_id,kind,details_json,created_at) VALUES (?,?,?,?,?,?)').run(`${jobId}${kind}${when}`, `${jobId}${kind}${when}`, jobId, kind, JSON.stringify(details), when);
    at(a, 'submitted', Math.max(weekStart(now), now - 60000), {evidence: 'user_report'}); at(a, 'reply_received', now);
    at(b, 'submitted', weekStart(now) - 3600000, {evidence: 'user_report'});
    at(c, 'prepare_queued', now);
    db.prepare("INSERT INTO followups (id,job_id,kind,note,due_at,created_at) VALUES ('f1',?,'application','Check in',?,?)").run(d, now - DAY, now - 2 * DAY);
    db.prepare("INSERT INTO followups (id,job_id,kind,note,due_at,created_at) VALUES ('f2',?,'application','Later',?,?)").run(d, now + 9 * DAY, now);

    const get = async (url: string) => { const r = await app.inject(url); assert.equal(r.statusCode, 200, `${url}: ${r.body}`); return r.json(); };
    const n = await get('/api/v1/counts');
    const tabs: Record<string, number> = {};
    for (const r of (await get('/api/v1/applications')).applications) tabs[r.tab] = (tabs[r.tab] || 0) + 1;
    assert.deepEqual(n.stages, tabs, "Pipeline's tabs are the counts' stages");
    assert.equal(n.stages.submitted, 2); assert.equal(n.stages.preparing, 1);
    assert.equal(n.toDecide, (await get('/api/v1/stats')).inbox, 'the sidebar and Inbox tab');
    assert.equal(n.toDecide, (await get('/api/v1/jobs?view=relevant&limit=100')).total, "the Inbox's own list");
    assert.equal(n.followupsDue, (await get('/api/v1/today')).followups.length, "Today's follow-ups");
    // Status checks on applications are one weekly line, apart from follow-ups due (phase 5).
    assert.equal(n.followupsDue, 0); assert.equal(n.quietChecks, 1); assert.equal(n.followupsUpcoming, 0);
    assert.equal(n.applied, 2); assert.equal(n.sent, 2);
    // This week, the same since Monday everywhere; replies to applications the same everywhere.
    assert.equal(n.sentThisWeek, 1);
    assert.equal((await get('/api/v1/odds')).thisWeek, n.sentThisWeek, 'Today: odds meter');
    const review = await get('/api/v1/review');
    assert.equal(review.week.submitted, n.sentThisWeek, 'Insights: This week');
    assert.equal(review.week.replies, n.repliesThisWeek, 'Insights: replies this week');
    const weeks = (await get('/api/v1/insights')).weekly.weeks;
    assert.equal(weeks.at(-1).submitted, n.sentThisWeek, "Insights' weekly funnel: this week's row");
    assert.equal(weeks.at(-1).week, new Date(weekStart(now)).toISOString().slice(0, 10), 'weeks start on Monday');
    assert.equal(n.replies, 1); assert.equal(n.repliesThisWeek, 1);
  } finally { await app.close(); }
});

test("Today starts with Studio's state and one next action", async () => {
  const db = database(':memory:'), store = new Store(db), now = Date.now();
  const put = (k: string, v: unknown) => db.prepare('INSERT INTO app_settings (key,value_json) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json').run(k, JSON.stringify(v));
  store.enqueue('import', 'manual', 'j', {title: 'Data Engineer I', company: 'Acme', location: 'Boston, MA, US', text: `Data Engineer I\n${TEXT}`});
  await new Worker(store).run(store.claim('t')!);
  const id = store.jobs()[0].id;
  const zero = {stages: {}, resumes: 0, needsYou: 0, followupsDue: 0, toDecide: 0} as any;
  db.prepare("INSERT INTO auto_apply (job_id,state,verdict,due_at,created_at,updated_at) VALUES (?,'scheduled','APPLY',?,?,?)").run(id, now - 86400000, now, now);
  put('auto_mode', 'off');
  let s = studioState(store, zero, now);
  assert.equal(s.tone, 'stopped'); assert.match(s.say, /^Auto-apply is Off\. 1 application is scheduled and waits: nothing is filled/);
  assert.deepEqual(s.next, {say: 'Choose Trial or On', href: '#rules'}, 'Off with work waiting: that is the one thing');
  put('auto_mode', 'trial');
  s = studioState(store, {...zero, resumes: 3, needsYou: 2}, now);
  assert.equal(s.tone, 'running'); assert.match(s.say, /Trial\)\. 1 application is scheduled, 1 overdue\.$/);
  assert.deepEqual(s.next, {say: 'Approve 3 resumes', href: '#applications/resume'}, 'resumes before questions');
  assert.equal(studioState(store, {...zero, needsYou: 1}, now).next.say, 'Answer what 1 application needs');
  assert.equal(studioState(store, {...zero, toDecide: 9}, now).next.href, '#deck');
});

// R5: the interview packet is built from what was sent; the funnel counts submissions only and flags small groups.
import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {insightRoutes} from '../../apps/server/src/insights.ts';
import {applicationPilot} from '../../apps/server/src/pilot.ts';

test('Interview packet from the submitted packet; funnel counts and small-sample labels', async () => {
  const db = database(':memory:'), store = new Store(db);
  const add = async (c: string, url: string) => { store.enqueue('import', 'manual', c, {title: 'Data Engineer', company: c, location: 'US', text: 'REQUIRED QUALIFICATIONS\nExperience with Python, SQL and Airflow.\nExperience with Scala.', url}); await new Worker(store).run(store.claim('t')!); return store.jobs().find(j => j.company === c)!.id; };
  const a = await add('Acme', 'https://job-boards.greenhouse.io/acme/jobs/1'), b = await add('Zed', 'https://zed.wd1.myworkdayjobs.com/x');
  const app = Fastify(); insightRoutes(app, store);
  try {
    const v = db.prepare('SELECT id, version_number n FROM job_versions WHERE job_id=?').get(a) as any;
    store.event(a, 'submitted', {evidence: 'user_report', pdfSha256: 'abc123def4567890', packet: {jobVersion: {id: v.id, number: v.n}, answers: [{id: 'q', label: 'Why Acme?', value: 'x'}], coverPdfSha256: null}});
    store.event(a, 'status', {status: 'interviewing'}); store.event(b, 'submitted', {evidence: 'user_report'}); store.event(b, 'status', {status: 'rejected'});
    const p = (await app.inject({url: `/api/v1/jobs/${a}/interview`})).json();
    assert.deepEqual([p.sent.jobVersion, p.sent.answers.length, p.sent.resumePdfSha256], [1, 1, 'abc123def4567890'], 'what was sent');
    assert.ok(p.stories.length > 0, 'stories from the KB that fit');
    assert.ok(p.prepare.some((x: any) => x.gaps.includes('scala')), 'a gap to prepare for');
    await app.inject({method: 'POST', url: `/api/v1/jobs/${a}/interview/notes`, payload: {round: 1, note: 'Asked about Airflow retries'}});
    assert.equal((await app.inject({url: `/api/v1/jobs/${a}/interview`})).json().notes[0].note, 'Asked about Airflow retries');
    const f = (await app.inject({url: '/api/v1/insights'})).json();
    assert.deepEqual([f.all.n, f.all.interview, f.all.rejected, f.all.tooFew], [2, 1, 1, true]);
    assert.deepEqual(Object.keys(f.byPlatform).sort(), ['Greenhouse', 'Workday']);
    assert.equal(f.byOutreach['applied cold'].n, 2);
    const friday = new Date(2026, 10, 13, 12).getTime();
    const monday = new Date(2026, 10, 16, 12).getTime();
    const insert = db.prepare('INSERT INTO auto_dispatches (id,job_id,url,packet_json,state,armed_at) VALUES (?,?,?,?,?,?)');
    const posting = 'https://job-boards.greenhouse.io/acme/jobs/1';
    const packet = (at:number)=>JSON.stringify({approvedAt:at-60_000});
    insert.run('confirmed',a,posting,packet(friday),'confirmed',friday);
    insert.run('unresolved',b,posting,packet(friday),'unknown',friday);
    insert.run('aborted',a,posting,packet(friday),'aborted',friday);
    insert.run('recent',a,posting,packet(monday),'pending',monday);
    insert.run('legacy',a,posting,null,'confirmed',friday);
    store.event(a,'submitted',{dispatchId:'confirmed'});
    db.prepare("UPDATE job_events SET created_at=? WHERE json_extract(details_json,'$.dispatchId')='confirmed'").run(friday+9*60_000);
    const pilot=applicationPilot(db,monday);
    assert.deepEqual([pilot.armed,pilot.completedWindow,pilot.inTime,pilot.medianMinutes],[4,2,1,10]);
  } finally { await app.close(); db.close(); }
});

test('An interview round with a time downloads as a calendar file in UTC', async () => {
  const db = database(':memory:'), store = new Store(db);
  store.enqueue('import', 'manual', 'i', {title: 'Data Engineer', company: 'Acme, Inc.', location: 'US', text: 'x'}); await new Worker(store).run(store.claim('t')!); const jobId = store.jobs()[0].id;
  const app = Fastify(); insightRoutes(app, store);
  try {
    const at = Date.UTC(2026, 10, 12, 15, 30);
    const {id} = (await app.inject({method: 'POST', url: `/api/v1/jobs/${jobId}/interview/notes`, payload: {round: 2, note: 'Panel; bring the Airflow story', at}})).json();
    const r = await app.inject({url: `/api/v1/jobs/${jobId}/interview/${id}.ics`});
    assert.equal(r.statusCode, 200); assert.match(r.headers['content-type'] as string, /text\/calendar/);
    assert.match(r.body, /DTSTART:20261112T153000Z\r\nDTEND:20261112T161500Z/);
    assert.match(r.body, /SUMMARY:Interview round 2: Acme\\, Inc\. · Data Engineer/);
    assert.ok(r.body.includes('DESCRIPTION:Panel\\; bring the Airflow story'), 'commas and semicolons escaped');
    const {id: noTime} = (await app.inject({method: 'POST', url: `/api/v1/jobs/${jobId}/interview/notes`, payload: {round: 3, note: 'tbd'}})).json();
    assert.equal((await app.inject({url: `/api/v1/jobs/${jobId}/interview/${noTime}.ics`})).statusCode, 404);
  } finally { await app.close(); db.close(); }
});

// The research export carries your profile, usage and results, and none of what it says it leaves out.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import Fastify from 'fastify';
import {database} from '../../apps/server/src/db.ts';
import {researchExportRoutes} from '../../apps/server/src/research-export.ts';
import {Store} from '../../apps/server/src/store.ts';
import {KB} from '../../apps/server/src/studio.ts';
import {Worker} from '../../apps/server/src/worker.ts';

test('Research export: profile, usage and insights, without private answers or other people', async () => {
  const db = database(':memory:'), store = new Store(db), app = Fastify(); researchExportRoutes(app, store);
  try {
    store.enqueue('import', 'manual', 'x', {title: 'Data Engineer', company: 'Acme', location: 'Boston, MA', text: 'Python and SQL.', url: 'https://job-boards.greenhouse.io/acme/jobs/1'});
    await new Worker(store).run(store.claim('t')!); const jobId = store.jobs()[0].id;
    store.event(jobId, 'submitted', {evidence: 'user_report', packet: {answers: [{id: 'q', label: 'Desired salary?', value: 'SECRET-ANSWER'}]}});
    store.event(jobId, 'fill_stopped', {reason: 'Something odd: SECRET-REASON'});
    db.prepare("INSERT INTO contacts (id,company_key,name,email,relationship,source,created_at) VALUES ('c','acme','SECRET-PERSON','secret@acme.test','recruiter','test',1)").run();
    db.prepare("INSERT INTO messages (id,job_id,contact_id,channel,direction,state,body,created_at,sent_at) VALUES ('m',?,'c','linkedin','out','sent','SECRET-BODY',?,?)").run(jobId, Date.now(), Date.now());
    const r = await app.inject({url: '/api/v1/export/research'}), d = r.json();
    assert.equal(r.statusCode, 200, r.body.slice(0, 300));
    assert.match(String(r.headers['content-disposition']), /attachment; filename="studio-research-\d{4}-\d\d-\d\d\.json"/);
    assert.ok(d.profile.work.length && d.profile.facts.length && d.profile.facts[0].how, 'the profile');
    assert.deepEqual([d.usage.applications[0].company, d.usage.applications[0].sentAt.length], ['Acme', 1], 'the application, and when it was sent');
    assert.equal(d.usage.activity.find((a: any) => a.kind === 'submitted').events, 1);
    assert.deepEqual(d.usage.messages.map((m: any) => [m.channel, m.direction, m.messages]), [['linkedin', 'out', 1]]);
    assert.equal(d.insights.results.all.n, 1);
    assert.ok(d.insights.rulesThatStopped.rules.length, 'the rule is counted');
    assert.doesNotMatch(r.body, /SECRET|secret@/, 'no answer, reason, person or message');
    const p = JSON.parse(readFileSync(join(KB, 'profile.json'), 'utf8'));
    for (const v of [p.contact.email, p.contact.phone, p.location.street, p.preferences.salaryExpectation, p.workAuthorization.status]) if (v) assert.ok(!r.body.includes(v), 'a private profile value');
    for (const k of ['contact', 'workAuthorization', 'eeo']) assert.equal(d.profile[k], undefined);
  } finally { await app.close(); db.close(); }
});

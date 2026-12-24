// Earning trust per site (owner's decision: 3; docs/archive/AUTO-APPLY-AGENTS.md phase 7). A clean submission is one you
// approved (its packet), then submitted yourself, with the same resume and no answer saved in between. An automatic
// dispatch, another resume or an answer changed in between doesn't count. Until a site is trusted, queuing an automatic
// submission there is refused; at 3, Studio suggests trusting it, only the dashboard can, and then testedSite allows it
// (Workday never: it stops at Review by design). Stop trusting takes it back.
import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {autoRoutes, siteEvidence, siteKey, testedSite} from '../../apps/server/src/auto.ts';
import {recordSubmission, tracking} from '../../apps/server/src/tracking.ts';

test('Three clean submissions on Ashby, then you trust it', async () => {
  const db = database(':memory:'), store = new Store(db);
  const add = async (n: number) => { const url = `https://jobs.ashbyhq.com/acme/0000000${n}-0000-4000-8000-000000000000`;
    store.enqueue('import', 'manual', `c${n}`, {title: 'Data Engineer', company: `Acme ${n}`, location: 'US', text: 'Data Engineer\nPython', url});
    await new Worker(store).run(store.claim('t')!); return {id: store.jobs().find(j => j.company === `Acme ${n}`)!.id, url}; };
  const sha = (n: number) => String(n).repeat(64);
  const approved = (j: {id: string; url: string}, n: number, at: number) => {
    const v = (db.prepare('SELECT id FROM job_versions WHERE job_id=?').get(j.id) as any).id;
    db.prepare("INSERT INTO artifacts (id,job_id,pdf_sha256,tex_sha256,facts_sha256,author,gates_json,path,created_at,approved_at) VALUES (?,?,?,'t','f','manual','{}','a',1,1)").run(`a${n}`, j.id, sha(n));
    db.prepare("INSERT INTO auto_packet_reviews (job_id,id,url,fingerprint,packet_json,observed_at,approved_at) VALUES (?,?,?,?,?,?,?)").run(j.id, `r${n}`, `${j.url}/application`, 'fp',
      JSON.stringify({jobVersion: {id: v, number: 1}, resumeSha256: sha(n), coverPdfSha256: null, attempt: 'x', answers: []}), at, at);
  };
  // Submissions go through recordSubmission, the real path, which deletes the packet review (before, trust read
  // that deleted review, so no real submission ever counted; this test wrote the events by hand and missed it).
  const submitted = (id: string, b: {evidence?: 'user_report' | 'confirmation_page'; via?: 'linkedin'; sha?: string | null}) =>
    recordSubmission(store, id, {evidence: b.evidence || 'user_report', via: b.via, run: b.sha ? {uploadedSha: b.sha} : undefined});
  let t = Date.now();
  const app = Fastify(); autoRoutes(app, store, () => t, () => 'key'); tracking(app, store, () => t);
  const trust = (site: string, action = 'trust', headers = {}) => app.inject({method: 'POST', url: `/api/v1/auto/trust/${encodeURIComponent(site)}`, headers, payload: {action}});
  const listed = async () => (await app.inject({url: '/api/v1/auto/trust'})).json();
  try {
    assert.equal(siteKey('https://jobs.ashbyhq.com/acme/1'), 'Ashby');
    assert.equal(testedSite('https://jobs.ashbyhq.com/acme/1/application'), false);
    const jobs = [];
    for (let n = 1; n <= 7; n++) { const j = await add(n); jobs.push(j); approved(j, n, t - 10000); }
    // Not clean: an automatic dispatch, another resume, an answer changed after approving.
    store.event(jobs[3].id, 'submitted', {dispatchId: 'd1', pdfSha256: sha(4), review: {url: jobs[3].url, approvedAt: t - 10000, resumeSha256: sha(4)}});
    submitted(jobs[4].id, {sha: '9'.repeat(64)});
    store.event(jobs[5].id, 'answers_saved', {saved: 1}); submitted(jobs[5].id, {sha: sha(6)});
    // Not clean (B4): LinkedIn showed "Applied", so it went out on LinkedIn, not on the approved Ashby form.
    submitted(jobs[6].id, {evidence: 'confirmation_page', via: 'linkedin'});
    // Clean: two so far.
    submitted(jobs[0].id, {evidence: 'confirmation_page', sha: sha(1)}); submitted(jobs[1].id, {evidence: 'user_report', sha: null});
    assert.equal((db.prepare('SELECT count(*) n FROM auto_packet_reviews WHERE job_id=?').get(jobs[0].id) as any).n, 0, 'the review is gone once submitted');
    assert.deepEqual(siteEvidence(store).map(e => [e.site, e.clean.length]), [['Ashby', 2]]);
    assert.equal((await listed()).sites[0].suggest, false);
    assert.equal((await trust('Ashby')).statusCode, 409, 'two are not enough');
    // Queuing an automatic submission on a site that isn't trusted is refused.
    await app.inject({method: 'PUT', url: '/api/v1/auto/settings', payload: {mode: 'on'}});
    db.prepare("INSERT INTO auto_apply (job_id,verdict,state,created_at,updated_at) VALUES (?,'APPLY','would_submit',?,?)").run(jobs[2].id, t, t);
    const q = await app.inject({method: 'POST', url: `/api/v1/jobs/${jobs[2].id}/auto/packet`, payload: {id: 'r3', action: 'queue'}});
    assert.equal(q.statusCode, 409); assert.match(q.json().message, /Ashby isn't trusted for automatic submission yet/);
    // The third clean one: suggested; only the dashboard may trust it.
    submitted(jobs[2].id, {sha: sha(3)});
    assert.equal((await listed()).sites[0].suggest, true);
    assert.deepEqual((await app.inject('/api/v1/today')).json().trustSuggest, [{site: 'Ashby', clean: 3}], 'Today names it too (Dec 8)');
    assert.equal((await trust('Ashby', 'trust', {origin: 'chrome-extension://abc'})).statusCode, 403);
    assert.equal((await trust('Ashby')).statusCode, 200);
    assert.equal(testedSite('https://jobs.ashbyhq.com/other/1/application'), true, 'every Ashby form now');
    assert.equal(testedSite('https://jobs.lever.co/acme/1/apply'), false, 'only that site');
    assert.equal((await trust('Workday')).statusCode, 409);
    assert.equal((await trust('Ashby', 'untrust')).statusCode, 200);
    assert.equal(testedSite('https://jobs.ashbyhq.com/other/1/application'), false);
  } finally { await app.close(); db.close(); }
});

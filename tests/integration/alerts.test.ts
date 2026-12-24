// Job-alert emails (docs/JOB-COLLECTION.md phase 6): Gmail is only read (one token refresh, then GETs); an
// alert's job links with a fitting title are imported once; senior and off-family titles, settings links and links that
// only open on LinkedIn or Indeed are not; an alert is read once.
import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {alertLinks, alertState, scanAlerts, sortAlert} from '../../apps/server/src/alerts.ts';

const html = `<p>New jobs posted from careers.quality-ai.com</p>
<a href="https://careers.quality-ai.com/?from=email&amp;refid=1">careers.quality-ai.com</a>
<a href="https://careers.quality-ai.com/job/Santa-Clara-Full-Stack-Developer-CA-95054/60907244/?from=email&amp;refid=1&amp;utm_source=J2WEmail">Full Stack Developer - Santa Clara, CA, US, 95054</a>
<a href="https://careers.quality-ai.com/job/Santa-Clara-SRE-Architect-CA-95054/60735244/?from=email">SRE Architect - Santa Clara, CA, US, 95054</a>
<a href="https://careers.quality-ai.com/job/Santa-Clara-Program-Manager/1/?from=email">Program Manager - Procurement - Santa Clara, CA</a>
<a href="https://careers.quality-ai.com/job/Santa-Clara-Senior-Data-Engineer/2/">Senior Data Engineer - Santa Clara, CA</a>
<a href="https://www.linkedin.com/comm/jobs/view/123456/?trackingId=x">Software Engineer, New Grad</a>
<a href="https://career44.sapsf.com/careers?company=q&amp;navBarLevel=JOB_MGMT">Manage your Job Alerts</a>`;

test('An alert: fitting postings taken, others counted or left out', () => {
  const r = sortAlert(alertLinks(html));
  assert.deepEqual(r.take, [{title: 'Full Stack Developer', url: 'https://careers.quality-ai.com/job/Santa-Clara-Full-Stack-Developer-CA-95054/60907244/'}]);
  assert.equal(r.closed, 1, 'the LinkedIn posting is counted, not fetched');
  assert.equal(r.other, 3, 'architect, program manager and senior titles are left out');
});

test('Scanning Gmail: read-only, each alert once, each job once', async () => {
  const db = database(':memory:'), store = new Store(db), calls: [string, string][] = [];
  const msg = {payload: {mimeType: 'text/html', body: {data: Buffer.from(html).toString('base64url')}}};
  const get = async (url: string, init?: RequestInit) => { calls.push([init?.method || 'GET', url.replace(/\?.*/, '')]);
    if (url.startsWith('https://oauth2')) return {access_token: 't'};
    if (url.includes('/messages?')) return {messages: [{id: 'm1'}]};
    return msg; };
  try {
    const first = await scanAlerts(store, {get, creds: {account: 'me', secret: JSON.stringify({clientId: 'c', clientSecret: 's', refreshToken: 'r'})}});
    assert.deepEqual(first, {emails: 1, imported: 1, closed: 1});
    await scanAlerts(store, {get, creds: {account: 'me', secret: JSON.stringify({clientId: 'c', clientSecret: 's', refreshToken: 'r'})}});
    assert.deepEqual(db.prepare("SELECT entity_id e, input_key k FROM tasks WHERE kind='import'").all(), [{e: 'alerts', k: 'https://careers.quality-ai.com/job/Santa-Clara-Full-Stack-Developer-CA-95054/60907244/'}]);
    assert.equal(calls.filter(c => c[1].includes('/messages/m1')).length, 1, 'the alert is opened once');
    assert.deepEqual([...new Set(calls.filter(c => c[1].includes('gmail.googleapis.com')).map(c => c[0]))], ['GET'], 'Gmail is only read');
    assert.deepEqual([alertState(store).emails, alertState(store).imported], [1, 1]);
    assert.deepEqual(await scanAlerts(store, {creds: null}), {emails: 0, imported: 0});
    assert.match(alertState(store).error!, /not connected/);
  } finally { db.close(); }
});

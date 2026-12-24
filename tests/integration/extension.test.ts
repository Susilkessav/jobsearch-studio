import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {createApp} from '../../apps/server/src/api.ts';
import {extensionToken} from '../../apps/server/src/extension.ts';

test('extension needs the pairing token; matched by Greenhouse id', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ext-'));
  const db = database(join(dir, 'd.sqlite')), store = new Store(db), app = await createApp(store);
  const local = {host: '127.0.0.1:4328', 'content-type': 'application/json'};
  try {
    await app.inject({method: 'POST', url: '/api/v1/imports', headers: {...local, 'idempotency-key': 'seed-job-0003'}, payload: {title: 'Software Engineer', company: 'Flexport', location: 'Remote', text: 'TypeScript.', url: 'https://job-boards.greenhouse.io/flexport/jobs/8009198'}});
    await new Worker(store).tick();
    const ext = {...local, origin: 'chrome-extension://abcdefghijklmnop'};
    const q = '/api/v1/extension/match?url=' + encodeURIComponent('https://job-boards.greenhouse.io/embed/job_app?for=flexport&token=8009198');
    assert.equal((await app.inject({method: 'GET', url: q, headers: ext})).statusCode, 403, 'unpaired');
    assert.equal((await app.inject({method: 'GET', url: q, headers: {...ext, 'x-studio-token': 'wrong'}})).statusCode, 403);
    const paired = {...ext, 'x-studio-token': extensionToken()};
    const linkedInDraft = {method: 'POST' as const, url: '/api/v1/outreach/linkedin-draft',
      payload: {name: 'Alex Example', profileUrl: 'https://www.linkedin.com/in/example/', box: 'note'}};
    assert.equal((await app.inject({...linkedInDraft, headers: ext})).statusCode, 403);
    const linkedInReply = await app.inject({...linkedInDraft, headers: paired});
    assert.equal(linkedInReply.statusCode, 200, linkedInReply.body);
    assert.equal(linkedInReply.json().needJob, true);
    const m = (await app.inject({method: 'GET', url: q, headers: paired})).json();
    assert.equal(m.match.company, 'Flexport'); assert.equal(m.match.artifactSha, null);
    assert.equal((await app.inject({method: 'GET', url: '/api/v1/extension/token', headers: paired})).statusCode, 403, 'extension cannot read the token');
    assert.equal((await app.inject({method: 'GET', url: '/api/v1/extension/token', headers: local})).json().token, extensionToken(), 'dashboard can');
    const unrelated = await app.inject({method:'GET', headers:paired, url:'/api/v1/extension/match?url=https://unrelated.example/jobs/8009198'});
    assert.ok('learnUntil' in unrelated.json(), 'learning\'s end date comes with every match (null when off)');
    assert.equal(unrelated.json().match, null);
    const fake = await app.inject({method:'POST', headers:local, url:`/api/v1/jobs/${m.match.id}/submitted`, payload:{evidence:'confirmation_page',url:'https://unrelated.example/', text:'Please fill all required fields.'}});
    assert.equal(fake.statusCode, 422);
    const posting = 'https://job-boards.greenhouse.io/flexport/jobs/8009198';
    const attempt = 'fixture-fill';
    store.event(m.match.id, 'autofill', {url:posting,attempt,uploadedSha:null});
    const capture = (url:string,text:string) => app.inject({method:'POST',headers:local,url:`/api/v1/jobs/${m.match.id}/submitted`,payload:{attempt,evidence:'confirmation_page',url,text}});
    assert.equal((await capture(posting,'Please complete the required fields')).statusCode,422);
    assert.equal((await capture('https://unrelated.example/jobs/8009198','Application received')).statusCode,422);
    // Greenhouse's thank-you page is …/jobs/<id>/confirmation: the panel still knows the job there, and the capture verifies.
    assert.equal((await app.inject({method:'GET', headers:paired, url:`/api/v1/extension/match?url=${encodeURIComponent(posting + '/confirmation')}`})).json().match?.id, m.match.id);
    assert.equal((await capture('https://job-boards.greenhouse.io/flexport/jobs/8009199/confirmation','Thank you for applying.')).statusCode,422,'another posting');
    // one employer's real page: the phrase sits inside a sentence.
    const receipt = await capture(posting + '/confirmation','Thank you for your interest in Smartsheet! Your application has been received.\n\nView more jobs');
    assert.equal(receipt.statusCode,200);
    assert.equal(receipt.json().pdfSha256,null);
    const other = (await app.inject({method: 'POST', url: `/api/v1/jobs/${m.match.id}/submitted`, headers: {...local, origin: 'https://evil.example'}, payload: {evidence: 'user_report'}}));
    assert.equal(other.statusCode, 403, 'other origins still blocked');
  } finally { await app.close(); db.close(); rmSync(dir, {recursive: true, force: true}); }
});

test('the application page under a job link (Kula …/apply/) matches the imported job; a generic careers link does not swallow pages', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kula-'));
  const db = database(join(dir, 'd.sqlite')), store = new Store(db), app = await createApp(store);
  const headers = {host: '127.0.0.1:4328', 'content-type': 'application/json'};
  await app.inject({method: 'POST', url: '/api/v1/imports', headers: {...headers, 'idempotency-key': 'kula-job-0001'}, payload: {url: 'https://careers.kula.ai/aifund/65073-ai-engineer', title: 'AI Engineer', company: 'AI Fund', location: 'US', text: 'Python.'}});
  await app.inject({method: 'POST', url: '/api/v1/imports', headers: {...headers, 'idempotency-key': 'kula-job-0002'}, payload: {url: 'https://acme.example/careers', title: 'Data Engineer', company: 'Acme', location: 'US', text: 'SQL.'}});
  const w = new Worker(store); await w.tick(); await w.tick();
  const token = extensionToken(dir);
  const match = async (u: string) => (await app.inject({method: 'GET', url: `/api/v1/extension/match?url=${encodeURIComponent(u)}`, headers: {host: headers.host, origin: 'chrome-extension://x', 'x-studio-token': extensionToken()}})).json().match;
  try {
    assert.equal((await match('https://careers.kula.ai/aifund/65073-ai-engineer/apply/?jr_id=6aed'))?.company, 'AI Fund');
    assert.equal(await match('https://acme.example/careers/9999-other-job'), null, 'a generic /careers link is not a parent of every job');
    assert.ok(token);
  } finally { await app.close(); db.close(); rmSync(dir, {recursive: true, force: true}); }
});

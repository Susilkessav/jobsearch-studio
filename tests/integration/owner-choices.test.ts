// The extension runs applications; it never makes your choices (safety review). With its token, every route that
// records one is refused, while what it really uses still works. And a run's form must be the one its Fill recorded.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createApp} from '../../apps/server/src/api.ts';
import {OWNER_ONLY} from '../../apps/server/src/auto.ts';
import {extensionToken} from '../../apps/server/src/extension.ts';
import {autoFixture, gh} from './auto-fixture.ts';

test('every route that records your choice refuses the extension, and changes nothing', async () => {
  const f = await autoFixture(), app = await createApp(f.store);
  const ext = {host: '127.0.0.1:4328', origin: 'chrome-extension://abc', 'x-studio-token': extensionToken(), 'content-type': 'application/json'};
  try {
    const id = await f.add('Acme', gh('acme'));
    const send = async (method: string, url: string, payload: object = {}, headers: object = ext) => (await app.inject({method: method as any, url: `/api/v1${url}`, headers: headers as any, payload})).statusCode;
    for (const action of ['schedule', 'retry', 'add', 'remove', 'reached_out']) assert.equal(await send('POST', `/jobs/${id}/auto`, {action}), 403, action);
    assert.equal(f.row(id), undefined, 'nothing was queued');
    for (const [method, url, body] of [['POST', `/jobs/${id}/company-limit`, {action: 'override'}], ['PUT', '/auto/settings', {mode: 'on'}], ['POST', '/auto/trust/Ashby', {action: 'resume'}],
      ['POST', `/jobs/${id}/auto/packet`, {id: 'x', action: 'approve'}], ['POST', `/jobs/${id}/reapply`], ['POST', `/jobs/${id}/auto/not-submitted`, {dispatchId: 'x'}], ['PUT', '/auto/answers', {question: 'q', allow: false}],
      ['POST', `/jobs/${id}/answers/conflict-ok`, {label: 'q', value: 'v'}], ['POST', '/needs/answer', {key: 'k', value: 'v'}], ['PUT', '/answers', {question: 'q', answer: 'a'}], ['DELETE', '/answers/q'],
      ['POST', `/flip/${id}/approve`], ['POST', `/samples/${id}`, {ok: true}], ['PUT', '/lanes', {on: true}], ['POST', `/deck/${id}`, {action: 'apply'}], ['POST', `/jobs/${id}/cover/approve`, {textSha: 'a'.repeat(64)}],
      ['POST', '/letter-bank/approve', {family: 'data'}], ['POST', `/jobs/${id}/resume/link`, {texSha256: 'a'.repeat(64)}], ['POST', `/jobs/${id}/status`, {status: 'withdrawn'}], ['POST', `/jobs/${id}/submitted/undo`],
      ['POST', '/prepare', {jobIds: [id]}], ['PUT', `/jobs/${id}/user-state`, {state: 'saved', revision: 0}], ['POST', '/messages/m/approve-send'], ['PUT', '/sending', {mode: 'on'}], ['POST', '/navigate/memory/x.com', {action: 'approve'}],
    ] as [string, string, object?][]) assert.equal(await send(method, url, body), 403, `${method} ${url}`);
    // A submission: only the confirmation page it read, never your own report or an email.
    for (const evidence of ['user_report', 'email']) assert.equal(await send('POST', `/jobs/${id}/submitted`, {evidence}), 403, evidence);
    assert.equal(await send('POST', `/jobs/${id}/submitted`, {evidence: 'confirmation_page', attempt: 'x', url: gh('acme'), text: 'x'}), 422, 'checked as before');
    // What the panel really uses is not refused, and the dashboard still may choose.
    assert.equal(await send('PUT', `/jobs/${id}/answers`, {answers: []}), 200);
    assert.equal(await send('POST', '/auto/next'), 200);
    assert.equal(await send('POST', `/jobs/${id}/auto`, {action: 'add'}, {host: '127.0.0.1:4328', 'content-type': 'application/json'}), 200);
  } finally { await app.close(); await f.close(); }
});

test('no route the extension calls is on the list', () => {
  const src = ['sidepanel', 'background', 'linkedin', 'posts', 'recipes'].map(n => readFileSync(`extension/${n}.js`, 'utf8')).join('\n');
  const called = [...src.matchAll(/(?:api|apiPut|fetch)\(\s*(?:`\$\{API\}|API \+ )?[`'"](\/[^`'"?]*)/g)].map(m => m[1].replace(/\$\{[^}]*\}/g, 'X'));
  assert.ok(called.length > 25, String(called.length));
  for (const route of OWNER_ONLY) { const re = new RegExp(`^${route.replace('/api/v1', '').replace(/:\w+/g, '[^/]+')}$`); assert.deepEqual(called.filter(c => re.test(c)), [], route); }
});

test('what is checked before Submit is exactly the form the Fill recorded', async () => {
  const name = {id: 'first_name', label: 'First name'}, q = {id: 'q', label: 'Team'};
  for (const [say, scan, fields, ok] of [['the same', [name, q], [name, q], true], ['in another order', [q, name], [name, q], true], ['one missing', [name, q], [name], false], ['one added', [name], [name, q], false],
    ['reworded', [name, q], [name, {...q, label: 'Will you need a visa?'}], false], ['none', [name], [], false], ['none of none', [], [], false], ['no list in the fill log', undefined, [name], false]] as const) {
    const f = await autoFixture();
    try {
      const id = await f.add('Acme', gh('acme')); await f.act(id, 'schedule');
      const r = await f.ready(await f.next(), {fields: fields.map(x => ({...x, value: 'x'}))}, {summary: scan ? {scan} : {}});
      assert.deepEqual([r.ok, !!r.dispatchId], [ok, ok], `${say}: ${r.why}`);
    } finally { await f.close(); }
  }
});

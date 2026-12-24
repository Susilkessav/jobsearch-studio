// Accounts and emailed codes (safety review): one account per employer on shared hosts, and none when the page
// doesn't show which; a saved password goes only with its own email; one counts as working only after a reported press.
import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {accountKey, accounts, ATS_SERVICE, codeFrom, siteService, type Mail} from '../../apps/server/src/accounts.ts';

function setup(mail: Mail[] = []) {
  const store = new Store(database(':memory:')), items: Record<string, {account: string; secret: string}> = {[ATS_SERVICE]: {account: 'new@example.com', secret: 'SHARED'}}, app = Fastify(), clock = {t: Date.UTC(2026, 11, 1)};
  accounts(app, store, {keychain: (s: string) => items[s] || null, keychainSet: (s: string, account: string, secret: string) => { items[s] = {account, secret}; }, mail: async () => mail, now: () => clock.t} as any);
  const post = async (route: string, payload: object) => { const r = await app.inject({method: 'POST', url: `/api/v1/extension/account/${route}`, headers: {origin: 'chrome-extension://a'}, payload}); return {status: r.statusCode, ...(r.json() as any)}; };
  return {store, items, post, clock, close: async () => { await app.close(); store.db.close(); }};
}
const at = (host: string, path: string) => ({host, url: `https://${host}${path}`});

test('employers on one host have separate accounts; where the page shows none, nothing is used', async () => {
  for (const [host, a, b, none] of [
    ['workforcenow.adp.com', '/mascsr/default/mdf/recruitment/recruitment.html?cid=acme-1', '/mascsr/default/mdf/recruitment/recruitment.html?cid=evil-2', '/mascsr/login.html'],
    ['jobs.jobvite.com', '/acme/login', '/evil/login', '/login'], ['ats.rippling.com', '/acme/login', '/evil/jobs/1/apply', '/login'],
    ['apply.workable.com', '/acme/j/AB12/apply', '/evil/j/CD34', '/j/AB12'], ['careers.kula.ai', '/acme/65073-x/apply', '/evil/65073-x', '/login'],
    ['jobs.lever.co', '/acme/1/apply', '/evil', '/login'], ['jobs.ashbyhq.com', '/acme/1', '/evil/1', '/'], ['jobs.smartrecruiters.com', '/Acme/744', '/oneclick-ui/company/Evil/publication/1', '/oneclick-ui/x'],
    ['job-boards.greenhouse.io', '/embed/job_app?for=acme&token=1', '/evil/jobs/1', '/embed/job_app?for=acme&FOR=evil'],
  ]) {
    assert.notEqual(accountKey(host, `https://${host}${a}`), accountKey(host, `https://${host}${b}`), host);
    const s = setup();
    try {
      const one = await s.post('login', {...at(host, a), want: 'create'}), two = await s.post('login', {...at(host, b), want: 'create'});
      assert.deepEqual([one.status, two.status, one.password === two.password], [200, 200, false], host);
      assert.deepEqual([(await s.post('login', {...at(host, none), want: 'create'})).code, (await s.post('intent', at(host, none))).code], ['employer_unknown', 'employer_unknown'], none);
    } finally { await s.close(); }
  }
  const s = setup();
  try {
    for (const [host, path] of [['recruiting.paylocity.com', '/recruiting/jobs/All/acme'], ['online.adp.com', '/signin/v1/?cid=1&CID=2'], ['olivia.paradox.ai', '/acme'], ['app.breezy.hr', '/acme'], ['www.recruitee.com', '/acme'], ['acme.ukg.net', '/x']])
      assert.equal((await s.post('login', {...at(host, path), want: 'create'})).code, 'employer_unknown', host);
    // An old record under the bare host is nobody's, and its password is never copied.
    s.items[siteService('jobs.jobvite.com')] = {account: 'old@example.com', secret: 'OLD'};
    s.store.db.prepare("INSERT INTO account_intents (account_key,host,exists_at,worked_at) VALUES ('jobs.jobvite.com','jobs.jobvite.com',1,1)").run();
    assert.equal((await s.post('login', {...at('jobs.jobvite.com', '/acme/login'), want: 'signIn'})).code, 'account_unknown');
    assert.equal(Object.values(s.items).filter(x => x.secret === 'OLD').length, 1);
  } finally { await s.close(); }
});

test('a saved password goes only with its own email, and works only after a reported press', async () => {
  const site = at('jobs.acme.com', '/login'), s = setup();
  try {
    s.items[siteService('jobs.acme.com')] = {account: 'old@example.com', secret: 'OWN'};
    s.store.db.prepare("INSERT INTO account_intents (account_key,host,exists_at,worked_at) VALUES ('jobs.acme.com','jobs.acme.com',1,1)").run();
    const r = await s.post('login', {...site, want: 'signIn'}); assert.deepEqual([r.email, r.password], ['old@example.com', 'OWN']);
  } finally { await s.close(); }
  for (const [say, go, works] of [
    ['only handed over', async () => ({}), false],
    ['stopped before the press', async (f: ReturnType<typeof setup>) => ({requestedAt: (await f.post('intent', site)).requestedAt, pressed: false}), false],
    ['pressed', async (f: ReturnType<typeof setup>) => ({requestedAt: (await f.post('intent', site)).requestedAt, pressed: true}), true],
    ["this run's create", async (f: ReturnType<typeof setup>) => ({requestedAt: (await f.post('intent', site)).requestedAt}), true],
    ['another create', async (f: ReturnType<typeof setup>) => ({requestedAt: 5}), false],
  ] as const) {
    const f = setup();
    try {
      await f.post('login', {...site, want: 'create'}); const more = await go(f);
      await f.post('event', {...site, state: 'verified', ...more}); f.clock.t += 6 * 60000;
      const r = await f.post('login', {...site, want: 'signIn'});
      assert.deepEqual([r.status, r.code], works ? [200, undefined] : [409, 'account_unknown'], say);
    } finally { await f.close(); }
  }
});

test('an emailed link never leads to another employer on a shared platform', async () => {
  for (const base of ['applytojob.com', 'recruitee.com', 'breezy.hr', 'pinpointhq.com', 'avature.net', 'teamtailor.com', 'bamboohr.com', 'ukg.net', 'rippling.com']) for (const who of ['acme', 'evil']) {
    const link = `https://${who}.${base}/verify?t=1`, f = setup([{id: 'm', from: `Acme <no-reply@${base}>`, subject: 'Acme: verify your account', text: 'Verify', html: `<a href="${link}">v</a>`, date: Date.UTC(2026, 11, 1)}]);
    try {
      f.store.enqueue('import', 'manual', 'a', {title: 'Data Engineer', company: 'Acme', location: 'US', text: 'Python'}); await new Worker(f.store).run(f.store.claim('t')!);
      const r = await f.post('code', {...at(`acme.${base}`, '/x'), since: 1, want: 'link', jobId: f.store.jobs()[0].id});
      if (who === 'evil') assert.equal(r.link, undefined, link); else if (!['avature.net', 'ukg.net'].includes(base)) /* no employer to read there */ assert.equal(r.link, link);
    } finally { await f.close(); }
  }
});

test('a time limit is not a code, and a text-message code is never used', () => {
  const code = (text: string, length?: number) => (codeFrom({from: 'x@acme.com', subject: '', text, html: '', date: 1}, 'acme.com', length, {want: 'code'}) as {code: string} | null)?.code;
  for (const unit of ['ms', 'milliseconds', 'seconds', 'minutes', 'sec', ' ms']) assert.equal(code(`Your code will expire in 600000 ${unit}: 123456`), '123456', unit);
  assert.equal(code('600000ms until your code expires'), undefined); assert.equal(code('600000 ms until your code expires'), undefined);
  for (const sms of ['Your SMS code: 445566', 'We texted your phone the code 445566', 'Your text message verification code is 445566', 'The code sent to your phone is 445566'])
    assert.equal(code(sms), undefined, sms);
  assert.equal(code('Your verification code is 445566'), '445566');
});

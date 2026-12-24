// Accounts kept safe (docs/UNIVERSAL-APPLYING.md 1.5 and 1.6): no saved password is ever removed or replaced, the
// shared one goes only to older Workday accounts, a create is on record before its press, two runs can't both create,
// one sign-in try per run, a Keychain that can't be read makes nothing up, and employers on one host stay apart.
// Every password here is made up, and Keychain is a plain object: `security` is never run.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import Database from 'better-sqlite3';
import Fastify from 'fastify';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import * as acct from '../../apps/server/src/accounts.ts';

const SHARED = 'jobsearch-studio-app.ats', MIN = 60000;
const SITE = 'careers.example.com', WD = 'acme.wd1.myworkdayjobs.com', HUB = 'wd9.myworkdaysite.com';
const hub = (tenant: string) => `https://${HUB}/en-US/recruiting/${tenant}/Jobs/login`;

// One "computer": a database and a Keychain that outlive a Studio restart, and a clock the test moves.
function studio(db = database(':memory:')) {
  const s = {db, items: {[SHARED]: {account: 'me@example.com', secret: 'Shared-1!'}} as Record<string, {account: string; secret: string}>,
    clock: Date.UTC(2026, 10, 30, 12), broken: '', app: null as any};
  const start = () => {
    s.app = Fastify();
    acct.accounts(s.app, new Store(db), {now: () => s.clock, mail: async () => [],
      keychain: ((svc: string) => { if (s.broken === 'read') throw new Error('locked'); return s.items[svc] || null; }) as any,
      keychainSet: ((svc: string, account: string, secret: string) => {
        if (s.broken === 'write') throw new Error(`security add-generic-password -w ${secret}`);
        assert.equal(s.items[svc], undefined, 'a saved password is never replaced');
        s.items[svc] = {account, secret};
      }) as any,
      // The old server deleted through this; the new one has no delete at all.
      keychainDelete: ((svc: string) => { delete s.items[svc]; })} as any);
  };
  start();
  const call = async (path: string, payload: any) => { const r = await s.app.inject({method: 'POST', url: `/api/v1/extension/account/${path}`,
    headers: {origin: 'chrome-extension://abc', 'content-type': 'application/json'}, payload}); return {status: r.statusCode, ...r.json()}; };
  return Object.assign(s, {call,
    restart: async () => { await s.app.close(); start(); },
    look: async (host: string, url?: string) => { const r = await s.app.inject({url: `/api/v1/extension/account?host=${host}${url ? `&url=${encodeURIComponent(url)}` : ''}`}); return {status: r.statusCode, ...r.json()}; },
    row: (host: string, state: string, note: string | null, created: number) => db.prepare('INSERT INTO ats_accounts (host,email,state,note,created_at,updated_at) VALUES (?,?,?,?,?,?)').run(host, 'me@example.com', state, note, created, created + 1),
    close: async () => { await s.app.close(); db.close(); }});
}
const asJob = async (db: any) => { const store = new Store(db);
  store.enqueue('import', 'manual', 'j', {title: 'Data Engineer', company: 'Example', location: 'US', text: 'SQL'});
  await new Worker(store).run(store.claim('t')!); return store.jobs()[0].id as string; };

test('"Account already exists", from the old panel: its three logins never delete or replace the saved password, never send the shared one, and hand out no second try', async () => {
  const s = studio(), svc = acct.siteService(SITE);
  try {
    const made = await s.call('login', {host: SITE});                         // the old panel, about to press Create
    const exists = await s.call('login', {host: SITE, existing: true});       // the page says the account exists
    const again = await s.call('login', {host: SITE});                        // and it used to ask once more
    assert.equal(s.items[svc]?.secret, made.password, 'the only copy of the password is still there, unchanged');
    assert.deepEqual([exists.status, exists.code, exists.password], [409, 'account_unknown', undefined]);
    assert.deepEqual([again.status, again.code, again.password], [409, 'account_unknown', undefined]);
    assert.match(exists.error, /Sign in on the page yourself/, 'it says what to do');
    assert.equal((await s.look(SITE)).account, true, 'the site said it exists');
    s.clock += 60 * MIN; await s.restart();
    assert.equal((await s.call('login', {host: SITE, want: 'signIn'})).code, 'account_unknown', 'still so in a later run: existing is not knowing its password');
    assert.equal((await s.call('login', {host: SITE, want: 'create'})).code, 'account_exists');
  } finally { await s.close(); }
});

test('Keychain: only "item not found" (status 44) means there is none; anything else stops, makes nothing and shows no password', async () => {
  const fails = (status?: number) => () => { throw Object.assign(new Error('security: failed'), {status}); };
  const read = (acct as any).keychainItem as typeof acct.keychain;
  assert.equal(typeof read, 'function', 'a reader that tells "not found" from an error');
  assert.equal(read('svc', fails(44)), null);
  for (const status of [1, 36, 51, 128, undefined]) assert.throws(() => read('svc', fails(status)), /Keychain/, `status ${status}`);
  assert.throws(() => read('svc', () => 'attributes:\n    "acct"<blob>=<NULL>\n'), /Keychain/, 'an item that is there but can\'t be read is not "not found"');
  let n = 0; assert.throws(() => read('svc', () => { if (n++) throw Object.assign(new Error('x'), {status: 44}); return '"acct"<blob>="me@example.com"'; }), /Keychain/, 'nor one found and then refused');
  // Saving adds and never updates (-U), and a failure never repeats the command, which holds the password.
  let args: string[] = [];
  acct.keychainSet('svc', 'me@example.com', 'Made-Up-1!', (_c, a) => { args = a; return ''; });
  assert.ok(!args.includes('-U'), 'a save can never overwrite');
  assert.throws(() => acct.keychainSet('svc', 'me@example.com', 'Made-Up-1!', (c, a) => { throw new Error(`Command failed: ${c} ${a.join(' ')}`); }),
    (e: Error) => /Keychain/.test(e.message) && !JSON.stringify([e.message, e.stack, (e as any).cause]).includes('Made-Up-1!'));

  const s = studio(), svc = acct.siteService(SITE);
  try {
    const made = await s.call('login', {host: SITE});
    s.broken = 'read';
    for (const b of [{host: SITE}, {host: SITE, existing: true}, {host: SITE, want: 'signIn'}, {host: SITE, want: 'create'}]) {
      const r = await s.call('login', b); assert.deepEqual([r.status, r.code, r.password], [503, 'keychain_error', undefined], JSON.stringify(b));
    }
    assert.deepEqual([(await s.look(SITE)).status, (await s.look(SITE)).code], [503, 'keychain_error']);
    assert.equal(s.items[svc].secret, made.password, 'a locked Keychain changes nothing');
    s.broken = 'write';
    const r = await s.call('login', {host: 'jobs.example.org', want: 'create'});
    assert.deepEqual([r.status, r.code, r.password], [503, 'keychain_error', undefined]);
    assert.ok(!/add-generic|-w/.test(JSON.stringify(r)), 'the failed command is never shown');
    assert.deepEqual(Object.keys(s.items).sort(), [SHARED, svc].sort());
  } finally { await s.close(); }
});

test('Keychain fails just as the site says the account exists: that is remembered, so this refused create never allows a sign-in later', async () => {
  const s = studio();
  try {
    await s.call('login', {host: SITE, url: `https://${SITE}/apply`, want: 'create'});
    const made = await s.call('intent', {host: SITE, url: `https://${SITE}/apply`});
    assert.equal(made.status, 200);
    const exists = {host: SITE, url: `https://${SITE}/apply`, want: 'signIn', existing: true, requestedAt: made.requestedAt};
    s.broken = 'read';
    assert.equal((await s.call('login', exists)).code, 'keychain_error');
    s.broken = '';
    assert.equal((await s.look(SITE)).account, true, 'the account is known to exist');
    assert.equal((await s.call('login', {host: SITE, url: exists.url, want: 'create'})).code, 'account_exists', 'so nothing creates again');
    assert.equal((await s.call('login', exists)).code, 'account_unknown', "the refused create's password is never tried");
  } finally { await s.close(); }
});

test('A note on why sign-up stopped is not an account: optnation stopped at a CAPTCHA, and the next run still creates', async () => {
  const s = studio();
  try {
    s.row(SITE, 'needs_you', 'CAPTCHA on the page', 1);
    const a = await s.look(SITE);
    assert.equal(a.account, false); assert.deepEqual([a.record.state, a.record.note], ['needs_you', 'CAPTCHA on the page']);
    const r = await s.call('login', {host: SITE});
    assert.equal(r.status, 200); assert.notEqual(r.password, 'Shared-1!');
    // The other way round: a stop after a good sign-in doesn't lose the account.
    s.row('jobs.example.org', 'signed_in', null, 1); s.items[acct.siteService('jobs.example.org')] = {account: 'me@example.com', secret: 'Own-2!'};
    await s.call('event', {host: 'jobs.example.org', state: 'needs_you', note: 'CAPTCHA on the page'});
    const b = await s.look('jobs.example.org');
    assert.deepEqual([b.account, b.record.state], [true, 'needs_you']);
    assert.equal((await s.call('login', {host: 'jobs.example.org', want: 'signIn'})).password, 'Own-2!');
    // Times stay apart: the first record keeps its own, whatever happens later.
    assert.equal(b.record.createdAt, 1); assert.equal(b.record.updatedAt, s.clock);
    const fact = s.db.prepare("SELECT exists_at, worked_at FROM account_intents WHERE account_key='jobs.example.org'").get();
    assert.deepEqual({...fact as any}, {exists_at: 1, worked_at: 1});
  } finally { await s.close(); }
});

test('The shared password goes only to a working Workday account recorded before per-site passwords, and only with no password of its own', async () => {
  const s = studio(), OLD = Date.UTC(2026, 10, 8), NEW = Date.UTC(2026, 10, 20);
  try {
    const cases: [string, string, number, boolean][] = [
      ['a1.wd1.myworkdayjobs.com', 'signed_in', OLD, true],
      ['a2.wd1.myworkdayjobs.com', 'created', OLD, true],
      ['a3.wd1.myworkdayjobs.com', 'signed_in', NEW, false],   // recorded after: it would have its own
      ['a4.wd1.myworkdayjobs.com', 'needs_you', OLD, false],   // nothing shows an account was made
      ['a5.example.com', 'signed_in', OLD, false],             // never outside Workday
      ['a6.wd1.myworkdayjobs.com.example.net', 'signed_in', OLD, false],
      ['a7myworkdayjobs.com', 'signed_in', OLD, false],
    ];
    for (const [host, state, at, shared] of cases) {
      s.row(host, state, null, at);
      for (const b of [{host}, {host, want: 'signIn'}, {host, existing: true}]) {
        const r = await s.call('login', b);
        assert.equal(r.password === 'Shared-1!', shared, `${host} ${state} ${JSON.stringify(b)}`);
        s.clock += 10 * MIN;
      }
    }
    // With a password of its own, that one is used, and the shared one never is.
    s.row('b1.wd1.myworkdayjobs.com', 'signed_in', null, OLD); s.items[acct.siteService('b1.wd1.myworkdayjobs.com')] = {account: 'me@example.com', secret: 'Own-1!'};
    assert.equal((await s.call('login', {host: 'b1.wd1.myworkdayjobs.com', existing: true})).password, 'Own-1!');
    assert.equal((await s.call('login', {host: 'never-seen.wd1.myworkdayjobs.com', existing: true})).code, 'account_unknown');
  } finally { await s.close(); }
});

test('A crash at each step around Create never loses the password or makes a second one', async () => {
  const url = `https://${SITE}/signup`, svc = acct.siteService(SITE), b = {host: SITE, url};
  const create = async (s: ReturnType<typeof studio>) => { const l = await s.call('login', {...b, want: 'create'}); return {l, i: await s.call('intent', b)}; };
  const crash = async (s: ReturnType<typeof studio>) => { await s.restart(); s.clock += 10 * MIN; };

  // 1. Before the password is saved: no intent can be taken, and nothing is on record.
  let s = studio();
  assert.equal((await s.call('intent', b)).code, 'password_missing', 'never Create with a password that isn\'t saved');
  await crash(s); assert.equal((await create(s)).i.ok, true); await s.close();

  // 2. Saved, then a crash before the intent: the same password next time; if the site says it exists, that account
  // isn't Studio's, so nothing is tried.
  s = studio();
  const saved = (await s.call('login', {...b, want: 'create'})).password;
  await crash(s);
  const second = await create(s);
  assert.deepEqual([second.l.password, second.i.ok], [saved, true], 'reused, never made again');
  assert.equal((await s.call('login', {...b, want: 'signIn', existing: true})).code, 'account_unknown', "this run's own press was refused, so it proves nothing");
  assert.equal(s.items[svc].secret, saved); await s.close();

  // The same when the Mac slept between that press and its answer: requestedAt says whose press was refused.
  s = studio(); const slow = await create(s); s.clock += 60 * MIN;
  assert.equal((await s.call('login', {...b, want: 'signIn', existing: true, requestedAt: slow.i.requestedAt})).code, 'account_unknown'); await s.close();
  // And a create that stopped before its press (a terms box) is no reason to think the account is Studio's.
  s = studio(); const unpressed = await create(s);
  await s.call('event', {...b, state: 'needs_you', note: 'terms box', requestedAt: unpressed.i.requestedAt, pressed: false});
  const later = await create(s);
  const told = await s.call('login', {...b, want: 'signIn', existing: true, requestedAt: later.i.requestedAt});
  assert.equal(told.code, 'account_unknown'); assert.ok(told.error.includes(`under "${svc}"`), 'unless you pressed it: where that password is'); await s.close();

  // 3 and 4. After the intent (pressed or not, the server can't tell): the account isn't known to exist, so Create is
  // pressed again, and "already exists" is then Studio's own earlier press: its own password, once.
  for (const when of ['before the press', 'after the press, before its outcome']) {
    s = studio(); const first = await create(s);
    assert.equal(first.i.ok, true); assert.equal(first.i.requestedAt, s.clock);
    await crash(s);
    const look = await s.look(SITE, url);
    assert.deepEqual([look.account, look.requestedAt], [false, first.i.requestedAt], `${when}: the request time is kept for the email`);
    const next = await create(s);
    assert.equal(next.l.password, first.l.password, when);
    const r = await s.call('login', {...b, want: 'signIn', existing: true});
    assert.equal(r.password, first.l.password, when);
    assert.equal((await s.call('login', {...b, want: 'signIn'})).code, 'signin_tried', 'one try');
    if (when === 'before the press') { // it wasn't Studio's account after all: never tried again by itself
      await s.call('event', {...b, state: 'needs_you', note: 'Wrong password', refused: true}); await crash(s);
      assert.equal((await s.call('login', {...b, want: 'signIn'})).code, 'account_unknown');
    } else {
      await s.call('event', {...b, state: 'signed_in'}); await crash(s);
      assert.equal((await s.call('login', {...b, want: 'signIn'})).password, first.l.password);
    }
    assert.equal(s.items[svc].secret, first.l.password, 'kept either way'); await s.close();
  }

  // 5. After the outcome: it exists and its password is known, so the next run signs in and can't create.
  s = studio(); const done = await create(s);
  s.broken = 'read';
  assert.equal((await s.call('event', {...b, state: 'waiting_email', requestedAt: done.i.requestedAt})).ok, true, 'a Keychain that locked meanwhile never loses the outcome');
  s.broken = ''; await crash(s);
  assert.equal((await s.look(SITE, url)).account, true);
  assert.equal((await s.call('intent', b)).code, 'account_exists');
  assert.equal((await s.call('login', {...b, want: 'signIn'})).password, done.l.password);
  assert.ok(!JSON.stringify(['ats_accounts', 'account_intents', 'verification_claims'].map(t => s.db.prepare(`SELECT * FROM ${t}`).all())).includes(done.l.password), 'no password in the database');
  await s.close();
});

test('Two runs: one creates, the other is told; only the run that holds the create can let it go early', async () => {
  const s = studio(), b = {host: SITE, url: `https://${SITE}/signup`};
  try {
    const a1 = await s.call('login', {...b, want: 'create'}), b1 = await s.call('login', {...b, want: 'create'});
    assert.equal(a1.password, b1.password, 'both were given the one saved password');
    const held = await s.call('intent', b), other = await s.call('intent', b);
    assert.deepEqual([held.ok, other.status, other.code], [true, 409, 'create_in_progress']);
    assert.equal((await s.call('login', {...b, want: 'signIn'})).code, 'account_unknown', 'nor may the other one sign in meanwhile');
    for (const old of [{host: SITE}, {...b, want: 'create'}]) assert.equal((await s.call('login', old)).code, 'create_in_progress', 'nor be given a password to create with: the old panel takes no intent');
    await s.call('event', {...b, state: 'needs_you', note: 'another run stopped'});
    assert.equal((await s.call('intent', b)).code, 'create_in_progress', "another run's stop doesn't let it go");
    await s.call('event', {...b, state: 'needs_you', note: 'terms box', requestedAt: held.requestedAt});
    const next = await s.call('intent', b);
    assert.equal(next.ok, true); assert.equal((await s.call('intent', b)).code, 'create_in_progress'); assert.ok(next.requestedAt > held.requestedAt, 'each create has its own time, even in the same millisecond');
    const web = await s.app.inject({method: 'POST', url: '/api/v1/extension/account/intent', payload: b});
    assert.equal(web.statusCode, 403, 'only the extension');
  } finally { await s.close(); }
});

test('One sign-in try per run, and a login the site refused is never tried in an unattended run', async () => {
  const db = database(':memory:'), jobId = await asJob(db), s = studio(db), b = {host: WD, url: `https://${WD}/en-US/x/login`};
  try {
    s.row(WD, 'signed_in', null, Date.UTC(2026, 10, 20)); s.items[acct.siteService(WD)] = {account: 'me@example.com', secret: 'Own-1!'};
    const go = () => s.call('login', {...b, want: 'signIn'});
    const first = await go(); assert.equal(first.password, 'Own-1!');
    assert.deepEqual([(await go()).code, (await s.call('login', {host: WD})).code, (await s.call('login', {host: WD, existing: true})).code], Array(3).fill('signin_tried'), 'whichever panel asks, and however');
    // Stopped before anything was pressed (a CAPTCHA): that wasn't a try.
    await s.call('event', {...b, state: 'needs_you', note: 'CAPTCHA on the page', pressed: false});
    assert.equal((await go()).code, 'signin_tried', "another run's stop says nothing about this one's try");
    await s.call('event', {...b, state: 'needs_you', note: 'CAPTCHA on the page', pressed: false, requestedAt: first.requestedAt});
    assert.equal((await go()).password, 'Own-1!');
    // It worked: the emailed link's sign-in right after is fine.
    await s.call('event', {...b, state: 'waiting_email'});
    assert.equal((await go()).password, 'Own-1!');
    // Refused, in the old panel's words (it sends no flag).
    await s.call('event', {host: WD, state: 'needs_you', note: 'Wrong password: the site refused the saved login'});
    s.clock += 10 * MIN;
    assert.deepEqual([(await s.look(WD)).account, (await s.look(WD)).refused], [true, true]);
    db.prepare("INSERT INTO auto_apply (job_id,verdict,state,lease_until,created_at,updated_at) VALUES (?,'APPLY','running',?,1,1)").run(jobId, s.clock + MIN);
    const auto = await go(); assert.deepEqual([auto.status, auto.code, auto.password], [409, 'login_refused', undefined]);
    db.prepare("UPDATE auto_apply SET state='left_for_you'").run();
    assert.equal((await go()).password, 'Own-1!', 'your own pressed Fill may try once, after you fixed it');
    await s.call('event', {...b, state: 'signed_in'});
    assert.equal((await s.look(WD)).refused, false);
  } finally { await s.close(); }
});

test('Account keys: the host alone, or with its employer where employers share a host; never a name that could be another host', () => {
  const key = (acct as any).accountKey as (h: string, u?: string) => string;
  assert.equal(typeof key, 'function');
  assert.equal(key(WD, `https://${WD}/en-US/Jobs/login`), WD, 'a subdomain is already one employer');
  assert.equal(key('careers-acme.icims.com'), 'careers-acme.icims.com');
  assert.equal(acct.siteService(key(SITE)), `jobsearch-studio-app.ats.${SITE}`, 'existing accounts keep their Keychain name');
  assert.equal(key(HUB, hub('acme')), `${HUB}/acme`);
  assert.equal(key(HUB, `https://${HUB}/recruiting/Acme/Jobs/job/x`), `${HUB}/acme`, 'any case, with or without a language');
  assert.notEqual(key(HUB, hub('acme_two')), key(HUB, hub('acme')), 'one employer is never the start of another');
  assert.notEqual(acct.siteService(key(HUB, hub('co'))), acct.siteService(`${HUB}.co`), "an employer called co isn't the host ending in .co");
  for (const u of [undefined, `https://${HUB}/login`, hub('..%2Facme'), hub('a%20b'), hub('acme;x'), `https://evil.example/recruiting/acme/x`]) assert.equal(key(HUB, u), HUB, `no employer known: ${u}`);
  assert.equal(key('career9.successfactors.com', 'https://career9.successfactors.com/career?company=AcmeP&x=1'), 'career9.successfactors.com/acmep');
  assert.equal(key('career9.successfactors.com', 'https://career9.successfactors.com/career?company=a&company=b'), 'career9.successfactors.com');
  for (const bad of ['a b.com', 'a.com -w', '-w', 'a.com/x/y', 'a.com\n', '../x', 'a.com/', "a.com'"]) assert.throws(() => acct.siteService(bad), /account name/, bad);
});

test('Two employers on one host have separate accounts and passwords; with no employer shown, Studio stops', async () => {
  const s = studio();
  try {
    const mk = async (t: string) => { const b = {host: HUB, url: hub(t)}, l = await s.call('login', {...b, want: 'create'}); await s.call('intent', b); await s.call('event', {...b, state: 'created'}); return l.password as string; };
    const a = await mk('acme'); assert.equal((await s.look(HUB, hub('globex'))).account, false, "acme's account isn't globex's");
    const g = await mk('globex'); assert.notEqual(a, g);
    assert.deepEqual([s.items[`${SHARED}.${HUB}/acme`].secret, s.items[`${SHARED}.${HUB}/globex`].secret, s.items[`${SHARED}.${HUB}`]], [a, g, undefined]);
    assert.equal((await s.call('login', {host: HUB, url: hub('acme'), want: 'signIn'})).password, a);
    // The old panel sends no address, so it can't say which employer: no password, no record.
    for (const b of [{host: HUB}, {host: HUB, existing: true}, {host: HUB, url: `https://${HUB}/login`, want: 'create'}])
      assert.deepEqual([(await s.call('login', b)).status, (await s.call('login', b)).code], [409, 'employer_unknown'], JSON.stringify(b));
    assert.equal((await s.call('event', {host: HUB, state: 'signed_in'})).code, 'employer_unknown');
    assert.equal(s.db.prepare('SELECT count(*) FROM ats_accounts WHERE host=?').pluck().get(HUB), 0);
    const l = await s.look(HUB); assert.deepEqual([l.account, l.key, l.configured], [false, null, true]);
    for (const url of ['https://evil.example/recruiting/acme/x', `http://${HUB}/recruiting/acme/x`, 'nonsense'])
      assert.deepEqual([(await s.call('login', {host: HUB, url, want: 'create'})).status, (await s.call('intent', {host: HUB, url})).code], [400, 'bad_url'], url);
  } finally { await s.close(); }
});

test('An old record on a shared host stays where it is: used only for the one employer its emails and Fills name, else never', async () => {
  const old = Date.UTC(2026, 10, 20);
  const build = async (mails: (string | null)[], fills: string[]) => {
    const db = database(':memory:'), jobId = await asJob(db), s = studio(db);
    s.row(HUB, 'signed_in', null, old); s.items[acct.siteService(HUB)] = {account: 'me@example.com', secret: 'Old-Own-1!'};
    mails.forEach((from, i) => { db.prepare('INSERT INTO verification_uses (message_id,host,used_at) VALUES (?,?,?)').run(`m${i}`, HUB, old);
      if (from) db.prepare("INSERT INTO mail_receipts (message_id,received_at,from_addr,subject,verdict,job_ids_json,reason,state,created_at) VALUES (?,?,?,'Verify','ignored','[]','x','ignored',?)").run(`m${i}`, old, from, old); });
    for (const url of fills) { new Store(db).event(jobId, 'autofill', {url}); db.prepare("UPDATE job_events SET created_at=? WHERE kind='autofill'").run(old); }
    return s;
  };
  let s = await build(['Acme <acme@otp.workday.com>'], [hub('acme')]);
  assert.equal((await s.look(HUB, hub('acme'))).account, true);
  assert.equal((await s.call('login', {host: HUB, url: hub('acme'), want: 'signIn'})).password, 'Old-Own-1!');
  await s.call('event', {host: HUB, url: hub('acme'), state: 'signed_in'});
  assert.equal((await s.look(HUB, hub('globex'))).account, false);
  const other = await s.call('login', {host: HUB, url: hub('globex'), want: 'create'});
  assert.notEqual(other.password, 'Old-Own-1!', 'another employer never gets it');
  assert.equal(s.items[acct.siteService(`${HUB}/acme`)], undefined, 'and it is never copied');
  // A later Fill for another employer doesn't take it away.
  new Store(s.db).event((s.db.prepare('SELECT id FROM jobs').pluck().get() as string), 'autofill', {url: hub('globex')});
  s.clock += 10 * MIN; assert.equal((await s.call('login', {host: HUB, url: hub('acme'), want: 'signIn'})).password, 'Old-Own-1!');
  await s.close();
  for (const [mails, fills] of [[[], [hub('acme')]], [['acme@otp.workday.com', 'globex@otp.workday.com'], []], [['acme@otp.workday.com'], [hub('globex')]],
    [['acme@otp.workday.com', null], []], [['acme@otp.workday.com'], [`https://${HUB}/login`]],
    [['acme@otp.workday.com'], [hub('acme%2Fx')]], [['no-reply@myworkday.com'], [hub('acme')]], [['"acme@otp.workday.com" <x@evil.example>'], []]] as [(string | null)[], string[]][]) {
    s = await build(mails, fills);
    assert.equal((await s.look(HUB, hub('acme'))).account, false, JSON.stringify([mails, fills]));
    assert.equal((await s.call('login', {host: HUB, url: hub('acme'), want: 'signIn', existing: true})).code, 'account_unknown');
    assert.notEqual((await s.call('login', {host: HUB, url: hub('globex'), want: 'create'})).password, 'Old-Own-1!');
    assert.equal(s.items[acct.siteService(HUB)].secret, 'Old-Own-1!', 'kept, unused'); await s.close();
  }
});

test('Migration 032: added to a database with accounts; old rows unchanged, the old server still works, no secrets', () => {
  const dir = mkdtempSync(join(tmpdir(), 'intents-')), file = join(dir, 'd.sqlite');
  try {
    const db = database(file);
    db.exec("DROP TABLE account_intents; DROP TABLE verification_claims; DELETE FROM schema_migrations WHERE name='032-account-intents.sql'");
    const add = db.prepare('INSERT INTO ats_accounts (host,email,state,note,created_at,updated_at) VALUES (?,?,?,?,?,?)');
    for (const [h, st] of [['a.example.com', 'signed_in'], ['b.example.com', 'needs_you'], ['c.example.com', 'waiting_email'], [HUB, 'created'], ['d.example.com', 'failed']]) add.run(h, 'me@example.com', st, 'note', 10, 20);
    const before = db.prepare('SELECT * FROM ats_accounts ORDER BY host').all(); db.close();
    const up = database(file);
    assert.deepEqual(up.prepare('SELECT * FROM ats_accounts ORDER BY host').all(), before);
    assert.deepEqual(up.prepare('SELECT account_key k, host, exists_at e, worked_at w, requested_at r FROM account_intents ORDER BY 1').all(),
      ['a.example.com', 'c.example.com', HUB].map(k => ({k, host: k, e: 10, w: 10, r: null})), 'only accounts shown to exist, dated when first recorded');
    // What the old server runs.
    up.prepare(`INSERT INTO ats_accounts (host,email,state,note,created_at,updated_at) VALUES (?,?,?,?,?,?)
      ON CONFLICT(host) DO UPDATE SET state=excluded.state, note=excluded.note, updated_at=excluded.updated_at`).run('a.example.com', '', 'needs_you', null, 30, 30);
    up.prepare('INSERT OR IGNORE INTO verification_uses (message_id,host,used_at) VALUES (?,?,?)').run('m', 'a.example.com', 1);
    up.close(); database(file).close(); // opening again changes nothing
    const ro = new Database(file, {readonly: true}); assert.equal((ro.pragma('integrity_check') as any[])[0].integrity_check, 'ok'); ro.close();
    assert.doesNotMatch(readFileSync('db/migrations/032-account-intents.sql', 'utf8').replace(/^--.*$/gm, ''), /password|secret|\bcode\b/i, 'no column could hold one');
  } finally { rmSync(dir, {recursive: true, force: true}); }
});

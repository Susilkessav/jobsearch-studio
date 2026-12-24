// Sign-in emails (docs/UNIVERSAL-APPLYING.md 1.10): the real sender, not a name that looks like an address; this
// employer, not another on the same platform; a code, not a year or a phone number; a link to this employer's own
// site; and a code that is used only once it has been entered. Made-up mail; Gmail is never read.
import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import * as acct from '../../apps/server/src/accounts.ts';
import * as receipts from '../../apps/server/src/receipts.ts';

const WD = 'acme.wd1.myworkdayjobs.com', HUB = 'wd9.myworkdaysite.com', GH = 'job-boards.greenhouse.io';
const hub = (tenant: string) => `https://${HUB}/en-US/recruiting/${tenant}/Jobs/login`;
const mail = (from: string, subject: string, body: {text?: string; html?: string} = {}, more: Partial<acct.Mail> = {}): acct.Mail => ({from, subject, text: body.text || '', html: body.html || '', date: Date.now(), ...more});
const code = {text: 'Your verification code is 482913'};
const codeFrom = acct.codeFrom as any, aboutSite = acct.aboutSite as any, linkOk = acct.linkOk as any;

test('The sender is the real address: names, quotes, comments, lists, odd spaces and look-alike letters are no way around it', () => {
  // Every place that judges a sender, first as a whole.
  const fake = '"a@myworkday.com" <x@evil.example>';
  assert.equal(codeFrom(mail(fake, 'Verify', code), WD), null, 'codeFrom read the display name');
  assert.equal(aboutSite(mail('"acme@myworkday.com" <x@evil.example>', 'Verify', code), [WD]), 'no');
  assert.equal(receipts.tenantOfMail('"acme@myworkday.com" <x@evil.example>'), null, 'tenantOfMail read the display name');
  assert.equal(receipts.isPerson('"Jane@acme.com" <no-reply@evil.example>'), false);

  const mailbox = (acct as any).mailbox as typeof receipts.mailbox;
  const at = (from: string) => { const m = mailbox(from); return m && `${m.local}@${m.host}`; };
  const ok: [string, string, string?][] = [
    ['acme@myworkday.com', 'acme@myworkday.com', ''],
    ['Acme <ACME@MyWorkday.com>', 'acme@myworkday.com', 'Acme'],
    ['<no-reply@us.greenhouse-mail.io>', 'no-reply@us.greenhouse-mail.io', ''],
    ['"Acme, Inc." <amd+autoreply@talent.icims.com>', 'amd+autoreply@talent.icims.com', 'Acme, Inc.'],
    ['"He said \\"a@myworkday.com\\" <b@myworkday.com>" <x@evil.example>', 'x@evil.example', 'He said "a@myworkday.com" <b@myworkday.com>'],
    ['a@myworkday.com <x@evil.example>', 'x@evil.example'],
    ['Acme (careers) <a@acme.com> (via a@myworkday.com)', 'a@acme.com'],
    ['Zoë at Acme <z@acme.com>', 'z@acme.com', 'Zoë at Acme'],
    ['=?UTF-8?Q?Acme=2C_Inc?= <a@acme.com>', 'a@acme.com'],
    ['Acme\r\n <a@acme.com>', 'a@acme.com'],
    ['a@myworkday.com.', 'a@myworkday.com'],
    ['Acme <a@myworkday.com.evil.example>', 'a@myworkday.com.evil.example'],
  ];
  for (const [from, want, name] of ok) { assert.equal(at(from), want, from); if (name !== undefined) assert.equal(mailbox(from)!.name, name); }
  for (const bad of ['', 'Acme', 'Acme a@myworkday.com', '"a@myworkday.com" x@evil.example', 'x@evil.example, a@myworkday.com', 'a@myworkday.com, x@evil.example',
    'A <a@myworkday.com>, B <x@evil.example>', 'A <a@myworkday.com> <x@evil.example>', '<a@myworkday.com> x@evil.example', 'Team: a@myworkday.com;', 'a@b.com; x@evil.example',
    '"A <a@myworkday.com>', '(A <a@myworkday.com>', 'A <a@myworkday.com', 'A a@myworkday.com>', '<a@myworkday .com>', '<a@myworkday.com\u00a0>', '<a@myworkday.com\u200b>',
    '<a@my\u212aworkday.com>', '<a@myworkd\u0430y.com>', '<x@evil.example@myworkday.com>', '<x%evil@example>', '<a@.myworkday.com>', '<a@myworkday.com..>', '<a@-x.com>',
    '<@evil.example:a@myworkday.com>', '<"a b"@myworkday.com>', 'a@myworkday.com\u0000', 'A\nFrom: x <a@myworkday.com>', 'x@evil.example\u2028<a@myworkday.com>'])
    assert.equal(at(bad), null, JSON.stringify(bad));
  // The rest of the sender checks use it too, and real senders still work.
  assert.equal(receipts.tenantOfMail('Acme <acme@myworkday.com>'), 'acme');
  assert.equal(receipts.tenantOfMail('x@evil.example, acme@myworkday.com'), null);
  assert.equal(receipts.isPerson('"Lee, Jane" <jane.lee@acme.com>'), true);
  assert.equal(receipts.names({id: '1', from: '"Initech" <x@y.example>, a@myworkday.com', subject: 'Hello', date: 1}, {jobId: 'j', company: 'Initech', title: 'x', url: null, startedAt: 0}), false, "a From that can't be read names nobody");
});

test('A message with two From headers is refused, in both Gmail readers', async () => {
  const creds = {account: 'me@example.com', secret: JSON.stringify({clientId: 'c', clientSecret: 's', refreshToken: 'r'})};
  const got = await acct.recentMail(1000, {creds, get: async url => url.includes('/token') ? {access_token: 't'} : /messages\?/.test(url) ? {messages: [{id: 'm1'}]}
    : {internalDate: '2000', payload: {headers: [{name: 'From', value: 'acme@myworkday.com'}, {name: 'from', value: 'x@evil.example'}, {name: 'Subject', value: 'Verify'}], mimeType: 'text/plain', body: {data: Buffer.from(code.text).toString('base64url')}}}});
  assert.equal(codeFrom(got[0], WD), null);
  assert.equal(codeFrom({...got[0], from: 'acme@myworkday.com'}, WD).code, '482913', 'and is fine with one');
  const {header} = await import('../../apps/server/src/mail.ts') as any;
  assert.equal(receipts.mailbox(header({payload: {headers: [{name: 'From', value: 'a@acme.com'}, {name: 'From', value: 'x@evil.example'}]}}, 'from')), null);
});

test('Which employer: the one in the page\'s path, and never by company name against the sender\'s own', () => {
  const uni = 'Acme University', say = (from: string, subject = 'Verify your account', html = '') => mail(from, subject, {text: 'Acme University: your code is 482913', html});
  // Before, the path was dropped, so this host had no employer and any mail saying the company's name would do.
  assert.equal(aboutSite(say('globex@otp.workday.com', 'Acme University'), [HUB], uni, hub('acme')), 'no', "another employer's, though it says the name");
  assert.equal(aboutSite(say('acme@otp.workday.com'), [HUB], uni, hub('acme')), 'yes');
  assert.equal(aboutSite(say('acme@otp.workday.com'), [HUB], uni), 'unclear', "the page doesn't say which employer (old panel)");
  assert.equal(aboutSite(say('no-reply@myworkday.com'), [HUB], uni), 'unclear');
  // A shared sender: a link in it names the employer; else the subject or sender's name must.
  const link = (h: string) => `<a href="${h}">Open</a>`;
  assert.equal(aboutSite(say('no-reply@myworkday.com', 'Acme University', link('https://globex.wd1.myworkdayjobs.com/x')), [WD], uni), 'no');
  assert.equal(aboutSite(say('no-reply@myworkday.com', 'Verify', link(`https://${WD}/x`)), [WD], 'Other Name'), 'yes');
  assert.equal(aboutSite(say('no-reply@myworkday.com', 'Verify', link(`https://${WD}/x`) + link('https://globex.wd1.myworkdayjobs.com/x')), [WD], uni), 'unclear');
  assert.equal(aboutSite(mail('no-reply@myworkday.com', 'Verify', {text: 'Do you need visa sponsorship? Code 482913'}), ['visa.wd1.myworkdayjobs.com'], 'Visa'), 'unclear', 'a word in the text is not the employer');
  assert.equal(aboutSite(say('"Acme University" <no-reply@myworkday.com>'), [WD], uni), 'yes');
  // A platform without employers in its addresses still goes by the name.
  assert.equal(aboutSite(mail('no-reply@us.greenhouse-mail.io', 'Security code for your application to Acme'), [GH], 'Acme'), 'yes');
  // Every employer on these shares the domain, so "from the site's own domain" proves nothing.
  for (const [h, from] of [['acme.bamboohr.com', 'no-reply@bamboohr.com'], ['apply.workable.com', 'no-reply@candidates.workablemail.com'], ['recruiting2.ultipro.com', 'no-reply@ultipro.com']])
    assert.equal(aboutSite(mail(from, 'Your code'), [h], 'Acme'), 'unclear', h);
  assert.equal(aboutSite(mail('no-reply@evil.example', 'Your code'), ['careers.acme.com'], 'Acme'), 'no');
  assert.equal(codeFrom(mail('no-reply@oracle.com', 'Code', code), 'eviloraclecloud.com'), null, "a name that only ends like a platform's isn't it");
  // "acme" is never the start of "acme_two".
  assert.equal(receipts.tenantOfUrl(hub('acme_two')), 'acme_two'); assert.equal(receipts.tenantOfUrl('https://acme.wd9.myworkdaysite.com/en-US/Jobs'), 'acme');
});

test('What is a code: not a year, a date or a phone number; and only the kind asked for', () => {
  const from = 'no-reply@acme.com', site = 'careers.acme.com', read = (text: string, ...more: any[]) => codeFrom(mail(from, 'Hello', {text}), site, ...more);
  for (const t of ['Email verification, November 30, 2026', 'Verification © 2026 Acme', 'verification 1999', 'Code questions? Call 800-555-1234', 'PIN help: 1.800.555.1234', 'Verification sent 2026/11/30'])
    assert.equal(read(t), null, t);
  assert.equal(read('Email verification, November 30, 2026. Your code is 482913.').code, '482913', 'the year is passed over for the code');
  assert.equal(read('Verification © 2026 Acme', 4), null, 'even where the page wants 4 digits');
  assert.equal(read('Your code: 4829', 4).code, '4829');
  const link = `<a href="https://${site}/verify?t=1">Verify</a>`, both = mail(from, 'Verify', {text: 'Your code is 482913', html: link});
  assert.deepEqual([codeFrom(both, site, undefined, {want: 'code'}), codeFrom(both, site, undefined, {want: 'link'})], [{code: '482913'}, {link: `https://${site}/verify?t=1`}]);
  assert.equal(codeFrom(mail(from, 'Verify', {html: link}), site, undefined, {want: 'code'}), null);
  assert.equal(codeFrom(mail(from, 'Verify', code), site, undefined, {want: 'link'}), null);
  for (const p of ['deactivate?t=1', 'unsubscribe/confirm', 'reset-password?confirm=1', 'account/delete/confirm', 'invalidate?t=1'])
    assert.equal(codeFrom(mail(from, 'Hi', {html: `<a href="https://${site}/${p}">x</a>`}), site), null, p);
});

test('Links: this employer\'s own site only, not everything on the platform', () => {
  const ok = (u: string, hosts: string[], page?: string) => linkOk(new URL(u), hosts, page);
  assert.equal(ok(`https://${WD}/activate?t=1`, [WD]), true);
  assert.equal(ok('https://globex.wd1.myworkdayjobs.com/activate?t=1', [WD]), false, 'another employer on the platform');
  assert.equal(ok('https://www.myworkday.com/activate', [WD]), false);
  assert.equal(ok('https://careers-globex.icims.com/verify', ['careers-acme.icims.com']), false);
  assert.equal(ok('https://globex.bamboohr.com/verify', ['acme.bamboohr.com']), false);
  assert.equal(ok(hub('acme'), [HUB], hub('acme')), true);
  assert.equal(ok(hub('globex'), [HUB], hub('acme')), false, 'another employer on the same host');
  assert.equal(ok(hub('acme'), [HUB]), false, "the page doesn't say which employer");
  assert.equal(ok('https://auth.acme.com/verify', ['careers.acme.com']), true, "the employer's own domain");
  assert.equal(ok('https://acme.com.evil.example/verify', ['careers.acme.com']), false);
  assert.equal(ok('https://other.github.io/verify', ['acme.github.io']), false);
});

test('A code is taken for one run, used only once entered, and never again after that; a run that died gives it back', async () => {
  const db = database(':memory:'), inbox: acct.Mail[] = [], app = Fastify(); let clock = Date.UTC(2026, 10, 30, 12);
  acct.accounts(app, new Store(db), {keychain: (() => null) as any, mail: async () => inbox, now: () => clock} as any);
  const call = async (path: string, payload: any, headers: any = {origin: 'chrome-extension://abc'}) => { const r = await app.inject({method: 'POST', url: `/api/v1/extension/account/${path}`, headers, payload}); return {status: r.statusCode, ...r.json()}; };
  const t0 = clock, page = `https://${WD}/en-US/Jobs/login`, ask = (more: any = {}) => call('code', {host: WD, url: page, since: t0, want: 'code', ...more});
  const used = () => db.prepare('SELECT message_id FROM verification_uses').pluck().all();
  try {
    inbox.push(mail('acme@myworkday.com', 'Verify your account', {text: 'Your verification code is 111111'}, {id: 'm0', date: t0 - 1}));
    assert.equal((await ask()).none, true, "an email from before this request isn't this request's");
    inbox.push(mail('acme@myworkday.com', 'Verify your account', {text: 'Your verification code is 222222'}, {id: 'm1', date: t0 + 1}));
    const a = await ask();
    assert.deepEqual([a.code, a.id], ['222222', 'm1']);
    assert.deepEqual(used(), [], 'not used until it is entered');
    assert.equal((await ask()).none, true, 'a second run can\'t take it');
    clock += 10 * 60000;
    assert.equal((await ask()).code, '222222', 'never entered (that run died): it can be read again');
    assert.deepEqual(await call('code/used', {id: 'm1'}), {status: 200, ok: true}); assert.deepEqual(used(), ['m1']);
    assert.equal((await call('code/used', {id: 'm1'})).ok, true, 'saying so twice is fine');
    clock += 60 * 60000;
    assert.equal((await ask()).none, true, 'entered, so never again, even if the site refused it');
    assert.deepEqual([(await call('code/used', {id: 'never-given'})).status, (await call('code/used', {id: 'never-given'})).code], [404, 'code_unknown']);
    assert.equal((await call('code/used', {id: 'm1'}, {})).status, 403);
    assert.ok(!JSON.stringify(['verification_uses', 'verification_claims'].map(t => db.prepare(`SELECT * FROM ${t}`).all())).includes('222222'));
    // An older code was replaced by the newer one, so it is never tried instead, whether that one is used or only taken.
    inbox.unshift(mail('acme@myworkday.com', 'Verify', {text: 'Your verification code is 666666'}, {id: 'm6', date: t0 + 9}));
    inbox.unshift(mail('acme@myworkday.com', 'Verify', {text: 'Your verification code is 777777'}, {id: 'm7', date: t0 + 8}));
    assert.equal((await ask()).code, '666666', 'the newest, in any order'); assert.equal((await ask()).none, true, 'taken: not the older one');
    await call('code/used', {id: 'm6'}); clock += 60 * 60000; assert.equal((await ask()).none, true, 'used: not the older one');
    // The kinds and the reset text.
    inbox.length = 0;
    inbox.push(mail('acme@myworkday.com', 'Your code', {text: 'Your code: 333333\nEnter this code\nto reset your password.'}, {id: 'm2', date: t0 + 2}));
    inbox.push(mail('acme@myworkday.com', 'Verify', {html: `<a href="https://${WD}/activate?t=1">x</a>`}, {id: 'm3', date: t0 + 3}));
    assert.equal((await ask()).none, true, 'a password-reset code is never a sign-in code, whatever its subject');
    assert.equal((await ask({want: 'link'})).link, `https://${WD}/activate?t=1`);
    // The old panel never says "used", so for it a code is used when given, as before.
    inbox.push(mail('acme@myworkday.com', 'Verify', {text: 'Your verification code is 444444'}, {id: 'm4', date: t0 + 4}));
    assert.equal((await call('code', {host: WD, since: t0})).code, '444444');
    assert.ok(used().includes('m4')); clock += 60 * 60000;
    assert.equal((await call('code', {host: WD, since: t0})).code, undefined);
    // Two employers on one host, by the page's path.
    inbox.push(mail('globex@otp.workday.com', 'Verify', {text: 'Your verification code is 555555'}, {id: 'm5', date: t0 + 5}));
    const on = (tenant: string) => call('code', {host: HUB, url: hub(tenant), since: t0, want: 'code'});
    inbox.splice(0, inbox.length - 1);
    assert.equal((await on('acme')).none, true); assert.equal((await on('globex')).code, '555555');
    assert.equal((await call('code', {host: HUB, url: `https://${WD}/x`, since: t0})).code, 'bad_url');
    // Where the link ended up.
    const landed = async (url: string, siteUrl?: string) => (await call('link-check', {host: HUB, url, ...(siteUrl ? {siteUrl} : {})})).ok;
    assert.deepEqual([await landed(hub('acme'), hub('acme')), await landed(hub('globex'), hub('acme')), await landed(hub('acme'))], [true, false, false]);
  } finally { await app.close(); db.close(); }
});

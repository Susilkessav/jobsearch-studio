// Probe: Ashby/Lever at the job's own form URL; the page swaps in another job's form after load, at each moment.
import test from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {form, world, type World} from './panel-fixture.ts';
const U = '11111111-1111-4111-8111-111111111111', U2 = '22222222-2222-4222-8222-222222222222';
const sites = {Ashby: [`https://jobs.ashbyhq.com/acme/${U}`, `https://jobs.ashbyhq.com/acme/${U}/application`], Lever: [`https://jobs.lever.co/acme/${U}`, `https://jobs.lever.co/acme/${U}/apply`]} as const;
const wrap = (site: string, f: string) => site === 'Ashby' ? `<div class="ashby-application-form-container">${f}</div>` : f;
// Another job's form: one more required question, and its own posting id.
const otherForm = `<input type=hidden name=jobPostingId value=${U2}><label for=why>Why Backend Engineer?</label><input id=why required>`;
const page = (site: string) => wrap(site, form({extra: `<input type=hidden id=pid name=jobPostingId value=${U}>`})) + `<script>
window.swap = how => { const f = document.querySelector('form');
  if (how === 'other') f.insertAdjacentHTML('afterbegin', ${JSON.stringify(otherForm)});
  if (how === 'push') history.pushState({}, '', location.pathname.replace('${U}', '${U2}'));
  if (how === 'hash') location.hash = 'job=${U2}';
  if (how === 'action') f.action = 'https://jobs.ashbyhq.com/acme/${U2}/submit';
  if (how === 'hiddenid') document.getElementById('pid').value = '${U2}';
  if (how === 'clone') { const c = f.cloneNode(true); c.querySelector('#pid').value = '${U2}'; c.onsubmit = e => { e.preventDefault(); did('CLONE SUBMIT'); pressedSubmit(); }; f.replaceWith(c); }
  did('SWAP ' + how); };</script>`;
const emp = (w: World) => [...w.tabs.values()].find(p => /ashbyhq|lever/.test(p.url()))!;
const at: Record<string, string> = {beforeReady: '/ready$', beforePress: '/press$', afterPress: '/press$'};
const cases: [string, string, string][] = [];
for (const site of ['Ashby', 'Lever']) for (const how of ['other', 'push', 'hash', 'action', 'hiddenid', 'clone']) for (const when of ['beforeReady', 'beforePress', 'afterPress']) cases.push([site, how, when]);
for (const [site, how, when] of cases) for (const mode of when === 'beforeReady' ? ['on', 'trial'] : ['on']) test(`${mode} ${site} ${how} ${when}`, async () => {
  const [own, opened] = (sites as any)[site], b = await chromium.launch(), w = await world(b, {trusted: ['Ashby', 'Lever'], settings: {mode}, pages: {[opened]: page(site), [opened.replace(U, U2)]: page(site)}});
  try {
    w.hooks[at[when]] = async ({reply}) => { if (when !== 'afterPress') await emp(w).evaluate((h: string) => (window as any).swap(h), how);
      const r = await reply(); if (when === 'afterPress') await emp(w).evaluate((h: string) => (window as any).swap(h), how); return r; };
    const id = await w.add('Acme', own); await w.schedule(id); const a = await w.look(); assert.ok(a); await w.finish(a!, 90000);
    const rep = w.of('/report$').map(x => [x.body.outcome, x.body.submit, x.body.code, (x.body.reason || '').slice(0, 90)]), rv = w.db.prepare('SELECT count(*) FROM auto_packet_reviews').pluck().get();
    console.log('PROBE', mode, site, how, when, JSON.stringify({submits: w.submits, swapped: w.log.filter(x => x.startsWith('SWAP')).length, ready: w.of('/ready$').map(x => x.reply?.ok), press: w.of('/press$').map(x => x.reply?.ok), reviews: rv, rep}));
    assert.equal(w.submits, 0, 'submitted a swapped form');
    if (mode === 'trial') { const packets = w.db.prepare('SELECT packet_json FROM auto_packet_reviews').pluck().all().join(' ');
      assert.ok(rv === 0 || !/Backend Engineer|${U2}/.test(packets), 'offered a swapped form for review'); }
    assert.ok(!rep.some(r => r[1] === 'no' && w.of('/press$').some(x => x.reply?.ok) && w.submits), 'no after press');
  } finally { await w.close(); await b.close(); }
});

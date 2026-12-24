// LinkedIn replies: the older route still records a last reply once, only for someone Studio recorded you messaging, and
// their follow-up stops. The extension now reports the whole open thread, yours and theirs (linkedin-thread.test.ts).
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import Fastify from 'fastify';
import {chromium} from 'playwright';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {outreach} from '../../apps/server/src/outreach.ts';

test('a reply in the open LinkedIn thread is recorded once for a known contact', async () => {
  const db = database(':memory:'), store = new Store(db);
  store.enqueue('import', 'manual', 'lr', {title: 'Software Engineer', company: 'Twitch', location: 'US', text: 'Python and SQL.'});
  await new Worker(store).run(store.claim('lr')!); const jobId = store.jobs()[0].id;
  const app = Fastify(); outreach(app, store, {ask: async () => null});
  try {
    const post = (url: string, payload: object) => app.inject({method: 'POST', url, payload}).then(r => r.json());
    await post('/api/v1/outreach/linkedin-sent', {jobId, name: 'Alex Example', profileUrl: 'https://www.linkedin.com/in/alex-example/', box: 'note', text: 'Hi Alex, would you refer me?'});
    assert.equal((db.prepare("SELECT count(*) n FROM followups WHERE state='pending'").get() as any).n, 1);
    assert.deepEqual(await post('/api/v1/outreach/linkedin-reply', {name: 'Sam Stranger', text: 'Hello'}), {ok: true, known: false});
    const r = await post('/api/v1/outreach/linkedin-reply', {name: 'Alex Example', profileUrl: 'https://www.linkedin.com/in/alex-example', text: 'Sure, send me your resume.'});
    assert.equal(r.recorded, true);
    assert.equal((await post('/api/v1/outreach/linkedin-reply', {name: 'Alex Example', text: 'Sure, send me your resume.'})).already, true);
    assert.equal((db.prepare("SELECT count(*) n FROM messages WHERE direction='in' AND channel='linkedin'").get() as any).n, 1);
    assert.equal((db.prepare("SELECT count(*) n FROM followups WHERE state='pending'").get() as any).n, 0, 'the follow-up stops');
  } finally { await app.close(); db.close(); }

  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const thread = (lastIsMine: boolean) => `<main class="msg-convo-wrapper"><a href="https://www.linkedin.com/in/alex-example/?x=1"><span class="msg-entity-lockup__entity-title">Alex Example</span></a>
      <ul class="msg-s-message-list-content">
        <li class="msg-s-event-listitem"><p class="msg-s-event-listitem__body">Hi Alex, would you refer me?</p></li>
        <li class="msg-s-event-listitem msg-s-event-listitem--other"><p class="msg-s-event-listitem__body">Sure, send me your resume.</p></li>
        ${lastIsMine ? '<li class="msg-s-event-listitem"><p class="msg-s-event-listitem__body">Thanks, attached.</p></li>' : ''}
      </ul></main>
      <script>window.requests = []; window.chrome = {runtime: {id: 'fixture', onMessage: {addListener() {}}, sendMessage: async r => { window.requests.push(r); return {ok: true, known: true, replies: 1, sent: 0, corrected: 0, name: 'Alex Example'}; }}};</script>`;
    for (const mine of [false, true]) {
      await page.route('https://www.linkedin.com/**', route => route.fulfill({contentType: 'text/html', body: thread(mine)}));
      await page.goto('https://www.linkedin.com/messaging/thread/1/');
      await page.addScriptTag({content: readFileSync('extension/job-picker.js', 'utf8')});
    await page.addScriptTag({content: readFileSync('extension/linkedin.js', 'utf8')});
      await page.waitForTimeout(300);
      const sent = (await page.evaluate('window.requests') as any[]).filter(r => r.studioApi === '/outreach/linkedin-thread');
      // Every message on screen, in order and marked by who sent it, whoever spoke last (a message you sent by hand counts too).
      const said = [{from: 'me', text: 'Hi Alex, would you refer me?'}, {from: 'them', text: 'Sure, send me your resume.'}, ...(mine ? [{from: 'me', text: 'Thanks, attached.'}] : [])];
      assert.deepEqual(sent.map(r => r.body), [{name: 'Alex Example', profileUrl: 'https://www.linkedin.com/in/alex-example/', messages: said}]);
      if (!mine) await page.getByText('Studio recorded a reply from Alex Example.', {exact: false}).waitFor();
      await page.unroute('https://www.linkedin.com/**');
    }
  } finally { await browser.close(); }
});

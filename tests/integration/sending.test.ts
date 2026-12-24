// R4: approved emails only, exact text, checks right before each send, never knowingly twice, one follow-up in thread.
import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {sendingRoutes, sendTick, cancelOnEdit, inHours} from '../../apps/server/src/sending.ts';

const MON10 = new Date(2026, 10, 9, 10, 0, 0).getTime(), DAY = 86400000; // Monday 10:00 local
test('Sending: approval, checks, one send, unknown outcome from Sent, follow-up in thread, replies and Do not contact', async () => {
  const db = database(':memory:'), store = new Store(db); let t = MON10;
  store.enqueue('import', 'manual', 's', {title: 'Data Engineer', company: 'Acme', location: 'US', text: 'Python'}); await new Worker(store).run(store.claim('x')!); const jobId = store.jobs()[0].id;
  db.prepare("INSERT INTO contacts (id,job_id,company_key,name,email,relationship,source,created_at) VALUES ('c1',?,'acme','Jane','jane@acme.com','hiring_manager','user',1)").run(jobId);
  const draft = (id: string, subject: string | null, body: string) => db.prepare("INSERT INTO messages (id,job_id,contact_id,channel,direction,state,subject,body,created_at) VALUES (?,?,'c1','email','out','draft',?,?,?)").run(id, jobId, subject, body, t);
  draft('m1', 'Data Engineer role', 'Hi Jane, short note.');
  const sentRaw: string[] = []; let sendFails: any = null, replies: any[] = [], inSent: any[] = [], sendCreds: any = {account: 'me@gmail.com', secret: JSON.stringify({clientId: 'a', clientSecret: 'b', refreshToken: 'c'})};
  const get = async (url: string, init?: any) => {
    if (url.startsWith('https://oauth2')) return {access_token: 'tok'};
    if (url.endsWith('/messages/send')) { if (sendFails) throw sendFails; const b = JSON.parse(init.body); sentRaw.push(Buffer.from(b.raw, 'base64url').toString() + (b.threadId ? `\nTHREAD:${b.threadId}` : '')); return {id: `g${sentRaw.length}`, threadId: 't1'}; }
    const q = decodeURIComponent(new URL(url).searchParams.get('q') || '');
    if (/rfc822msgid/.test(q)) return {messages: inSent};
    if (/mailer-daemon/.test(q)) return {messages: []};
    if (/^from:jane/.test(q)) return {messages: replies};
    if (/format=metadata/.test(url)) return {snippet: 'Please do not contact me again'};
    return {};
  };
  const deps = {get, now: () => t, readCreds: () => ({account: 'me@gmail.com', secret: JSON.stringify({clientId: 'a', clientSecret: 'b', refreshToken: 'c'})}), sendCreds: () => sendCreds};
  const app = Fastify(); sendingRoutes(app, store, deps);
  const approve = async (m: string) => (await app.inject({method: 'POST', url: `/api/v1/messages/${m}/approve-send`, payload: {}})).json();
  const row = (id: string) => db.prepare('SELECT * FROM sends WHERE id=?').get(id) as any;
  const tick = () => sendTick(store, deps);
  try {
    assert.equal(inHours(new Date(2026, 10, 8, 12).getTime()), new Date(2026, 10, 9, 8).getTime(), 'a Sunday waits for Monday 8:00');
    let a = await approve('m1'); assert.equal(a.state, 'queued');
    assert.equal((await approve('m1')).id, a.id, 'pressing twice is one approval');
    await tick(); assert.deepEqual([row(a.id).state, /Sending is off/.test(row(a.id).reason)], ['held', true], 'off by default: held, not sent');
    await app.inject({method: 'PUT', url: '/api/v1/sending', payload: {mode: 'on'}});
    // Edited after approval: cancelled; approve again.
    db.prepare("UPDATE messages SET body='Hi Jane, a better note.' WHERE id='m1'").run(); cancelOnEdit(store, 'm1');
    assert.equal(row(a.id).state, 'cancelled'); a = await approve('m1'); row(a.id);
    db.prepare('UPDATE sends SET due_at=? WHERE id=?').run(t, a.id);
    await tick(); assert.equal(row(a.id).state, 'sent'); assert.equal(sentRaw.length, 1);
    assert.match(sentRaw[0], /To: jane@acme.com/); assert.match(sentRaw[0], new RegExp(`Message-ID: ${row(a.id).rfc822_id.replace(/[<>.]/g, '.')}`)); assert.match(sentRaw[0], /a better note/);
    assert.equal((db.prepare("SELECT state FROM messages WHERE id='m1'").get() as any).state, 'sent');
    await tick(); assert.equal(sentRaw.length, 1, 'never twice');
    // Follow-up: due 5 days later, same thread, Re: subject, In-Reply-To.
    draft('m2', null, 'Hi Jane, following up once.'); const f = await approve('m2');
    assert.equal(f.reply_to_send, a.id); assert.ok(f.due_at >= row(a.id).sent_at + 5 * DAY); assert.equal(f.subject, 'Re: Data Engineer role');
    // Gmail times out on the follow-up: unknown, then found in Sent -> sent, not resent.
    t = f.due_at; sendFails = Object.assign(new Error('timeout'), {status: undefined});
    await tick(); assert.equal(row(f.id).state, 'unknown');
    t += 30 * 60000;
    await tick();
    assert.equal(row(f.id).state, 'unknown', 'an empty Sent lookup cannot release the hold');
    assert.equal((await approve('m2')).id, f.id, 'reapproval cannot queue a second send');
    sendFails = null; inSent = [{id: 'g9', threadId: 't1'}]; await tick();
    assert.deepEqual([row(f.id).state, sentRaw.length], ['sent', 1], 'confirmed from Sent; the send endpoint was not called again');
    draft('m3', null, 'Third'); assert.equal((await app.inject({method: 'POST', url: '/api/v1/messages/m3/approve-send', payload: {}})).statusCode, 409, 'two emails, then stop');
    // A second person at Acme: held while Jane's conversation is unanswered.
    db.prepare("INSERT INTO contacts (id,job_id,company_key,name,email,relationship,source,created_at) VALUES ('c2',?,'acme','Raj','raj@acme.com','recruiter','user',1)").run(jobId);
    db.prepare("INSERT INTO messages (id,job_id,contact_id,channel,direction,state,subject,body,created_at) VALUES ('m4',?,'c2','email','out','draft','Hello','Hi Raj',?)").run(jobId, t);
    const r = await approve('m4'); db.prepare('UPDATE sends SET due_at=? WHERE id=?').run(t, r.id); await tick();
    assert.deepEqual([row(r.id).state, /already writing to Jane/.test(row(r.id).reason)], ['held', true]);
    assert.equal((await app.inject({method: 'POST', url: '/api/v1/messages/m4/approve-send', payload: {}})).json().id, r.id);
    // Shared mailboxes and Do not contact are refused at approval.
    db.prepare("UPDATE contacts SET do_not_contact=1 WHERE id='c2'").run();
    db.prepare("UPDATE sends SET state='cancelled' WHERE id=?").run(r.id);
    assert.equal((await app.inject({method: 'POST', url: '/api/v1/messages/m4/approve-send', payload: {}})).statusCode, 409);
    // No send permission: held with the command to connect it.
    sendCreds = null; db.prepare("UPDATE contacts SET do_not_contact=0 WHERE id='c2'").run(); db.prepare("DELETE FROM sends WHERE id=?").run(r.id);
    db.prepare("INSERT INTO messages (id,job_id,contact_id,channel,direction,state,subject,body,created_at) VALUES ('m5',?,'c2','email','out','draft','Hi','Hi Raj again',?)").run(jobId, t);
    db.prepare("INSERT INTO messages (id,job_id,contact_id,channel,direction,state,body,created_at) VALUES ('in1',?,'c1','email','in','received','Thanks!',?)").run(jobId, t); // Jane replied, so Raj isn't blocked by her
    const n = await approve('m5'); db.prepare('UPDATE sends SET due_at=? WHERE id=?').run(t, n.id); await tick();
    assert.match(row(n.id).reason, /gmail:connect -- --send/);
  } finally { await app.close(); db.close(); }
});

test('A reply before the follow-up cancels it, and an opt-out marks Do not contact', async () => {
  const db = database(':memory:'), store = new Store(db); let t = MON10;
  store.enqueue('import', 'manual', 's', {title: 'Data Engineer', company: 'Acme', location: 'US', text: 'Python'}); await new Worker(store).run(store.claim('x')!); const jobId = store.jobs()[0].id;
  db.prepare("INSERT INTO contacts (id,job_id,company_key,name,email,relationship,source,created_at) VALUES ('c1',?,'acme','Jane','jane@acme.com','hiring_manager','user',1)").run(jobId);
  db.prepare("INSERT INTO app_settings (key,value_json) VALUES ('send_mode','\"on\"')").run();
  for (const [id, s] of [['m1', 'Hello'], ['m2', null]]) db.prepare("INSERT INTO messages (id,job_id,contact_id,channel,direction,state,subject,body,created_at) VALUES (?,?,'c1','email','out','draft',?,'x',?)").run(id, jobId, s, t);
  let replies: any[] = []; const sends: number[] = [];
  const get = async (url: string) => { if (url.startsWith('https://oauth2')) return {access_token: 'tok'}; if (url.endsWith('/messages/send')) { sends.push(1); return {id: 'g1', threadId: 't1'}; }
    if (/format=metadata/.test(url)) return {snippet: 'Please remove me from your list'}; const q = decodeURIComponent(new URL(url).searchParams.get('q') || ''); return {messages: /^from:jane/.test(q) ? replies : []}; };
  const c = {account: 'me@gmail.com', secret: JSON.stringify({clientId: 'a', clientSecret: 'b', refreshToken: 'c'})}, deps = {get, now: () => t, readCreds: () => c, sendCreds: () => c};
  const app = Fastify(); sendingRoutes(app, store, deps);
  try {
    const a = (await app.inject({method: 'POST', url: '/api/v1/messages/m1/approve-send', payload: {}})).json(); await sendTick(store, deps);
    const f = (await app.inject({method: 'POST', url: '/api/v1/messages/m2/approve-send', payload: {}})).json();
    replies = [{id: 'r1'}]; t = f.due_at; await sendTick(store, deps);
    const row = db.prepare('SELECT state, reason FROM sends WHERE id=?').get(f.id) as any;
    assert.equal(row.state, 'cancelled'); assert.match(row.reason, /replied/); assert.match(row.reason, /asked not to be contacted/);
    assert.equal((db.prepare("SELECT do_not_contact FROM contacts WHERE id='c1'").get() as any).do_not_contact, 1);
    assert.equal(sends.length, 1, 'only the first email went');
  } finally { await app.close(); db.close(); }
});

// The resume attachment: the first email about a job carries its approved resume, fixed at approval by
// its hash. A newer resume approved before the send cancels it (approve again); a follow-up never attaches.
test('Sending: the first email about a job attaches the approved resume, exactly that file', async () => {
  const {createHash} = await import('node:crypto');
  const db = database(':memory:'), store = new Store(db); const t = MON10;
  store.enqueue('import', 'manual', 's', {title: 'Data Engineer', company: 'Acme', location: 'US', text: 'Python'}); await new Worker(store).run(store.claim('x')!); const jobId = store.jobs()[0].id;
  db.prepare("INSERT INTO contacts (id,job_id,company_key,name,email,relationship,source,created_at) VALUES ('c1',?,'acme','Jane','jane@acme.com','hiring_manager','user',1)").run(jobId);
  const pdfs: Record<string, Buffer> = {};
  const resume = (text: string, at: number) => { const b = Buffer.from(`%PDF-1.4 ${text}`), sha = createHash('sha256').update(b).digest('hex'); pdfs[sha] = b;
    db.prepare("INSERT INTO artifacts (id,job_id,pdf_sha256,tex_sha256,facts_sha256,author,gates_json,path,approved_at,created_at) VALUES (?,?,?,'t','f','manual','{}',?,?,?)").run(sha.slice(0, 8), jobId, sha, `artifacts/${sha}/`, at, at); return sha; };
  const draft = (id: string, subject: string | null) => db.prepare("INSERT INTO messages (id,job_id,contact_id,channel,direction,state,subject,body,created_at) VALUES (?,?,'c1','email','out','draft',?,'Hi Jane, short note.',?)").run(id, jobId, subject, t);
  const sentRaw: string[] = [];
  const get = async (url: string, init?: any) => url.startsWith('https://oauth2') ? {access_token: 'tok'} : url.endsWith('/messages/send') ? (sentRaw.push(Buffer.from(JSON.parse(init.body).raw, 'base64url').toString()), {id: 'g1', threadId: 't1'}) : {messages: []};
  const creds = () => ({account: 'me@gmail.com', secret: JSON.stringify({clientId: 'a', clientSecret: 'b', refreshToken: 'c'})});
  const deps = {get, now: () => t, readCreds: creds, sendCreds: creds, resume: (sha: string) => pdfs[sha] || null};
  const app = Fastify(); sendingRoutes(app, store, deps);
  const approve = async (m: string) => (await app.inject({method: 'POST', url: `/api/v1/messages/${m}/approve-send`, payload: {}})).json();
  const row = (id: string) => db.prepare('SELECT * FROM sends WHERE id=?').get(id) as any;
  try {
    await app.inject({method: 'PUT', url: '/api/v1/sending', payload: {mode: 'on'}});
    const old = resume('first', t - 2000); draft('m1', 'Data Engineer role');
    let a = await approve('m1'); assert.equal(a.attach_sha, old);
    // A newer resume is approved before it goes out: cancelled, not swapped.
    const newer = resume('second', t - 1000); db.prepare('UPDATE sends SET due_at=? WHERE id=?').run(t, a.id);
    await sendTick(store, deps); assert.equal(row(a.id).state, 'cancelled'); assert.equal(sentRaw.length, 0);
    a = await approve('m1'); assert.equal(a.attach_sha, newer); db.prepare('UPDATE sends SET due_at=? WHERE id=?').run(t, a.id);
    await sendTick(store, deps); assert.equal(row(a.id).state, 'sent');
    assert.match(sentRaw[0], /Content-Type: multipart\/mixed; boundary="studio-/);
    assert.match(sentRaw[0], /Content-Disposition: attachment; filename="\S+_Resume\.pdf"/);
    assert.ok(sentRaw[0].includes(pdfs[newer].toString('base64')), 'the approved file, intact');
    assert.match(sentRaw[0], /Content-Type: text\/plain; charset=UTF-8\r\nContent-Transfer-Encoding: 8bit\r\n\r\nHi Jane, short note\./);
    // The follow-up is a reply: no attachment.
    draft('m2', null);
    assert.equal((await approve('m2')).attach_sha, null);
  } finally { await app.close(); db.close(); }
});

test('Schedule preview, stale approval, explicit weekday time, retry and shared outbox', async () => {
  const db=database(':memory:'), store=new Store(db), app=Fastify();
  sendingRoutes(app,store,{now:()=>MON10,sendCreds:()=>null});
  try {
    db.exec(`INSERT INTO contacts (id,company_key,name,email,relationship,source,created_at)
      VALUES ('c','acme','Jane','jane@acme.com','hiring_manager','user',1);
      INSERT INTO messages (id,contact_id,channel,direction,state,subject,body,created_at)
      VALUES ('m','c','email','out','draft','Engineer role','Hello Jane',1);`);
    const url='/api/v1/messages/m/approve-send';
    const post=(payload:object)=>app.inject({method:'POST',url,payload});
    const preview=(await app.inject(url)).json();
    assert.equal(preview.to,'jane@acme.com');
    assert.equal((await app.inject('/api/v1/sends/outbox')).json().sends.length,0);
    db.exec("UPDATE messages SET body='Updated draft' WHERE id='m'");
    assert.equal((await post({expected:preview.snapshot})).statusCode,409);
    const next=(await app.inject(url)).json();
    const saturday=new Date(2026,10,14,12).getTime();
    assert.equal((await post({expected:next.snapshot,laterAt:saturday})).statusCode,422);
    const laterAt=MON10+DAY;
    const queued=(await post({expected:next.snapshot,laterAt})).json();
    assert.equal(queued.due_at,laterAt);
    assert.equal((await post({expected:next.snapshot,laterAt})).json().id,queued.id);
    const box=(await app.inject('/api/v1/sends/outbox')).json();
    assert.equal(box.mode,'off');
    assert.deepEqual(box.sends.map((s:any)=>s.id),[queued.id]);
    assert.equal((await app.inject({method:'POST',url:`/api/v1/sends/${queued.id}/cancel`,payload:{}})).statusCode,200);
    assert.equal((await app.inject('/api/v1/sends/outbox')).json().sends.length,0);
    // A sent email leaves the waiting list but shows under Sent in the last 7 days.
    db.prepare("UPDATE sends SET state='sent',sent_at=?,reason=NULL WHERE id=?").run(Date.now(),queued.id);
    assert.deepEqual((await app.inject('/api/v1/sends/outbox')).json().sent.map((s:any)=>s.id),[queued.id]);
  } finally {await app.close();db.close();}
});

// Startups prepared before you look (docs/STARTUPS.md phases 4 and 5): a personal address written in a hiring
// post or a lead's signal becomes a person (never a shared mailbox; the author only when the address is theirs);
// overnight, tomorrow's startups get the addresses on their own site, a brief when missing, and a draft to the person
// the playbook names, nothing sent; a no-job email attaches the resume bank's choice for its family.
import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {nameFromEmail, peopleInHand, prepareStartups} from '../../apps/server/src/startup-prep.ts';
import {attachmentFor, bankChoices, resumeBank} from '../../apps/server/src/sending.ts';
import {draftMessage, mailboxBlocked} from '../../apps/server/src/outreach.ts';
import {draftDue, hunterAuto, siteAddresses} from '../../apps/server/src/startup-prep.ts';

const DAY = 86_400_000;

test('Addresses in hand become people; overnight preparation; the resume bank', async () => {
  const db = database(':memory:'), store = new Store(db);
  try {
    assert.equal(nameFromEmail('yuvraj.singh@x.com'), 'Yuvraj Singh'); assert.equal(nameFromEmail('janedoe35@gmail.com'), 'janedoe35@gmail.com');
    const post = (id: string, author: string, text: string, d: object) => db.prepare(`INSERT INTO hiring_posts (id,site,post_id,url,author,headline,profile_url,text,captured_at,seen_at,status,details_json)
      VALUES (?,'linkedin',?,?,?,'Founder at Brightloop','https://www.linkedin.com/in/x',?,1,1,'hiring',?)`).run(id, id, `https://www.linkedin.com/posts/${id}`, author, text, JSON.stringify(d));
    post('p1', 'Jane Roe', 'Brightloop is hiring a data engineer in Austin, TX. Email jane@brightloop.example', {company: 'Brightloop', email: 'jane@brightloop.example', location: 'Austin, TX'});
    post('p2', 'Rick Recruiter', 'Hiring in Boston, MA for Qubit. Send your CV to sam.lee@qubit.example', {company: 'Qubit', email: 'sam.lee@qubit.example', location: 'Boston, MA'});
    post('p3', 'Hana', 'Hiring in Denver, CO. careers@cobalt.example', {company: 'Cobalt', email: 'careers@cobalt.example', location: 'Denver, CO'});
    post('p4', 'Ola', 'Hiring in Berlin. ola@berlinco.example', {company: 'BerlinCo', email: 'ola@berlinco.example', location: 'Berlin, Germany'});
    post('p5', 'Gus', 'Hiring in Seattle, WA.', {company: 'Nomail', email: 'gus@elsewhere.example', location: 'Seattle, WA'});
    db.prepare(`INSERT INTO targets (company_key,company,status,note,created_at,updated_at,signal_kind,signal_url,signal_text,signal_at)
      VALUES ('pond','Pond','researching','',1,1,'hiring','https://news.ycombinator.com/item?id=1','Pond | SF | Onsite. Email dylan@pond.example or jobs@pond.example.',?)`).run(Date.now());
    post('p6','Dylan','Hiring in Seattle, WA https://pond.fake.example/apply https://pond.example/jobs',
      {company:'Pond',location:'Seattle, WA'});
    assert.equal(peopleInHand(store).added, 4, 'Jane, Sam, Dylan, and Pond\'s jobs@ that its own post names');
    assert.equal((db.prepare("SELECT json_extract(details_json,'$.website') site FROM targets WHERE company_key='pond'").get() as any).site,
      'https://pond.example');
    const who = (email: string) => db.prepare('SELECT name, role, profile_url, source, company_key FROM contacts WHERE email=?').get(email) as any;
    assert.deepEqual(who('jane@brightloop.example'), {name: 'Jane Roe', role: 'Founder at Brightloop', profile_url: 'https://www.linkedin.com/in/x', source: 'post', company_key: 'brightloop'});
    assert.deepEqual({...who('sam.lee@qubit.example')}, {name: 'Sam Lee', role: null, profile_url: null, source: 'post', company_key: 'qubit'}, "a recruiter's address for someone else is that someone");
    assert.equal(who('dylan@pond.example')?.name, 'Dylan', 'an address in an HN comment');
    for (const e of ['careers@cobalt.example', 'ola@berlinco.example', 'gus@elsewhere.example']) assert.equal(who(e), undefined, `${e}: never added`);
    // A shared inbox the hiring post itself names is allowed, as the team; careers@ at a company with no
    // lead or size stays out.
    assert.deepEqual({...who('jobs@pond.example')}, {name: 'Pond team (jobs@)', role: 'Shared inbox', profile_url: null, source: 'post', company_key: 'pond'});
    assert.equal(peopleInHand(store).added, 0, 'running again adds no one twice');

    // Overnight: Acme (a startup on evidence, its site lists a person) and Pond are tomorrow's; a brief is built for
    // the one without; a draft is written to the person the playbook names.
    const now = new Date(2026, 11, 9, 21).getTime();
    db.prepare(`INSERT INTO targets (company_key,company,status,note,created_at,updated_at,signal_kind,signal_url,signal_text,signal_at,details_json)
      VALUES ('acme','Acme','researching','',1,1,'hiring','https://www.ycombinator.com/companies/acme','Hiring a data engineer: we are rebuilding our Airflow pipelines in Python and SQL.',?,?)`)
      .run(now - DAY, JSON.stringify({source: 'yc', website: 'https://acme.example', teamSize: 8}));
    db.prepare("INSERT INTO app_settings (key,value_json) VALUES ('startups-per-day','3')").run();
    const pages: Record<string, string> = {'https://acme.example/team': '<p>Mia Chen, CTO: <a href="mailto:mia@acme.example">mia@acme.example</a>; press@acme.example; hello@acme.example; friend@gmail.com</p>'};
    const briefs: string[] = [];
    const r = await prepareStartups(store, {now, hunt: null, get: async u => { if (!(u in pages)) throw new Error('404'); return {body: pages[u], url: u}; },
      brief: async (_s, company) => { briefs.push(company); }});
    // Acme has 8 people: its hello@ is kept as its shared inbox, but Mia, a person, is the one written to.
    assert.equal(who('hello@acme.example')?.role, 'Shared inbox'); assert.equal(who('press@acme.example'), undefined, 'press@ is never a way in');
    assert.equal(r.day, '2026-12-10', 'prepared for tomorrow');
    assert.ok(briefs.includes('Acme'));
    const mia = who('mia@acme.example'); assert.equal(mia?.source, 'site'); assert.equal(mia?.name, 'Mia');
    assert.equal(who('press@acme.example'), undefined); assert.equal(who('friend@gmail.com'), undefined, 'only addresses on their own domain');
    const prep = JSON.parse((db.prepare("SELECT details_json d FROM targets WHERE company_key='acme'").get() as any).d).prep;
    assert.equal(prep.siteFound, 2, 'Mia and the hello@ inbox'); assert.equal(prep.brief, 'built');
    const draft = db.prepare('SELECT m.channel, m.state, m.subject, m.job_id, c.email FROM messages m JOIN contacts c ON c.id=m.contact_id WHERE m.id=?').get(prep.draft) as any;
    assert.deepEqual(draft, {channel: 'email', state: 'draft', subject: 'Engineering at Acme', job_id: null, email: 'mia@acme.example'}, 'a hiring inquiry, not sent');
    assert.equal((db.prepare("SELECT count(*) n FROM sends").get() as any).n, 0, 'nothing queued to send');
    // Again: the site isn't read twice and the open draft is kept, not duplicated.
    const again = await prepareStartups(store, {now: now + 3600000, hunt: null, get: async () => { throw new Error('should not fetch'); }, brief: async () => {}});
    assert.equal(again.prepared, r.prepared);
    assert.equal((db.prepare("SELECT count(*) n FROM messages WHERE direction='out'").get() as any).n, (db.prepare("SELECT count(DISTINCT contact_id) n FROM messages WHERE direction='out'").get() as any).n);

    // The resume bank: a no-job email to Acme (its signal names a data engineer) attaches the data family's approved resume.
    store.enqueue('import', 'manual', 'x', {url: 'https://careers.other.example/jobs/1', title: 'Data Engineer', company: 'Other', location: 'Austin, TX', text: 'SQL. '.repeat(30)});
    const {Worker} = await import('../../apps/server/src/worker.ts'); await new Worker(store).run(store.claim('t')!);
    const jobId = store.jobs()[0].id;
    db.prepare("INSERT INTO artifacts (id,job_id,tex_sha256,pdf_sha256,facts_sha256,author,gates_json,path,approved_at,created_at) VALUES ('r1',?,'t','pdfsha','f','manual','{}','x/',5,1)").run(jobId);
    const m = db.prepare('SELECT job_id, contact_id FROM messages WHERE id=?').get(prep.draft) as any;
    assert.equal(attachmentFor(store, m), null, 'no bank resume chosen: none attached');
    db.prepare("INSERT INTO app_settings (key,value_json) VALUES ('resume-bank',?)").run(JSON.stringify({data: 'pdfsha', ai: 'not-approved'}));
    assert.deepEqual(resumeBank(store), {data: 'pdfsha'}, 'only approved resumes count');
    assert.equal(attachmentFor(store, m), 'pdfsha');
    const newer = db.prepare("INSERT INTO artifacts (id,job_id,tex_sha256,pdf_sha256,facts_sha256,author,gates_json,path,approved_at,created_at) VALUES (?,?,'t',?,'f','manual','{}','x/',?,1)");
    for (let i = 0; i < 200; i++) newer.run(`n${i}`, jobId, `sha${i}`, 100 + i);
    assert.equal(bankChoices(store)[0].sha, 'pdfsha', 'the one you chose is still listed after 200 newer ones');
    db.prepare("DELETE FROM artifacts WHERE id LIKE 'n%'").run();

    // A shared inbox is greeted as the team and asked to pass the note on; sending to it is allowed; to a big
    // company's hello@ it isn't.
    const inbox = (db.prepare("SELECT id FROM contacts WHERE email='hello@acme.example'").get() as any).id;
    const body = (db.prepare('SELECT body, subject FROM messages WHERE id=?').get(draftMessage(store, inbox, {intent: 'hiring_inquiry', channel: 'email'}, now).id) as any);
    assert.match(body.body, /^Hi Acme team, /); assert.match(body.body, /Could you pass this along to the person leading engineering hiring\?/);
    // An alum is told so first (STARTUP-FLOW phase 3).
    db.prepare("INSERT INTO contacts (id,name,role,email,relationship,source,created_at,company_key,company_name,mutual) VALUES ('al','Al Kim','Engineer','al@acme.example','public','user',1,'acme','Acme','school:Example State University')").run();
    const alum = (db.prepare('SELECT body FROM messages WHERE id=?').get(draftMessage(store, 'al', {intent: 'hiring_inquiry', channel: 'email'}, now).id) as any).body;
    assert.match(alum, /^Hi Al, I’m a fellow Example State University alum\. /);
    assert.equal(mailboxBlocked(store, 'hello@acme.example', 'acme'), false);
    assert.equal(mailboxBlocked(store, 'hello@bigco.example', 'bigco'), true);

    // Hunter on its own: for a pick whose best person has a full name and no address, within the month's lookups.
    db.prepare(`INSERT INTO targets (company_key,company,status,note,created_at,updated_at,signal_kind,signal_url,signal_text,signal_at,details_json)
      VALUES ('zed','Zed','researching','',1,1,'hiring','https://www.ycombinator.com/companies/zed','Hiring a data engineer: we are rebuilding our Airflow pipelines in Python and SQL.',?,?)`).run(now - 3600000, JSON.stringify({source: 'yc', teamSize: 6}));
    db.prepare("INSERT INTO contacts (id,name,role,profile_url,relationship,source,created_at,company_key,company_name) VALUES ('kz','Kim Zhou','CTO','https://www.linkedin.com/in/kimz','public','user',1,'zed','Zed')").run();
    db.prepare("INSERT INTO app_settings (key,value_json) VALUES ('hunter-auto',?)").run(JSON.stringify({perMonth: 1, used: 0, month: new Date(now).toISOString().slice(0, 7)}));
    const hunted: string[] = [];
    const hunt = async (cid: string) => { hunted.push(cid); db.prepare("UPDATE contacts SET email='kim@zed.example', email_status='confirmed' WHERE id=?").run(cid); return {found: true, email: 'kim@zed.example'}; };
    await prepareStartups(store, {now: now + 7200000, hunt, get: async () => { throw new Error('404'); }, brief: async () => {}});
    assert.deepEqual(hunted, []);
    assert.equal(hunterAuto(store, now).used, 0);
    db.prepare(`UPDATE targets SET signal_text=signal_text || ' https://zed.example/jobs',
      details_json=json_set(details_json,'$.siteCheckedAt',?) WHERE company_key='zed'`).run(now - 14*DAY);
    let retried = false;
    await prepareStartups(store, {now: now + 7200001, hunt, get: async url => {
      if (url==='https://zed.example/founders') retried=true;
      return {body:''};
    }, brief: async () => {}});
    assert.ok(retried,'empty site scans can be repeated after 14 days');
    assert.deepEqual(hunted, ['kz'], 'one lookup, for Kim');
    const zed = JSON.parse((db.prepare("SELECT details_json d FROM targets WHERE company_key='zed'").get() as any).d).prep;
    assert.equal(zed.hunter, "found Kim Zhou's email"); assert.ok(zed.draft, 'and the email is drafted for her');
    assert.equal(hunterAuto(store, now).used, 1);
    await prepareStartups(store, {now: now + 9000000, hunt, get: async () => { throw new Error('404'); }, brief: async () => {}});
    assert.equal(hunted.length, 1, 'the month\'s one lookup is used');
    db.prepare("UPDATE messages SET state='sent',sent_at=? WHERE id=?").run(now-10*DAY,zed.draft);
    assert.equal(draftDue(store,now),1);
    assert.equal(draftDue(store,now),0);
    assert.equal(await siteAddresses(store,'Zed','https://zed.example',async url=>({
      body:url.endsWith('/people') ? '<a href="mailto:ben%2Edoe%40zed.example">Ben</a>' : ''
    })),1);
  } finally { db.close(); }
});

test("A YC startup's founders come from its public YC page, once, and become the person to write to", async () => {
  const {ycFounders} = await import('../../apps/server/src/startup-prep.ts');
  const {startups} = await import('../../apps/server/src/startups.ts');
  const db = database(':memory:'), store = new Store(db), now = new Date(2026, 11, 18, 21).getTime();
  try {
    const page = 'https://www.ycombinator.com/companies/vapi';
    const data = {props: {company: {founders: [
      {full_name: 'Jordan Dearsley', title: 'Founder', linkedin_url: 'http://linkedin.com/in/jordandearsley'},
      {full_name: 'Nikhil  Gupta', title: 'CTO', linkedin_url: 'https://www.linkedin.com/in/nikhilro/?x=1'},
      {full_name: '', title: 'Nobody'}]}}};
    const html = `<div data-page="${JSON.stringify(data).replace(/&/g, '&amp;').replace(/"/g, '&quot;')}"></div>`;
    const fetched: string[] = [];
    const get = async (u: string) => { fetched.push(u); if (u === page) return {body: html, url: u}; throw new Error('404'); };
    assert.equal(await ycFounders(store, 'Vapi', 'https://www.linkedin.com/company/vapi', get), 0, 'only a YC company page');
    db.prepare(`INSERT INTO targets (company_key,company,status,note,created_at,updated_at,signal_kind,signal_url,signal_text,signal_at,details_json)
      VALUES ('vapi','Vapi','researching','',1,1,'hiring',?,'Vapi is hiring',?,'{"source":"yc","website":"https://vapi.ai","teamSize":12}')`).run(page, now - DAY);
    await prepareStartups(store, {now, hunt: null, get, brief: async () => {}});
    const people = db.prepare("SELECT name, role, profile_url, source FROM contacts WHERE company_key='vapi' ORDER BY name").all() as any[];
    assert.deepEqual(people.map(p => [p.name, p.role, p.profile_url]), [['Jordan Dearsley', 'Founder', 'https://www.linkedin.com/in/jordandearsley'], ['Nikhil Gupta', 'CTO', 'https://www.linkedin.com/in/nikhilro']]);
    const r = startups(store, now).find(x => x.key === 'vapi')!;
    assert.equal(r.person?.name, 'Nikhil Gupta', 'the CTO first at a small startup');
    assert.equal(JSON.parse((db.prepare("SELECT details_json d FROM targets WHERE company_key='vapi'").get() as any).d).prep.founders, 2);
    fetched.length = 0;
    await prepareStartups(store, {now: now + DAY, hunt: null, get, brief: async () => {}});
    assert.ok(!fetched.includes(page), 'read once, not every night');
    assert.equal((db.prepare("SELECT count(*) n FROM contacts WHERE company_key='vapi'").get() as any).n, 2, 'no copies');
  } finally { db.close(); }
});

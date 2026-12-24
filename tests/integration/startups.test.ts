// Startups (docs/STARTUPS.md phases 1–3): the daily list is topped up to the minimum from the best-ranked
// startups (big employers set aside), a skip brings the next, an unfinished one rolls over first; each startup's stage
// and playbook come from what Studio records (an application submitted, a note sent, a reply); follow-ups fall due on
// day 5 and day 12; the streak counts days with the minimum handled.
import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {dayOf, startOf, startupDay, startupRoutes, teamSize, whoFirst} from '../../apps/server/src/startups.ts';

const DAY = 86_400_000;

test('dayOf turns over at 6 AM; team sizes and who to write to', () => {
  assert.equal(dayOf(new Date(2026, 11, 10, 5, 59).getTime()), '2026-12-09', '5:59 AM still counts for the day before');
  assert.equal(dayOf(new Date(2026, 11, 10, 6, 0).getTime()), '2026-12-10');
  assert.equal(startOf('2026-12-10'), new Date(2026, 11, 10, 6).getTime());
  assert.equal(teamSize('11-50 employees'), 50); assert.equal(teamSize('about 1,200 people'), 1200); assert.equal(teamSize(null), null);
  const c = (id: string, role: string, x: object = {}) => ({id, name: id, role, email: `${id}@co.example`, profile_url: null, relationship: 'public', source: 'user', do_not_contact: 0, email_status: 'unverified', company_key: 'co', ...x});
  const people = [c('rec', 'Technical Recruiter'), c('cto', 'CTO'), c('ceo', 'Co-founder & CEO'), c('em', 'Engineering Manager')];
  assert.equal(whoFirst(people, 8)!.id, 'cto', 'under 15: a founder, the CTO first for engineering roles');
  assert.equal(whoFirst(people.filter(p => p.id !== 'cto'), 8)!.id, 'ceo', 'else another founder');
  assert.equal(whoFirst(people, 40)!.id, 'cto', '15–50: the engineering lead');
  assert.equal(whoFirst(people, 400)!.id, 'rec', 'over 50: the recruiter');
  assert.equal(whoFirst([...people, c('poster', 'Software Engineer', {source: 'post'})], 400)!.id, 'poster', 'the hiring post\'s author first');
  // Warm first (STARTUP-FLOW phase 3): a shared school, then a shared employer, before the post's author.
  const warm = [...people, c('poster', 'Software Engineer', {source: 'post'}), c('exco', 'Engineer', {mutual: 'company:Copperfern'}), c('alum', 'Engineer', {mutual: 'school:Example State University'})];
  assert.equal(whoFirst(warm, 8)!.id, 'alum'); assert.equal(whoFirst(warm.filter(x => x.id !== 'alum'), 8)!.id, 'exco');
  assert.equal(whoFirst([c('x', 'CEO', {do_not_contact: 1}), c('y', 'CEO', {email_status: 'bounced'})], 5), null, 'never Do not contact or bounced');
});

test('Daily list: ranked pick, skip, roll-over, playbook stages, follow-ups and streak', async () => {
  const db = database(':memory:'), store = new Store(db), app = Fastify();
  startupRoutes(app, store);
  try {
    const day1 = new Date(2026, 11, 9, 9).getTime();
    const lead = (key: string, company: string, signalAt: number | null, x = '') => db.prepare(`INSERT INTO targets (company_key,company,status,note,created_at,updated_at,signal_kind,signal_url,signal_text,signal_at)
      VALUES (?,?,'researching','',1,1,?,?,?,?)`).run(key, company, signalAt ? 'hiring' : null, signalAt ? `https://news.ycombinator.com/item?id=${key}` : null, signalAt ? `${company} is hiring. ${x}` : null, signalAt);
    // Acme has a fitting open role; the rest are hiring signals of different ages; Bigco files many visas.
    store.enqueue('import', 'manual', 'acme', {url: 'https://careers.acme.example/jobs/1', title: 'Software Engineer, New Grad', company: 'Acme', location: 'Boston, MA', text: 'Entry level. Python and SQL. '.repeat(10)});
    await new Worker(store).run(store.claim('t')!); const acmeJob = store.jobs()[0].id;
    lead('acme', 'Acme', day1 - DAY, 'A seed-funded startup.');
    // A post on LinkedIn that says nothing about the company being a startup: kept as a lead, set aside.
    db.prepare(`INSERT INTO targets (company_key,company,status,note,created_at,updated_at,signal_kind,signal_url,signal_text,signal_at)
      VALUES ('zeta','Zeta Bank','researching','',1,1,'hiring','https://www.linkedin.com/posts/x','Zeta Bank is hiring engineers.',?)`).run(day1 - DAY);
    // A paid coaching program's post with startup words (The Job Offer Accelerator): set aside, never picked.
    db.prepare(`INSERT INTO targets (company_key,company,status,note,created_at,updated_at,signal_kind,signal_url,signal_text,signal_at)
      VALUES ('coachco','Coachco','researching','',1,1,'hiring','https://www.linkedin.com/posts/y','Founding engineer roles at startups! Comment “Interested” and we will reach out.',?)`).run(day1 - DAY);
    lead('beta', 'Beta', day1 - 1 * DAY); lead('gamma', 'Gamma', day1 - 5 * DAY); lead('delta', 'Delta', day1 - 30 * DAY);
    lead('epsilon', 'Epsilon', day1 - 40 * DAY); lead('bigco', 'Bigco', day1 - 1 * DAY);
    db.prepare(`INSERT INTO sponsor_history (employer_key,fiscal_year,source,employer_name,filings,certified,titles_json,states_json,imported_at) VALUES ('bigco',2026,'q',?,400,400,'[]','{}',1)`).run('Bigco');
    db.prepare("INSERT INTO app_settings (key,value_json) VALUES ('startups-per-day','3')").run();
    // Beta has a founder with an email (+15), so it ranks above Gamma (fresher bands being equal past 48 h).
    db.prepare("INSERT INTO contacts (id,name,role,email,relationship,source,created_at,company_key,company_name) VALUES ('b1','Bo Founder','Founder & CEO','bo@beta.example','public','user',1,'beta','Beta')").run();

    let d = startupDay(store, day1);
    assert.deepEqual(d.today.map(r => r.key), ['acme', 'beta', 'gamma'], 'the minimum of 3, best first: a fitting role, then fresh signals with a person');
    assert.ok(d.setAside.some(r => r.key === 'bigco' && /large employer/.test(r.why!)), 'a big employer is set aside, not picked');
    assert.ok(d.setAside.some(r => r.key === 'zeta' && r.why === 'nothing says it is a startup'), 'no evidence: set aside');
    assert.ok(d.setAside.some(r => r.key === 'coachco' && /coaching program or recruiting agency/.test(r.why!)), 'a coaching program posting like an employer: set aside');
    const acme = d.today[0];
    assert.equal(acme.path, 'A'); assert.match(acme.steps[0].label, /^Apply: Software Engineer/); assert.equal(acme.steps[0].href, `#application/${acmeJob}`);
    assert.deepEqual(acme.reasons.slice(0, 2), ['startup: HN Who is hiring', '1 open role that fit you']);
    const beta = d.today[1];
    assert.equal(beta.path, 'B'); assert.equal(beta.steps[0].label, 'Email Bo Founder (Founder & CEO)'); assert.equal(beta.person?.id, 'b1');
    assert.equal(startupDay(store, day1 + 60_000).today.length, 3, 'looking again picks nothing more');

    // Skipping Gamma brings the next best (Delta); Gamma stays on the list, closed with its reason.
    const res = await app.inject({method: 'POST', url: '/api/v1/startups/gamma/skip', payload: {reason: 'not_hiring'}});
    assert.equal(res.statusCode, 200);
    db.prepare("UPDATE targets SET skipped_at=? WHERE company_key='gamma'").run(day1 + 1000); // the route stamps the real clock
    d = startupDay(store, day1 + 2000);
    assert.deepEqual(d.today.map(r => [r.key, r.stage]), [['acme', 'today'], ['beta', 'today'], ['delta', 'today'], ['gamma', 'closed']]);
    assert.equal(d.done, 0, "a skip isn't work done");

    // Acme: applied, then a note to someone there → its playbook is done and it waits for a reply.
    store.event(acmeJob, 'submitted', {evidence: 'user_report'});
    db.prepare("UPDATE job_events SET created_at=? WHERE kind='submitted'").run(day1 + 3000);
    db.prepare("INSERT INTO contacts (id,name,role,relationship,source,created_at,company_key,company_name,profile_url) VALUES ('a1','Ann','Engineering Manager','public','user',1,'acme','Acme','https://www.linkedin.com/in/ann')").run();
    const sent = (id: string, contact: string, at: number) => db.prepare("INSERT INTO messages (id,contact_id,channel,direction,state,body,created_at,sent_at) VALUES (?,?,'linkedin','out','sent','Hi',?,?)").run(id, contact, at, at);
    sent('m1', 'a1', day1 + 4000);
    // Beta: the email to the founder is sent.
    sent('m2', 'b1', day1 + 5000);
    d = startupDay(store, day1 + 6000);
    const st = Object.fromEntries(d.today.map(r => [r.key, r.stage]));
    assert.deepEqual(st, {delta: 'today', acme: 'waiting', beta: 'waiting', gamma: 'closed'}, 'open ones first, then handled');
    assert.equal(d.done, 2);

    // Next day: Delta wasn't done, so it rolls over first; the list is topped up with Epsilon, the last in the pool
    // (Bigco is never picked by rule).
    const day2 = day1 + DAY;
    d = startupDay(store, day2);
    assert.deepEqual(d.today.map(r => r.key), ['delta', 'epsilon'], 'roll-over first; Bigco and Zeta never picked');
    assert.equal(d.streak, 0, 'day 1 had 2 worked, below the minimum of 3');
    // A follow-up falls due on day 5 for Beta; a reply moves it to replied and stops follow-ups.
    d = startupDay(store, day1 + 5 * DAY + 6000);
    assert.ok(d.followups.some(r => r.key === 'beta' && r.nextDue?.label === 'First follow-up'));
    db.prepare("INSERT INTO messages (id,contact_id,channel,direction,state,body,created_at) VALUES ('m3','b1','email','in','received','Let us talk',?)").run(day1 + 5 * DAY + 7000);
    d = startupDay(store, day1 + 5 * DAY + 8000);
    assert.ok(!d.followups.some(r => r.key === 'beta')); assert.equal(d.inMotion.find(r => r.key === 'beta')?.stage, 'replied');

    // The API: the summary for Today, the setting's range, picking by hand.
    assert.equal((await app.inject({method: 'PUT', url: '/api/v1/startups/settings', payload: {perDay: 2}})).statusCode, 400, 'at least 3');
    assert.equal((await app.inject({method: 'PUT', url: '/api/v1/startups/settings', payload: {perDay: 7}})).json().perDay, 7);
    assert.equal((await app.inject({method: 'POST', url: '/api/v1/startups/gamma/pick', payload: {}})).statusCode, 409, 'a skipped one is not picked');
    assert.equal((await app.inject({method: 'POST', url: '/api/v1/startups/nobody/pick', payload: {}})).statusCode, 404);
    const sum = (await app.inject({method: 'GET', url: '/api/v1/startups/summary'})).json();
    assert.equal(sum.perDay, 7); assert.equal(typeof sum.done, 'number');
  } finally { await app.close(); db.close(); }
});

test('Streak: consecutive days with the minimum worked; skips are not work', () => {
  const db = database(':memory:'), store = new Store(db);
  try {
    db.prepare("INSERT INTO app_settings (key,value_json) VALUES ('startups-per-day','3')").run();
    const day = (n: number) => new Date(2026, 11, 1 + n, 10).getTime();
    let i = 0;
    // A picked startup worked that day: a note sent to its person.
    const worked = (d: number) => { const k = `c${i++}`;
      db.prepare(`INSERT INTO targets (company_key,company,status,note,created_at,updated_at,picked_on) VALUES (?,?,'researching','',1,1,?)`).run(k, k.toUpperCase(), dayOf(day(d)));
      db.prepare("INSERT INTO contacts (id,name,role,email,relationship,source,created_at,company_key) VALUES (?,?,'CTO',?,'public','user',1,?)").run(`p${k}`, `P ${k}`, `${k}@x.example`, k);
      db.prepare("INSERT INTO messages (id,contact_id,channel,direction,state,body,created_at,sent_at) VALUES (?,?,'email','out','sent','Hi',?,?)").run(`m${k}`, `p${k}`, day(d) + 1000, day(d) + 1000); };
    for (const [d, count] of [[0, 3], [1, 3], [2, 3], [3, 1]]) for (let k = 0; k < count; k++) worked(d);
    db.prepare(`INSERT INTO targets (company_key,company,status,note,created_at,updated_at,picked_on,skipped_at,skip_reason) VALUES ('s','S','skip','',1,1,?,?,'other')`).run(dayOf(day(3)), day(3) + 2000);
    const d = startupDay(store, day(3) + 5000);
    assert.equal(d.streak, 3, "three days in a row; today's isn't met yet");
    assert.equal(d.done, 1, 'one worked today; the skip is listed but not counted');
  } finally { db.close(); }
});

test('A pick not worked in 3 days goes back to the pool, rests 14 days, and is named that morning', () => {
  const db = database(':memory:'), store = new Store(db);
  try {
    db.prepare("INSERT INTO app_settings (key,value_json) VALUES ('startups-per-day','3')").run();
    const day = (n: number) => new Date(2026, 11, 1 + n, 9).getTime();
    // Five YC-style leads (evidence they're startups), best first by freshness.
    for (const [i, k] of ['a', 'b', 'c', 'd', 'e'].entries()) db.prepare(`INSERT INTO targets (company_key,company,status,note,created_at,updated_at,signal_kind,signal_url,signal_text,signal_at)
      VALUES (?,?,'researching','',1,1,'hiring',?,?,?)`).run(k, k.toUpperCase(), `https://news.ycombinator.com/item?id=${k}`, `${k} is hiring`, day(0) - (i + 1) * 60_000);
    // An agency picked by rule before the filter existed: it must not stay on the list forever.
    db.prepare(`INSERT INTO targets (company_key,company,status,note,created_at,updated_at,signal_kind,signal_url,signal_text,signal_at,picked_on)
      VALUES ('coach','Coach Careers Academy','researching','',1,1,'hiring','https://www.linkedin.com/posts/z','We place job seekers',?,?)`).run(day(0), dayOf(day(0)));
    let d = startupDay(store, day(0));
    assert.deepEqual(d.today.map(r => r.key).sort(), ['a', 'b', 'coach'], 'the old pick counts toward the 3');
    assert.equal(startupDay(store, day(2)).today.length, 3, 'two days unworked: still rolling over');
    d = startupDay(store, day(3));
    assert.deepEqual(d.returned.map(r => r.key).sort(), ['a', 'b', 'coach'], 'named on the morning they go back');
    assert.deepEqual(d.today.map(r => r.key).sort(), ['c', 'd', 'e'], 'fresh picks fill the list; the returned ones rest');
    assert.ok(d.setAside.some(r => r.key === 'coach'), 'the agency is set aside, not re-picked');
    assert.ok(d.pool.every(r => !['c', 'd', 'e'].includes(r.key)) && d.pool.some(r => r.key === 'a'), 'returned ones are back in the pool');
    assert.equal(startupDay(store, day(4)).returned.length, 0, 'named only that morning');
    // Past the 14-day rest, a returned lead may be picked again once the list has room.
    db.prepare("UPDATE targets SET status='skip', skip_reason='other' WHERE company_key IN ('c','d','e')").run();
    assert.ok(!startupDay(store, day(10)).today.some(r => r.key === 'a'), 'still resting on day 10');
    assert.ok(startupDay(store, day(17)).today.some(r => r.key === 'a'), 'picked again after 14 days');
  } finally { db.close(); }
});

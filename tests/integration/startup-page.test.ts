// The extension where you already are (docs/archive/STARTUP-FLOW.md phase 4): a page's address finds its startup (the
// site, the job board, a person's profile, its LinkedIn company page) with the next step; after you apply to a startup's
// job, who to tell, with an email draft that says you applied; nothing for a page that isn't a startup's.
import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {afterApply, startupForPage} from '../../apps/server/src/startup-prep.ts';

test('Startup for a page, and who to tell after applying', async () => {
  const db = database(':memory:'), store = new Store(db);
  try {
    store.enqueue('import', 'manual', 'acme', {url: 'https://jobs.ashbyhq.com/acme/1234', title: 'Data Engineer', company: 'Acme', location: 'Boston, MA', text: 'Entry level. Python, SQL and Airflow pipelines. '.repeat(8)});
    await new Worker(store).run(store.claim('t')!); const jobId = store.jobs()[0].id;
    db.prepare(`INSERT INTO targets (company_key,company,status,note,created_at,updated_at,signal_kind,signal_url,signal_text,signal_at,details_json)
      VALUES ('acme','Acme','researching','',1,1,'hiring','https://www.ycombinator.com/companies/acme','Hiring a data engineer: we are rebuilding our Airflow pipelines in Python and SQL.',?,?)`)
      .run(Date.now() - 86_400_000, JSON.stringify({source: 'yc', teamSize: 8, website: 'https://acme.example'}));
    db.prepare("INSERT INTO contacts (id,name,role,email,profile_url,relationship,source,created_at,company_key,company_name) VALUES ('mia','Mia Chen','CTO','mia@acme.example','https://www.linkedin.com/in/miachen','public','user',1,'acme','Acme')").run();
    for (const url of ['https://www.acme.example/about', 'https://jobs.ashbyhq.com/acme/999', 'https://www.linkedin.com/in/miachen/', 'https://www.linkedin.com/company/acme/'])
      assert.equal(startupForPage(store, url)?.key, 'acme', url);
    assert.equal(startupForPage(store, 'https://jobs.ashbyhq.com/other/1'), null, 'another company on the same job board');
    assert.equal(startupForPage(store, 'https://news.example/acme'), null);
    const s = startupForPage(store, 'https://www.linkedin.com/in/miachen')!;
    assert.equal(s.next, 'Apply to Data Engineer, then tell one person there.'); assert.equal(s.person?.name, 'Mia Chen');

    store.event(jobId, 'submitted', {evidence: 'confirmation_page'});
    const t = afterApply(store, jobId)!;
    assert.equal(t.company, 'Acme'); assert.equal(t.person?.name, 'Mia Chen'); assert.equal(t.draft?.channel, 'email');
    assert.match(t.draft!.body, /I just applied for the Data Engineer role at Acme\./, 'the email says you applied');
    assert.equal(afterApply(store, jobId)!.draft!.id, t.draft!.id, 'asked again: the same draft, not a second one');
    db.prepare("UPDATE messages SET state='sent', sent_at=? WHERE id=?").run(Date.now(), t.draft!.id);
    assert.equal(afterApply(store, jobId), null, 'once told, nothing to prompt');
  } finally { db.close(); }
});

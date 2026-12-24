// An ad's form is read on the employer's form (0 of 21 prepared LinkedIn jobs had their form read, though the
// resolver had found 5 employers' forms). Greenhouse by its identity from the employer link; any other page scanned at
// the employer link, never at LinkedIn.
import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {fetchForm, ghOf} from '../../apps/server/src/forms.ts';

test('an ad\'s form is read on the employer\'s form', async () => {
  const db = database(':memory:'), store = new Store(db);
  const add = async (company: string, url: string) => { store.enqueue('import', 'manual', company, {title: 'Data Engineer', company, location: 'Austin, TX', text: 'Python and SQL.', url});
    await new Worker(store).run(store.claim('t')!); return store.jobs().find(j => j.company === company)!.id; };
  try {
    const gh = await add('Air', 'https://www.linkedin.com/jobs/view/data-engineer-at-air-4447000901');
    assert.equal(ghOf(store, gh), null, 'a LinkedIn ad alone has no form to read');
    store.event(gh, 'employer_link', {url: 'https://job-boards.greenhouse.io/air/jobs/4071'});
    assert.deepEqual(ghOf(store, gh), {board: 'air', id: '4071'});
    const wd = await add('CVS Health', 'https://www.linkedin.com/jobs/view/data-engineer-at-cvs-4447000902');
    store.event(wd, 'employer_link', {url: 'https://cvshealth.wd1.myworkdayjobs.com/CVS_Health_Careers/job/IL/Data-Engineer_R1'});
    const scanned: string[] = [];
    await fetchForm(store, wd, undefined, undefined, async url => { scanned.push(url); return {url, fields: []} as any; });
    assert.deepEqual(scanned, ['https://cvshealth.wd1.myworkdayjobs.com/CVS_Health_Careers/job/IL/Data-Engineer_R1'], 'scanned at the employer form, not LinkedIn');
  } finally { db.close(); }
});

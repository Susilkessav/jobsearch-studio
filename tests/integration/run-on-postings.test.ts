// Postings handed over with their line breaks stripped (443 of 446 LinkedIn ads) or with bullets run together
// showed no asks: the requirements card, the match and triage all read lines. unglue gives the breaks back at headings,
// run-together sentences and bullets that start like an ask; prose and ordinary postings are left as they are. A job
// stored before the fix is repaired when Studio starts.
import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {unglue} from '../../apps/server/src/classify.ts';
import {requirements} from '../../apps/server/src/requirements.ts';

const RUN_ON = 'We are building a world of health around every individual, shaping a more connected and convenient experience for everyone we serve.' +
  'Position SummaryThis Data Engineer builds pipelines in JavaScript and TypeScript on GitHub.What You’ll BringExperience with Python and SQL in production' +
  'Proficiency with Airflow and dbtBachelor’s degree in Computer Science.Benefits & Perks:Medical, dental and vision for you and your family.';

test('run-on postings get their line breaks back', async () => {
  const lines = unglue(RUN_ON).split('\n');
  assert.ok(lines.includes('Position Summary') && lines.includes('What You’ll Bring'), lines.join(' | '));
  assert.ok(lines.includes('Experience with Python and SQL in production') && lines.includes('Proficiency with Airflow and dbt'), 'bullets run together');
  assert.ok(lines.some(l => l.includes('JavaScript and TypeScript on GitHub')), 'words with capitals inside are not split');
  const prose = 'We value people who care. '.repeat(20);
  assert.equal(unglue(prose), prose, 'prose with spaces is untouched');
  assert.equal(unglue('Requirements\nPython'), 'Requirements\nPython', 'short lines are untouched');

  const db = database(':memory:');
  try {
    let store = new Store(db);
    store.enqueue('import', 'manual', 'cvs', {title: 'Data Engineer', company: 'CVS Health', location: 'Boston, MA', text: RUN_ON});
    await new Worker(store).run(store.claim('t')!);
    const id = store.jobs()[0].id;
    assert.ok(requirements(store, id)!.required.length >= 2, 'an imported run-on posting shows its asks');
    // A job stored before the fix: its text as it was, repaired at the next start.
    const v = db.prepare('SELECT id, normalized_json n FROM job_versions WHERE job_id=?').get(id) as {id: string; n: string};
    db.prepare('UPDATE job_versions SET normalized_json=? WHERE id=?').run(JSON.stringify({...JSON.parse(v.n), description: RUN_ON}), v.id);
    assert.equal(requirements(new Store(db), id)!.required.length >= 2, true, 'repaired when Studio starts');
  } finally { db.close(); }
});

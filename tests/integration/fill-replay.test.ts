// Universal applying 0.9: the replay counted a form as complete when every field had some answer, so a wrong answer
// raised the score. It now returns every row, and against labelled forms counts wrong answers, answers missed, and
// blanks rightly left; a row with no label never counts as right. The forms and the person are made up.
import '../fixtures/answers/use-profile.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createApp} from '../../apps/server/src/api.ts';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {approvalKey, norm} from '../../apps/server/src/answers.ts';
import {fillReplay, scoreReplay, type Expected} from '../../apps/server/src/forms.ts';

test('replay: every row, and 0 wrong on the labelled forms; one wrong answer is counted as wrong', async () => {
  const set = JSON.parse(readFileSync('tests/fixtures/answers/labelled.json', 'utf8')), db = database(':memory:'), store = new Store(db), app = await createApp(store);
  const expected: Expected[] = [];
  try {
    for (const [q, a] of set.saved) db.prepare("INSERT INTO profile_answers (id,question_key,question_text,answer_text,source,confirmed,updated_at) VALUES (?,?,?,?,'user',1,1)").run(q, norm(q), q, a);
    for (const [q, a] of set.approvals) db.prepare('INSERT INTO auto_answers (question_key,question_text,answer_text,approved_at) VALUES (?,?,?,1)').run(approvalKey(q), q, a);
    for (const f of set.forms) {
      store.enqueue('import', 'manual', f.company, {url: `https://careers.example.com/${f.company}`, title: 'Data Engineer', company: f.company, location: 'Boston, MA', text: 'Python'});
      await new Worker(store).run(store.claim('t')!);
      store.event(store.jobs().find(j => j.company === f.company)!.id, 'form_schema', {ats: 'page', board: f.company, fetchedAt: Date.now(),
        fields: f.fields.map(({value, ...x}: any) => ({...x, type: x.options ? 'select' : 'text', required: true, section: 'question'}))});
      for (const x of f.fields) if ('value' in x) expected.push({form: f.company, field: x.id, value: x.value});
    }
    const r = await fillReplay(store), total = set.forms.flatMap((f: any) => f.fields).length;
    assert.equal(r.forms.flatMap(f => f.rows).length, total, 'every row, not only the open ones');
    const s = scoreReplay(r, expected);
    assert.deepEqual(s.wrong, []); assert.deepEqual(s.falseAbstentions, []);
    assert.deepEqual([s.right, s.rightlyBlank, s.unlabelled, s.missing.length], [expected.filter(e => e.value !== null).length, expected.filter(e => e.value === null).length, 1, 0]);
    assert.equal(s.right + s.rightlyBlank + s.unlabelled, total);

    // One label changed each way: a wrong value, a value where it should have asked, a blank it should have filled, a gone field.
    const change = (field: string, value: string | null) => scoreReplay(r, expected.map(e => e.field === field ? {...e, value} : e));
    assert.deepEqual(change('n6', 'Female').wrong.map(x => [x.field, x.sensitive]), [['n6', true]]);
    assert.deepEqual(change('n3', null).wrong.map(x => x.field), ['n3'], 'filled where it must ask is wrong, not extra credit');
    assert.deepEqual(change('n7', 'White').falseAbstentions.map(x => x.field), ['n7']);
    assert.deepEqual(change('c2', 'https://alex-sample-example.github.io').wrong.map(x => x.field), ['c2'], 'compared exactly');
    assert.deepEqual(scoreReplay(r, [{form: 'Northwind', field: 'gone', value: 'x'}]).missing, ['Northwind: gone'], 'a label that matches nothing is reported');
    assert.ok(!JSON.stringify(s).includes('alex@example.com') && !JSON.stringify(change('n6', 'Female')).includes('Male'), 'a score never holds a value');

    const shown = await app.inject({url: '/api/v1/insights/forms', headers: {host: '127.0.0.1:4328'}});
    assert.equal(shown.statusCode, 200); assert.ok(!shown.body.includes('alex@example.com') && !shown.body.includes('"rows"'), 'Insights shows counts only');
  } finally { await app.close(); db.close(); }
});

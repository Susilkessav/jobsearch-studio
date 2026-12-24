// E2: the hiring manager's read. The model's answer is used only when it scores every bullet 0-2 on all five points
// with a reason; then the 3 weakest are shown. A malformed answer is reported and the draft is never touched.
import test from 'node:test';
import assert from 'node:assert/strict';
import {judge, parseJudgement} from '../../apps/server/src/judge.ts';

const bullets = ['Cut failed loads 31% across 9 Airflow workflows by fixing a clock change.', 'Worked on data pipelines for the team.',
  'Modeled star-schema delivery tables in SQL for two teams.', 'Responsible for dashboards.', 'Helped with machine learning models.'];
const row = (i: number, n: number) => ({i, specific: n, hard: n, owned: n, result: n, reader: n, why: `bullet ${i} reason`});

test('the 3 weakest bullets are named, scored as the role reader, with one reason each', async () => {
  let asked = '';
  const r: any = await judge(bullets, 'data_engineer', async p => { asked = p; return {bullets: [row(0, 2), row(1, 0), row(2, 2), row(3, 1), row(4, 0)]}; });
  assert.equal(r.available, true);
  assert.deepEqual(r.weakest.map((w: any) => w.bullet), [bullets[1], bullets[4], bullets[3]]);
  assert.deepEqual([r.weakest[0].total, r.outOf, r.average], [0, 10, 5]);
  assert.match(r.weakest[0].why, /bullet 1 reason/);
  assert.match(asked, /Reader: a data engineering manager/, "the role guide's reader is who scores it");
  assert.match(asked, /Evidence: Match the posting's required responsibilities before preferred tools/,
    'the hiring-manager review receives the shared evidence rules too');
  assert.ok(bullets.every((b, i) => asked.includes(`${i}. ${b}`)));
});

test("an answer that isn't a full score is reported, never guessed at", async () => {
  assert.equal(parseJudgement({bullets: [row(0, 2)]}, bullets), null, 'a bullet left out');
  assert.equal(parseJudgement({bullets: bullets.map((_, i) => ({...row(i, 2), hard: 3}))}, bullets), null, 'a score out of range');
  assert.equal(parseJudgement({bullets: bullets.map((_, i) => ({...row(i, 1), why: ''}))}, bullets), null, 'no reason');
  assert.equal(parseJudgement('not json', bullets), null);
  const bad: any = await judge(bullets, 'data_engineer', async () => ({bullets: []}));
  assert.equal(bad.available, false);
  assert.match(bad.why, /nothing was changed/);
  const down: any = await judge(bullets, 'data_engineer', async () => { throw new Error('connect ECONNREFUSED'); });
  assert.match(down.why, /didn't answer \(connect ECONNREFUSED\)/);
});

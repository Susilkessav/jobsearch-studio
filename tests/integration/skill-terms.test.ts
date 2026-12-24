// Tools a posting asks for that your facts don't have are their own terms, so Keywords shows them as not yours
// ("Matched" no longer counts Datadog as your monitoring).
import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const {skillsIn} = createRequire(import.meta.url)('../../resume/kb/skill_dict.js');

test('observability tools are read from a posting as their own terms', () => {
  const t = skillsIn('Build full stack features; observability with Datadog, Prometheus and Grafana.');
  for (const x of ['full stack', 'observability', 'datadog', 'prometheus', 'grafana', 'monitoring']) assert.ok(t.has(x), x);
  assert.ok(!skillsIn('Monitored nightly runs and added alerting.').has('datadog'));
});

test('dashboards and evaluation are your own terms: only where the work built them', () => {
  const has = (text: string, term: string) => skillsIn(text).has(term);
  assert.ok(has('Plotted 12 months of loans in a Streamlit dashboard', 'dashboards'));
  assert.ok(has('Build dashboards in Tableau for stakeholders', 'dashboards'), 'a posting asking for dashboards');
  assert.ok(!has('Modeled star-schema delivery tables in SQL, feeding Power BI dashboards and ML models', 'dashboards'), 'feeding someone\'s dashboards is not building one');
  assert.ok(has('Designed a 10-analyzer evaluation harness', 'evaluation'));
  assert.ok(!has('Evaluate vendors and run performance evaluation', 'evaluation'), 'evaluating vendors is not evaluation work');
  const facts = createRequire(import.meta.url)('../../tests/fixtures/kb/facts.json').facts, skills = (id: string) => facts.find((f: any) => f.id === id).skills;
  assert.ok(skills('shelfwise.loans').includes('dashboards') && skills('tidewatch.levels').includes('dashboards') && skills('chefnotes.eval').includes('evaluation'));
});

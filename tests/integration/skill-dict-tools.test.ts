// Tools added to the skill dictionary from the stored postings: each is found the way postings write it, the
// ordinary-word ones only where they are names ("Swift" capitalized, not "swift delivery"), and every new term has a
// SKILLS row and a display name, so a resume can list it when your facts show it.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';

const require = createRequire(import.meta.url);
const {skillsIn, withImplied, SKILL_DICT} = require('../../resume/kb/skill_dict.js');
const has = (text: string) => [...skillsIn(text)].sort();

test('new tools are found as postings write them, ordinary words are not', () => {
  assert.deepEqual(has('Experience with Kotlin, Swift or SwiftUI'), ['kotlin', 'swift']);
  assert.deepEqual(has('We value swift delivery and guard rails'), [], 'lower-case "swift" is a word, not the language');
  assert.deepEqual(has('pandas, NumPy and JAX on CUDA'), ['cuda', 'jax', 'numpy', 'pandas']);
  assert.deepEqual(has('HTML/CSS, Angular or Vue.js'), ['angular', 'html/css', 'vue']);
  assert.deepEqual(has('GitLab CI pipelines'), ['ci/cd', 'git']);
  assert.deepEqual(has('Okta and OIDC'), ['oauth']);
  assert.deepEqual(has('ECS on Fargate, Helm charts, IAM roles'), ['ecs', 'helm', 'iam']);
  assert.deepEqual(has('RLHF and multimodal models from Hugging Face'), ['hugging face', 'multimodal', 'reinforcement learning']);
  assert.deepEqual(has('Elasticsearch over our data lake'), ['data lake', 'elasticsearch']);
  assert.ok(withImplied(['helm']).has('kubernetes') && withImplied(['ecs']).has('aws'), 'using Helm truthfully means Kubernetes is true too');
});

test('every new term has a SKILLS row and a display name', () => {
  const cat = JSON.parse(readFileSync('resume/kb/skill_categories.json', 'utf8'));
  const inRow = new Set(cat.rows.flatMap((r: any) => r.terms));
  for (const t of ['kotlin', 'ruby', 'swift', '.net', 'pandas', 'numpy', 'jax', 'cuda', 'reinforcement learning', 'multimodal', 'hugging face', 'streamlit',
    'html/css', 'angular', 'vue', 'iam', 'ecs', 'helm', 'ansible', 'serverless', 'elasticsearch', 'data lake']) {
    assert.ok(SKILL_DICT[t], `${t} is a dictionary term`); assert.ok(inRow.has(t), `${t} has a SKILLS row`); assert.ok(cat.display[t], `${t} has a display name`);
  }
});

// tools 20 or more stored postings name. None is in your facts, so each is its own term that can only show as not
// yours: never a spelling of something you do have, which a resume would then write in the posting's words.
test('tools added in December are found, and prove nothing your facts do not', () => {
  const added = ['autogen', 'bedrock', 'clickhouse', 'crewai', 'dagster', 'fivetran', 'opentelemetry', 'prefect', 'selenium', 'unity catalog', 'vertex ai', 'vllm', 'weaviate'];
  assert.deepEqual(has('AutoGen, Bedrock, ClickHouse, CrewAI, Dagster, Fivetran, OpenTelemetry, Prefect, Selenium, Unity Catalog, Vertex AI, vLLM or Weaviate'), added);
  const facts = Object.values(JSON.parse(readFileSync('tests/fixtures/kb/facts.json', 'utf8')).facts as Record<string, {skills?: string[]}>);
  const mine = withImplied(facts.flatMap(f => f.skills || []));
  assert.deepEqual(added.filter(t => mine.has(t)), []);
});

// The cover letter's claim check: 201 of 272 drafted letters failed C-28, so fixing one letter never ended the
// loop. A closing courtesy isn't a claim; everyday words aren't the posting's; a result told in other words with its own
// numbers is that fact's; a tail commenting on a claim isn't one. An invented claim still fails, and a refused one shows
// the closest fact's recorded wording.
import test from 'node:test';
import assert from 'node:assert/strict';
import {checkLetter} from '../../apps/server/src/cover.ts';

const JD = 'Software Engineer, Big Data, Tech Enablement. You will be building data pipelines, improving data quality and reliability through data analysis, with proficiency in Python, SQL and Spark. Recently we moved to Databricks.';
const fails = (text: string) => checkLetter(text, JD, 'ZipRecruiter', 'Software Engineer, Big Data, Tech Enablement').fails.filter(f => /C-28/.test(f));

test('true results in other words pass; a closing courtesy is not a claim', () => {
  assert.deepEqual(fails('I’d welcome the chance to discuss how my experience with data pipelines and infrastructure can support ZipRecruiter’s goals. Thank you for your time.'), []);
  assert.deepEqual(fails('At Copperfern, I also reduced failed loads by 31% across 9 Airflow workflows by identifying a daylight-saving shift as the cause and storing scan times in UTC, demonstrating my ability to improve data quality and reliability through data analysis.'), []);
  assert.deepEqual(fails('At Copperfern, I moved 7 PySpark data pipelines to Azure Synapse and Databricks, taking in 18M+ parcel scans a day, which shows my proficiency in data integration and Python.'), [], 'everyday words like "proficiency" are not borrowed claims');
});

test('an invented claim still fails, and names the closest fact', () => {
  const all = checkLetter('At Copperfern, I built a Kubernetes operator that cut cloud costs by 73% for 44 teams.', JD, 'ZipRecruiter', 'Engineer').fails.join(' ');
  assert.match(all, /C-01/, 'a number your facts do not have is refused');
  const summary = fails('At Copperfern, my work included leading the company-wide data governance council and setting its data strategy.');
  assert.equal(summary.length, 1);
  assert.match(summary[0], /Your closest fact says: "/);
});

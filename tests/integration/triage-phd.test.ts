// Postdocs and PhD-only reqs are skipped (an NREL postdoc scored APPLY 100/100); "MS or PhD" and "PhD preferred" stay open.
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {classify} from '../../apps/server/src/classify.ts';

const dir = mkdtempSync(join(tmpdir(), 'phd-'));
function verdict(title: string, body: string) {
  const f = join(dir, 'acme_jd.txt'); writeFileSync(f, `${title}\nAcme\nBoston, MA\n\n${body} Python, SQL, Spark, Airflow.`);
  let out = ''; try { out = execFileSync(process.execPath, ['resume/checks/jd_fit.js', f], {encoding: 'utf8'}); } catch (e: any) { out = e.stdout; }
  return JSON.parse(out).verdict;
}

test('postdoc and PhD-required postings are skipped; MS-or-PhD and PhD-preferred are not', () => {
  assert.equal(verdict('Postdoctoral Researcher - Data', 'Work on energy data.'), 'SKIP');
  assert.equal(verdict('Data Engineer', 'A PhD in Computer Science is required.'), 'SKIP');
  assert.notEqual(verdict('Data Engineer', 'MS or PhD required in a quantitative field.'), 'SKIP');
  assert.notEqual(verdict('Data Engineer', 'PhD preferred.'), 'SKIP');
  const role = {title: 'Postdoctoral Researcher - Machine Learning', description: '', location: 'Golden, CO'} as any;
  assert.equal(classify(role).seniority, 'out_of_scope');
});

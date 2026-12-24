// "Python, C++, or JavaScript": languages listed as alternatives are one ask, met by the proven one. Java and C++ were
// 231 of the 347 "reach out first" verdicts though the posting accepted Python, which the facts prove.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const {topAsks} = createRequire(import.meta.url)('../../resume/checks/jd_terms.js');

const FACTS = {facts: [{id: 'py', skills: ['python', 'sql']}], skills_only: {terms: []}};
const ask = (jd: string, term: string) => (topAsks(jd, FACTS) as {term: string; fact: string | null; via?: string}[]).find(a => a.term === term);

test('languages listed as alternatives are one ask', () => {
  const alt = ask('Requirements\nExperience writing Python, C++, or JavaScript.\nC++ in production.', 'c++');
  assert.deepEqual([alt?.fact, alt?.via], ['py', 'python']);
  assert.equal(ask('Requirements\nC++ and/or Python programming expertise.\nC++ daily.', 'c++')?.via, 'python');
  assert.equal(ask('Requirements\nStrong skills in Java or Python.\nJava services.', 'java')?.via, 'python');
  // Python and a C language: both asked, not alternatives.
  assert.equal(ask('Requirements\nUnderstanding of Python through college coursework, as well as C, C++, or C#.\nC++ C++', 'c++')?.fact, null);
  // A stack written with "and", and a slash inside another item, are not alternatives.
  assert.equal(ask('Requirements\nOur stack: C++, Python, Embedded Linux, and Javascript.\nC++ C++', 'c++')?.fact, null);
  assert.equal(ask('Requirements\nJava, Spring Boot/Spring MVC, Angular, REST APIs.\nPython scripts.\nJava Java', 'java')?.fact, null);
  // Only languages: "data warehouses, data lakes or software engineering" pairs nothing.
  assert.equal(ask('Requirements\nExperience with data lakes or Python.\ndata lakes data lakes', 'data lake')?.via, undefined);
});

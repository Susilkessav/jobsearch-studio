// "Upload CV/Resume" is the resume upload (Centennial's form read it as another document and attached no
// resume, 5 Fills). The server (forms.ts) and the filler read the label with the same rule.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {isResumeUpload} from '../../apps/server/src/forms.ts';

test('resume upload labels', () => {
  for (const yes of ['Upload CV/Resume', 'Resume/CV', 'Attach your resume', 'Upload Resume *', 'CV', 'Resume'])
    assert.equal(isResumeUpload('x', yes), true, yes);
  for (const no of ['Upload transcript', 'Resume summary', 'Cover letter', 'Upload a writing sample'])
    assert.equal(isResumeUpload('x', no), false, no);
  const server = readFileSync('apps/server/src/forms.ts', 'utf8').match(/\/\^\\s\*\(\(upload[^\n]*?\$\/i/)?.[0];
  assert.ok(server && readFileSync('extension/filler.js', 'utf8').includes(server), 'the filler uses the same rule');
});

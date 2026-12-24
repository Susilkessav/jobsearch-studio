// The answer sheet attaches your linked resume to the resume upload on every site, not only Greenhouse's #resume:
// Bioscope's Ashby form (_systemfield_resume) showed "Resume: put the PDF in data/documents/" though one was linked.
import test from 'node:test';
import assert from 'node:assert/strict';
import {isResumeUpload} from '../../apps/server/src/forms.ts';

test('the resume upload is recognised by its id on Greenhouse, Ashby and Lever, or by its label anywhere', () => {
  for (const id of ['resume', '_systemfield_resume', 'resume-upload-input']) assert.ok(isResumeUpload(id, 'Attach'), id);
  for (const label of ['Resume', 'Resume/CV', 'CV', 'Resume or CV', 'Resume *', 'Curriculum Vitae']) assert.ok(isResumeUpload('q_123', label), label);
  for (const label of ['Cover Letter', 'Transcript', 'Resume gap explanation', 'Portfolio']) assert.ok(!isResumeUpload('q_9', label), label);
});

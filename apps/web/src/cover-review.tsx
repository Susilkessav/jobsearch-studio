import React from 'react';
import {Preview} from './preview.tsx';

export const JOB_LETTER_SCOPE = 'This cover letter approval applies to this job.';

export function CoverAttachment({jobId, sha}: {jobId: string; sha: string}) {
  return <Preview src={`/api/v1/jobs/${encodeURIComponent(jobId)}/cover.pdf?sha=${encodeURIComponent(sha)}`} label="the cover letter"/>;
}

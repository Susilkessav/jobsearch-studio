import type {Store} from '../../apps/server/src/store.ts';

export function approveFixtureResume(store: Store, jobId: string) {
  store.db.prepare(`INSERT INTO artifacts (id,job_id,pdf_sha256,tex_sha256,facts_sha256,author,gates_json,path,created_at,approved_at)
    VALUES (?,?,'pdf','tex','facts','manual','{}','fixtures/resume',1,1)`).run(`resume-${jobId}`, jobId);
  store.event(jobId, 'resume_linked', {});
}

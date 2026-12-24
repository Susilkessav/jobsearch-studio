// Runs only on the Studio dashboard. Its "Show me" button asks for the employer's tab a run stopped on; background.js
// decides whether that is still the same page. Nothing else passes through here.
addEventListener('message', async e => {
  const m = e.data?.studioShow;
  if (e.source !== window || e.origin !== location.origin || typeof m?.jobId !== 'string' || typeof m?.runId !== 'string') return;
  const r = await chrome.runtime.sendMessage({studioShow: {jobId: m.jobId, runId: m.runId, field: typeof m.field === 'string' ? m.field : ''}}).catch(() => null);
  postMessage({studioShown: {jobId: m.jobId, ok: !!r?.ok}}, location.origin);
});

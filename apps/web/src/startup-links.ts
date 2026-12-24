export const startupHref = (key: string) => `#startups/${encodeURIComponent(key)}`;

export const startupApplicationHref = (jobId: string, key: string) =>
  `#application/${encodeURIComponent(jobId)}/startup/${encodeURIComponent(key)}`;

export function startupFromApplication(hash: string) {
  const [, , section, key] = hash.split('/');
  if (section !== 'startup' || !key) return null;
  try { return decodeURIComponent(key); } catch { return null; }
}

// The dashboard's one API call: JSON in and out, the server's error message as the thrown error.
// `key` sets an Idempotency-Key so a double-click imports once.
export async function call(path: string, method = 'GET', body?: unknown, key?: string) {
  const headers: Record<string, string> = key ? {'Idempotency-Key': key} : {};
  const init: RequestInit = method === 'GET' ? {headers} : {method, headers: {...headers, 'Content-Type': 'application/json'}, body: JSON.stringify(body ?? {})};
  const r = await fetch(`/api/v1${path}`, init);
  const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(d.error || d.message || `Request failed (${r.status}).`);
  if (method === 'GET') last.set(path, d);
  return d;
}
// The last answer to each GET: a section you return to shows it at once while it reloads, instead of a blank
// "Loading…" for every switch. The server still checks every action against the current data.
const last = new Map<string, any>();
export const remembered = (path: string) => last.get(path);

// Send when they read (docs/archive/STARTUP-FLOW.md phase 9, owner's decision): an email waits for the recipient's
// morning, Tuesday to Thursday 8–10 AM in their time zone, when their place is known (the job's location, else the
// company's from YC). Unknown or outside the US: your own sending window, as before. A guess at a zone is never made
// from a name alone: only a US state code or one of the cities below.
const ZONE: Record<string, string> = {};
for (const [zone, states] of Object.entries({
  'America/New_York': 'NY NJ MA PA DC VA MD GA FL NC SC OH MI CT RI NH ME VT DE WV IN KY',
  'America/Chicago': 'IL TX MN WI MO TN AL LA IA KS OK NE AR MS ND SD',
  'America/Denver': 'CO UT NM WY ID MT', 'America/Phoenix': 'AZ',
  'America/Los_Angeles': 'CA WA OR NV', 'America/Anchorage': 'AK', 'Pacific/Honolulu': 'HI'})) for (const s of states.split(' ')) ZONE[s] = zone;
const CITIES: [RegExp, string][] = [[/\b(new york|nyc|brooklyn|boston|washington,? d\.?c|atlanta|miami|philadelphia|pittsburgh)\b/i, 'America/New_York'],
  [/\b(chicago|austin|dallas|houston|minneapolis)\b/i, 'America/Chicago'], [/\b(denver|boulder|salt lake)\b/i, 'America/Denver'],
  [/\b(san francisco|bay area|palo alto|mountain view|menlo park|san jose|oakland|los angeles|san diego|seattle|portland)\b/i, 'America/Los_Angeles']];

export function zoneOf(place: string | null | undefined) {
  const t = String(place || ''); if (!t) return null;
  const state = /(?:^|,\s*|\s)([A-Z]{2})(?:\s*,\s*(?:USA|US|United States)|\s*$|\s*[;|·)])/.exec(t)?.[1];
  if (state && ZONE[state]) return ZONE[state];
  return CITIES.find(([re]) => re.test(t))?.[1] ?? null;
}
const parts = (t: number, zone: string) => { const f = new Intl.DateTimeFormat('en-US', {timeZone: zone, weekday: 'short', hour: 'numeric', hour12: false}).formatToParts(new Date(t));
  return {day: f.find(p => p.type === 'weekday')!.value, hour: Number(f.find(p => p.type === 'hour')!.value) % 24}; };
// The first moment at or after `t` that is Tue–Thu 8–10 AM in `zone`, in 15-minute steps (at most 8 days ahead).
export function morningIn(zone: string, t: number) {
  const ok = (x: number) => { const p = parts(x, zone); return ['Tue', 'Wed', 'Thu'].includes(p.day) && p.hour >= 8 && p.hour < 10; };
  if (ok(t)) return t;
  const step = 15 * 60_000; let x = Math.ceil(t / step) * step;
  for (let i = 0; i < 8 * 96; i++, x += step) if (ok(x)) return x;
  return t;
}

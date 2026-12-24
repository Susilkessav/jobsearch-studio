// Identity must be usable before the knowledge base and model modules initialize.
export const norm = (s: string) => String(s || '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
const SUFFIX = new Set(['inc', 'llc', 'ltd', 'co', 'corp', 'corporation', 'company', 'technologies', 'technology', 'labs', 'ai', 'hq']);
// "Distyl AI", "Distyl AI, Inc." and "distyl" are one company.
export const companyKey = (name: string) => { const w = norm(name).split(' ').filter(Boolean); const core = w.filter(x => !SUFFIX.has(x)); return (core.length ? core : w).join(' '); };

export const bareUrl = (u?: string | null) => (u || '').toLowerCase().replace(/^https?:\/\/(www\.)?/, '').replace(/[?#].*$/, '').replace(/\/+$/, '');

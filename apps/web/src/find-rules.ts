// Find, don't scroll (docs/archive/CALM-STUDIO.md): the sorting rules behind the long lists (People, Pipeline,
// Saved answers, Profile). Plain functions so they are tested without a browser; find.tsx draws them.

// Every word typed must appear somewhere in the row's text.
export const matches = (text: string, query: string) => {
  const t = text.toLowerCase();
  return query.toLowerCase().split(/\s+/).filter(Boolean).every(w => t.includes(w));
};

// A LinkedIn headline cut to the role: "Senior Talent Advisor @Twilio | Ex-Uber & Deloitte" → "Senior Talent Advisor".
export const shortRole = (headline?: string | null) => {
  const r = (headline || '').split(/\s[|•·–—]\s|\s\|\||\s@\s?|\s+at\s+/i)[0].trim();
  return r.length > 48 ? r.slice(0, 46).trimEnd() + '…' : r;
};

// Pipeline groups: this week, last week, then by month. Weeks start on Monday.
export function weekGroup(at: number, now = Date.now()) {
  const d = new Date(now); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - (d.getDay() + 6) % 7);
  const week = d.getTime(), day = 864e5;
  if (at >= week) return 'This week';
  if (at >= week - 7 * day) return 'Last week';
  return new Date(at).toLocaleDateString('en-US', {month: 'long', year: 'numeric'});
}

// Saved answers by topic. First match wins, so sponsorship comes before authorization.
const TOPICS: [string, RegExp][] = [
  ['Sponsorship & visa', /sponsor|visa|immigra/i],
  ['Work authorization', /authori[sz]|legally|eligib|citizen/i],
  ['Demographics (EEO)', /gender|race|ethnic|hispanic|latino|veteran|disab|pronoun|sexual|lgbt/i],
  ['Consent & marketing', /consent|marketing|sms|privacy|communicat|acknowledg|agree/i],
  ['Location & relocation', /locat|relocat|\bcity\b|country|address|zip|\bstate\b|office|remote|hybrid/i],
  ['Education', /degree|gpa|school|universit|major|graduat|bachelor|master/i],
  ['Salary', /salary|compensation|\bpay\b/i],
  ['Start date & notice', /\bstart|notice|availab/i],
  ['Links', /linkedin|github|website|portfolio|\burl\b/i],
  ['How you heard', /hear about|referr|source/i],
  ['Experience & skills', /experience|years|skill|proficien|familiar/i]];
export const topicOf = (question: string) => TOPICS.find(([, re]) => re.test(question))?.[0] || 'Other';

type Answer = {question_text: string; answer_text: string; confirmed: number | boolean; conflict?: string | null};
// Questions that mean the same thing share one row: same topic, same answer. Anything unconfirmed or in conflict
// is listed first, under "Check these", since it needs you.
export function groupAnswers<T extends Answer>(list: T[]) {
  const groups = new Map<string, Map<string, T[]>>();
  for (const a of list) {
    const topic = !a.confirmed || a.conflict ? 'Check these' : topicOf(a.question_text);
    const key = a.answer_text.trim().toLowerCase();
    const g = groups.get(topic) || new Map<string, T[]>(); groups.set(topic, g);
    g.set(key, [...(g.get(key) || []), a]);
  }
  const order = ['Check these', ...TOPICS.map(t => t[0]), 'Other'];
  return order.filter(t => groups.has(t)).map(topic => ({topic, count: [...groups.get(topic)!.values()].flat().length, rows: [...groups.get(topic)!.values()]}));
}

// Profile fields by what they are about; demographics are folded on screen.
export const profileGroup = (path: string) =>
  /^(name|location)\./.test(path) ? 'Name & contact' : /^experience\./.test(path) ? 'Work' : /^education\./.test(path) ? 'Education'
    : /^eeo\./.test(path) ? 'Demographics (EEO)' : 'Preferences';

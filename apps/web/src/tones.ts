// One accent colour for each part of a job's way, the same on every screen: what a colour means on Today is what it means
// in Pipeline, on the job and in the rings. Always beside a word, never the only sign. The colours are the --c-… tokens.
const TONES: Record<string, string> = {
  inbox: 'decide', // to pick
  preparing: 'prepare', // Studio is on it
  resume: 'review', needs: 'answer', ready: 'go', yourself: 'go', // your turn, warmer the closer it is to going out
  submitted: 'sent',
  interviewing: 'people', people: 'people', // someone to talk to
  held: 'rest', closed: 'rest', twin: 'rest', // nothing to do
};
export const tone = (stage?: string) => `tone-${TONES[stage || ''] || 'rest'}`;

// In the Jobs list nearly every row is at the same stage, so there the colour tells companies apart instead: one company
// keeps one colour, whatever the order or the filters.
const ALL = ['decide', 'people', 'review', 'sent', 'go', 'prepare', 'answer', 'rest'];
export const companyTone = (company: string) => `tone-${ALL[[...company.trim().toLowerCase()].reduce((n, c) => (n * 31 + c.codePointAt(0)!) % 9973, 7) % ALL.length]}`;

// Every date the dashboard shows, in one form: "Dec 14", "Dec 14, 3:00 PM", or "3:00 PM". The year is added only when it
// isn't this one. shared-pieces.test.ts fails on a date written any other way.
type When = number | string | Date;
const MD = {month: 'short', day: 'numeric'} as const, HM = {hour: 'numeric', minute: '2-digit'} as const;
const year = (d: Date) => d.getFullYear() === new Date().getFullYear() ? {} : {year: 'numeric'} as const;
export const dayOf = (t: When) => { const d = new Date(t); return d.toLocaleDateString(undefined, {...MD, ...year(d)}); };
export const dayTime = (t: When) => { const d = new Date(t); return d.toLocaleString(undefined, {...MD, ...year(d), ...HM}); };
export const clock = (t: When) => new Date(t).toLocaleTimeString(undefined, HM);
// Something due within days, or a run you are looking at now: the weekday says it sooner than a date.
export const weekdayTime = (t: When) => new Date(t).toLocaleString(undefined, {weekday: 'short', ...HM});
// A run's steps are seconds apart.
export const clockSeconds = (t: When) => new Date(t).toLocaleTimeString(undefined, {...HM, second: '2-digit'});

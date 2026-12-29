// What to know, on Today: what gets answers, what is in the way, what still has time to hear back, and this week's good
// news. One line and one button each, only from this person's own records, and nothing at all until there is something
// true to say. The totals are the ones Pipeline and Reports show.
import React from 'react';
import type {Counts} from './counts.tsx';
import {Row, Section} from './pieces.tsx';

const many = (n: number, one: string, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;
type Known = {key: string; title: string; say: string; href: string; go: string};
export type Facts = {insights?: any; counts?: Pick<Counts, 'stages'> | null; week?: {replies: number; interviews: number}; setup?: {name: string; href: string} | null};
// The stages that wait for you, and what one press there does.
const WAITS: [stage: string, one: string, more: string, say: string, go: string][] = [
  ['resume', 'resume waits for your approval', 'resumes wait for your approval', 'Each application can go on once you approve its resume.', 'Review'],
  ['needs', 'application needs you', 'applications need you', 'Each one says what is missing, often only an answer.', 'Open'],
  ['ready', 'application is ready to fill', 'applications are ready to fill', 'The resume is approved. Fill the form and send it.', 'Open'],
  ['yourself', 'application is yours to finish', 'applications are yours to finish', 'You apply for these on the employer’s own page.', 'Open']];
// Fewer than these say nothing yet: silence may only mean nobody wrote the answer down.
const ENOUGH = {messages: 50, applications: 20, waiting: 5};

export function known({insights: f, counts, week, setup}: Facts): Known[] {
  const out: Known[] = [], all = f?.all, old = f?.cohorts?.[14];
  if (week && (week.interviews || week.replies)) out.push({key: 'week', title: `${[week.interviews && many(week.interviews, 'interview'), week.replies && many(week.replies, 'reply', 'replies')].filter(Boolean).join(' and ')} this week`,
    say: 'From employers, since Monday.', ...(week.interviews ? {href: '#applications/interviewing', go: 'Open'} : {href: '#insights', go: 'See report'})});
  // First messages old enough to have an answer, over every channel, as Reports lists them. Rejections are said apart: they
  // are answers too, so this never claims that people answer more often than employers.
  const wrote = (f?.outreachByChannel || []).reduce((s: {n: number; answered: number}, c: any) => ({n: s.n + c.contacted, answered: s.answered + c.replied}), {n: 0, answered: 0});
  if (all?.n >= ENOUGH.applications && wrote.n >= ENOUGH.messages && wrote.answered / wrote.n > all.replied / all.n) out.push({key: 'answers', title: `People answer about ${Math.max(1, Math.round(wrote.answered / wrote.n * 100))} in 100 messages`,
    say: `${wrote.answered} of ${wrote.n} so far. Employers replied to ${all.replied} of ${many(all.n, 'application')}, plus ${many(all.rejected, 'rejection')}.${all.interview ? '' : ' No interviews yet.'}`, href: '#people', go: 'Message someone'});
  const [most] = WAITS.map(w => ({w, n: counts?.stages[w[0]] || 0})).sort((a, b) => b.n - a.n);
  if (setup && all && !all.n) out.push({key: 'way', title: `Next in Setup: ${setup.name}`, say: 'Finish Setup, so Studio can find jobs that fit you and fill in forms.', href: setup.href, go: 'Continue'});
  else if (most.n >= ENOUGH.waiting) { const [stage, one, more, say, go] = most.w; out.push({key: 'way', title: many(most.n, one, more), say, href: `#applications/${stage}`, go}); }
  if (all?.n >= ENOUGH.applications && old?.pending) out.push({key: 'time', title: `${many(old.pending, 'application')} can still hear back`,
    say: `Sent in the last 14 days.${old.n ? ` Of ${old.n} sent earlier, ${old.replied} got a recorded reply.` : ''}`, href: '#insights', go: 'See report'});
  return out;
}
export function WhatToKnow(facts: Facts) {
  const rows = known(facts);
  return rows.length ? <div className="know"><Section title="What to know">{rows.map(r => <Row key={r.key} title={r.title} say={r.say}><a className="row-go" href={r.href}>{r.go}</a></Row>)}</Section></div> : null;
}

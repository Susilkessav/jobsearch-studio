import React from 'react';
import {call} from './call.ts';

type Question = {label: string; type?: string; options?: string[]; maxLength?: number};
export function AnswerField({q, value, set}: {q: Question; value: string; set: (value: string) => void}) {
  if (q.options?.length) return <select aria-label={q.label} value={value} onChange={e => set(e.target.value)}>
    <option value="">Choose…</option>{q.options.map(o => <option key={o}>{o}</option>)}</select>;
  if (q.type === 'textarea') return <textarea aria-label={q.label} rows={3} maxLength={q.maxLength} value={value} onChange={e => set(e.target.value)}/>;
  return <input aria-label={q.label} maxLength={q.maxLength} value={value} onChange={e => set(e.target.value)}/>;
}

export function approveStandingAnswer(question: string, value: string) {
  return call('/auto/answers', 'PUT', {question, allow: true, everyForm: true, expectedValue: value.trim()});
}

export async function saveMatchingAnswers(ready: {q: Question & {key: string; sensitive?: boolean}; value: string}[],
  standing: Record<string, boolean>, scope: 'queued' | 'open') {
  const saved: string[] = [], left: string[] = [], notAllowed: string[] = [], failed: string[] = [];
  let jobs = 0;
  for (const {q, value} of ready) {
    try {
      const r = await call('/needs/answer', 'POST', {key: q.key, value, ...(scope === 'open' ? {all: true} : {})});
      saved.push(q.key); left.push(...r.left); jobs += r.saved;
      if (q.sensitive && standing[q.key]) await approveStandingAnswer(q.label, value)
        .catch(e => notAllowed.push(`${q.label}: ${e.message}`));
    } catch (e) { failed.push(`${q.label}: ${(e as Error).message}`); }
  }
  return {saved, left, notAllowed, failed, jobs};
}

export function StandingAnswerChoice({checked, set}: {checked: boolean; set: (checked: boolean) => void}) {
  return <label><input type="checkbox" checked={checked} onChange={e => set(e.target.checked)}/>
    Approve this answer for matching questions on future forms</label>;
}

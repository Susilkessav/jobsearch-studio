// The top of Today: how many applications went out today, how many are left to reach the goal, and the button to go on. Dark in
// both themes, so it reads as a stage and the colours glow. It never shows how much is waiting: a big pile puts people off,
// and the counts are at the side.
import React from 'react';
import {Rings, type Goal} from './rings.tsx';

const hello = (h = new Date().getHours()) => h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
// Full sentences with the real numbers, so someone here for the first time knows what they mean.
export function progress(apply?: {done: number; goal: number}): [string, string] {
  if (!apply) return ['Find a job and apply', 'Studio helps you with each step.'];
  const {done, goal} = apply, jobs = (n: number) => n === 1 ? 'application' : 'applications';
  if (!goal) return done > 0 ? [`${done} ${jobs(done)} sent today`, 'Studio helps you with each step.'] : progress();
  const left = goal - done;
  if (done <= 0) return ['No applications sent today', `Your goal is to send ${goal} ${jobs(goal)} a day.`];
  return left > 0 ? [`${done} of ${goal} applications sent today`, `Send ${left} more to reach your goal for today.`]
    : [`${done} ${jobs(done)} sent today`, 'Well done. You reached your goal for today.'];
}
export function Stage({goals, waiting, href, children}: {goals: Goal[]; waiting: boolean; href: string; children?: React.ReactNode}) {
  const [title, say] = progress(goals.find(g => g.key === 'apply'));
  return <section className="stage" aria-label="Studio now">
    <div className="stage-copy"><p className="stage-hello">{hello()}</p>
      <h2>{title}</h2>
      <p className="stage-next">{say}</p>
      <a className="stage-go" href={href}>{waiting ? 'Start' : 'Browse jobs'}</a>{children}</div>
    {goals.some(g => g.goal > 0) && <Rings goals={goals}/>}
  </section>;
}

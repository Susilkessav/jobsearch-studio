// Running day to day (docs/UNIVERSAL-APPLYING.md phase 9), under Settings → Auto-apply: what holds your open jobs back, why
// lane C picks as few as it does, and what a day's runs left to look at. Today shows one line only when there is something.
import {useEffect, useState} from 'react';
import {call} from './call.ts';
import {FoldRow, Row} from './pieces.tsx';

const HOLD: Record<string, [string, string]> = {
  form: ["Only a job board's ad", "Studio looks for the employer's own posting; apply on the employer's site until then"],
  proof: ['Nothing proves its form', 'Its link is not one posting of its own, so no run opens it'],
  resume: ['No resume to send yet', 'Press Apply on the job and Studio writes one'],
  approve: ['Resume waiting for your approval', 'Approve it in Review resumes'],
  limit: ['Company limit', 'Press Apply anyway on the job to send it too'],
  outreach: ['Waiting for outreach', 'Reach out, or run it now'],
  questions: ['Open questions', 'Answer them once and the next form fills them'],
  stopped: ['A run stopped on it', 'The job says on what'],
  site: ['You press Submit', 'Its site has not earned automatic submission'],
};
const LANE: Record<string, string> = {referral: 'the fit check says to get a referral', fit: 'fit under 60', no_ai: 'the posting forbids AI help', saved: 'you saved it, so it is yours',
  applied: 'already applied to that role', no_form: 'no form proven to be its own', site: 'its site does not submit by itself', choice: 'its other listing is yours to choose', started: 'already in your queue'};
type Names = Record<string, {company: string; title: string}>;
const Jobs = ({ids, all, names}: {ids: string[]; all: number; names: Names}) => <><ul>{ids.map(id => <li key={id}><a href={`#application/${id}`}>{names[id].company} · {names[id].title}</a></li>)}</ul>
  {all > ids.length && <p className="provenance">And {all - ids.length} more.</p>}</>;
const jobs = (n: number) => `${n} job${n === 1 ? '' : 's'}`;

export function HeldBack() {
  const [f, setF] = useState<any>(null);
  useEffect(() => { void call('/insights/flow').then(setF).catch(() => {}); }, []);
  if (!f) return null;
  const top = [...f.holds].sort((a: any, b: any) => b.jobs - a.jobs)[0], why = Object.entries(f.lane.why as Record<string, number>).sort((a, b) => b[1] - a[1]);
  return <FoldRow label="What holds jobs back" title={`What holds jobs back · ${f.open} open`} say={`${f.clear.jobs} have nothing in the way${top ? ` · most often: ${HOLD[top.key][0].toLowerCase()} (${top.jobs})` : ''}`}>
    <p className="provenance">Open jobs the fit check likes. A job can be held by several things; "only this" means fixing it is enough. 60 a day is a limit, not a target.</p>
    <div style={{overflowX: 'auto'}}><table><thead><tr><th scope="col">Held by</th><th scope="col">Jobs</th><th scope="col">Only this</th><th scope="col">What helps</th></tr></thead>
      <tbody>{f.holds.map((h: any) => <tr key={h.key}><th scope="row">{HOLD[h.key][0]}</th><td>{h.jobs}</td><td>{h.only}</td>
        <td><details><summary>{HOLD[h.key][1]}</summary><Jobs ids={h.ids} all={h.jobs} names={f.names}/></details></td></tr>)}</tbody></table></div>
    {f.ads.all > 0 && <p>For {f.ads.found} of the {f.ads.all} ads Studio found what may be the employer's own posting; it is its own job, and you choose one of the two.</p>}
    <h3>Picked by lane C</h3>
    <p>{jobs(f.lane.fresh)} posted in the last 48 hours; {f.lane.picked} fit{f.lane.picked === 1 ? 's' : ''} the rule now.{why.length > 0 && ` Not picked: ${why.map(([k, n]) => `${LANE[k]} (${n})`).join(', ')}.`}</p>
    {f.lane.byStudio.jobs > 0 && <details><summary>{jobs(f.lane.byStudio.jobs)} would fit the rule, but Studio had already queued {f.lane.byStudio.jobs === 1 ? 'it' : 'them'} for a resume</summary><Jobs ids={f.lane.byStudio.ids} all={f.lane.byStudio.jobs} names={f.names}/></details>}
  </FoldRow>;
}

export function DailyCheck() {
  const [d, setD] = useState<any>(null);
  useEffect(() => { void call('/insights/daily').then(setD).catch(() => {}); }, []);
  if (!d) return null;
  const n = d.items.length + d.paused.length, w = d.weeks;
  return <FoldRow label="Daily check" title="Daily check" say={n ? `${n} thing${n === 1 ? '' : 's'} to look at` : 'Nothing new since yesterday'}>
    {d.paused.map((p: any) => <p key={p.site}><strong>{p.site} is paused.</strong> {p.why}</p>)}
    {d.items.map((i: any) => <details key={i.key}><summary>{i.say}</summary><Jobs ids={i.ids} all={i.ids.length} names={d.names}/></details>)}
    <p className="provenance">The last {w.days} days: {w.runs} run{w.runs === 1 ? '' : 's'}, {w.wrong} with something you marked wrong, {w.twice} that may have been sent twice. You checked {w.checked} filled form{w.checked === 1 ? '' : 's'}; only a form you check can show a wrong answer.</p>
  </FoldRow>;
}

// Today: one line, only when the last day's runs left something new. What needs a decision is already a step of its own.
export function DailyRow() {
  const [n, setN] = useState(0);
  useEffect(() => { void call('/insights/daily').then(d => setN(d.items.filter((i: any) => /^(cause:|stuck|unconfirmed)/.test(i.key)).length)).catch(() => {}); }, []);
  return n ? <Row title={`Applying: ${n} new thing${n === 1 ? '' : 's'} to look at`} say="From the last day's automatic runs"><a className="row-go" href="#rules">See</a></Row> : null;
}

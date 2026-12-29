import React, {useEffect, useState} from 'react';
import {useLive} from './live.ts';
import {FoldRow, Section, SettingRow, Table} from './pieces.tsx';
import {dayOf, dayTime} from './dates.ts';

// Settings → System: which model each task uses, what may leave your Mac, the month's cap, and every call made.
const LEVELS: [string, string][] = [['off', 'Off: everything runs on your Mac'], ['public', 'Public text only: postings, company pages, page layouts'],
  ['everything', 'Everything: also your facts and answers']];
const usd = (n: number) => `$${n < 1 ? n.toFixed(3) : n.toFixed(2)}`;
export function AIModels() {
  const [d, setD] = useState<any>(null), [msg, setMsg] = useState(''), [sent, setSent] = useState<any>(null);
  // An error answer (an older server) hides the panel instead of breaking Settings.
  const load = () => fetch('/api/v1/models').then(r => r.json()).then(x => { if (Array.isArray(x?.tasks)) setD(x); }).catch(() => {});
  useEffect(() => { void load(); }, []);
  useLive(load, undefined, 3000); // a benchmark run's progress and results
  const put = async (body: object) => { setMsg(''); const r = await fetch('/api/v1/models', {method: 'PUT', headers: {'content-type': 'application/json'}, body: JSON.stringify(body)});
    if (!r.ok) setMsg((await r.json().catch(() => ({}))).error || 'Not saved.'); await load(); };
  const [running, setRunning] = useState('');
  const bench = async (kind: string, model: string) => { setRunning(`${kind}|${model}`); setMsg('');
    try { const r = await fetch('/api/v1/models/bench', {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({kind, model})}); const x = await r.json();
      if (!r.ok) setMsg(x.error || 'The benchmark did not run.');
      else setMsg(kind === 'answers' ? `${x.passed ? 'Passed' : 'Failed'}: on the ${x.open.cases} questions the rules leave for you, ${x.open.right} right, ${x.open.wrong} wrong (${x.open.sureWrong} while sure), ${x.open.asks} asked you. On all ${x.cases}: ${x.hosted.right} right; the rules ${x.rules.right}.`
        : `${x.passed ? 'Passed' : 'Failed'}: ${x.letters.map((l: any) => `${l.company} ${l.fails.length ? `failed (${l.fails[0]})` : 'passed'}`).join('; ')}.`); }
    finally { setRunning(''); await load(); } };
  if (!d) return null;
  const blocked = (t: any) => t.model !== 'local' && (d.level === 'off' || (t.personal && d.level !== 'everything'));
  return <Section title="AI models" say={<>Every task runs on your local model unless you choose a hosted one here. A hosted call reserves its largest cost first;
      past the cap, without a key, or if it fails, it runs locally. A task that sends your facts or answers moves only after the model passes its
      benchmark here (answers: your answered questions replayed, judged on the ones the rules leave for you; writing: three cover letters through the letter checks; outreach: three jobs' templates through the outreach checks; resume: two drafts polished through the resume checks).</>}>
    <SettingRow name="What may leave your Mac"><select aria-label="What may leave your Mac" value={d.level} onChange={e => void put({level: e.target.value})}>{LEVELS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></SettingRow>
    <SettingRow name="Monthly cap" say={<>Background work stops using hosted models for the day at {usd(d.cap / 5)}</>}>$<input className="short" aria-label="Monthly cap: $" type="number" min={0} max={1000} step={5} defaultValue={d.cap} onBlur={e => void put({cap: Number(e.target.value)})}/>
      {' '}· spent this month <strong>{usd(d.spent)}</strong> · today {usd(d.today || 0)}
      {d.perApplication != null && <> · {usd(d.perApplication)} per application ({d.submitted} sent)</>}{d.reused > 0 && <> · {d.reused} answers reused free</>}</SettingRow>
    <SettingRow name="Key">{d.key ? 'Saved in Keychain' : <>Not saved: <code>security add-generic-password -U -s {d.keyService} -a pollinations -w</code></>}</SettingRow>
    <h3>Which model does each task</h3>
    {d.tasks.map((t: any) => <SettingRow key={t.id} name={t.label} say={`Sends ${t.personal ? 'your facts or answers' : 'public text'}`}>
      <select aria-label={`Model for ${t.label}`} value={t.model} onChange={e => void put({task: t.id, model: e.target.value})}><option value="local">Your Mac (local)</option>
        {d.models.map((m: any) => <option key={m.id} value={m.id}>{m.id} (${m.in} / ${m.out} per million tokens)</option>)}</select>
      {blocked(t) && <p>Runs locally until the level allows {t.personal ? 'your facts and answers' : 'public text'} to leave your Mac.</p>}
      {t.bench && t.model !== 'local' && <p>{t.benchResult ? <>{t.benchResult.passed ? 'Passed' : 'Failed'} the {t.bench} benchmark ({dayOf(t.benchResult.at)}){!t.benchResult.passed ? ': stays local' : ''}. </> : <>Stays local until it passes the {t.bench} benchmark. </>}
        <button className="text-button" disabled={!!running} onClick={() => void bench(t.bench, t.model)}>{running === `${t.bench}|${t.model}` ? 'Running…' : 'Run the benchmark (about a cent)'}</button></p>}
    </SettingRow>)}
    {msg && <p role="alert">{msg}</p>}
    {d.benchQuestions?.length > 0 && <FoldRow lazy label="The last answers benchmark" title="The last answers benchmark, question by question" say={d.benchQuestions[0].model}>
      <p className="provenance">Your answer to each wording was held out; "asked you" means it didn't pick. A pick it was sure of (0.9 or more) would have filled without you.</p>
      <Table><thead><tr><th scope="col">Question</th><th scope="col">Your answer</th><th scope="col">Rules</th><th scope="col">Model (sure)</th></tr></thead>
        <tbody>{d.benchQuestions[0].questions.map((q: any, i: number) => { const bad = (x: string | null) => x != null && x !== q.yours;
          return <tr key={i}><th scope="row">{q.label}</th><td>{q.yours}</td><td style={{color: bad(q.rules) ? 'var(--bad-ink)' : undefined}}>{q.rules ?? 'asked you'}</td>
            <td style={{color: bad(q.model) ? 'var(--bad-ink)' : undefined}}>{q.model ? `${q.model} (${q.sure})` : 'asked you'}</td></tr>; })}</tbody></Table></FoldRow>}
    {d.recent.length > 0 && <FoldRow lazy label="Last calls" title={`Last ${d.recent.length} calls`}><ul>{d.recent.map((c: any) => <li key={c.id}>
      {dayTime(c.at)} · {c.task || 'other'} · {c.provider === 'cloud' ? `${c.model}, ${c.tokens_in} in / ${c.tokens_out} out, ${usd(c.cost_usd)}` : 'local'}{c.note ? ` · ${c.note}` : ''}
      {c.hasSent ? <> · <button className="text-button" onClick={() => void fetch(`/api/v1/models/calls/${c.id}`).then(r => r.json()).then(setSent)}>what was sent</button></> : null}</li>)}</ul></FoldRow>}
    {sent?.sent && <details open><summary>Sent for {sent.task} to {sent.model}</summary><pre className="description">{sent.sent}</pre></details>}
  </Section>;
}

// The full report over Today, so reading it doesn't lose your place. It is the page under Settings → Reports, unchanged.
// It moves by transform and opacity only, which stay smooth while the report loads; the panel keeps one height for that too.
import React, {useLayoutEffect, useRef} from 'react';
import {Insights} from './insights.tsx';

export function ReportDialog({close}: {close: () => void}) {
  const ref = useRef<HTMLDialogElement>(null), leaving = useRef(false);
  useLayoutEffect(() => { const d = ref.current!; d.showModal(); return () => d.close(); }, []);
  // Goes out the way it came, then closes: at once when there is no motion to wait for (Reduce Motion).
  const leave = () => {
    const d = ref.current; if (!d || leaving.current) return;
    leaving.current = true; d.classList.add('leaving');
    void Promise.allSettled(d.getAnimations({subtree: true}).filter(a => (a as CSSAnimation).animationName?.startsWith('report-')).map(a => a.finished)).then(close);
  };
  return <dialog ref={ref} className="report-dialog" aria-labelledby="report-title" onCancel={e => { e.preventDefault(); leave(); }}
    onClick={e => { if (e.target === e.currentTarget || (e.target as HTMLElement).closest('a[href="#today"]')) leave(); }}>
    <div className="report-panel"><header><h2 id="report-title">Full report</h2>
      <button className="report-close" aria-label="Close report" onClick={leave}><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button></header>
      <div className="report-body"><Insights/></div></div>
  </dialog>;
}

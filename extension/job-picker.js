// Shared by the LinkedIn overlay and side panel so searching and confirming a job behave alike.
(() => {
  // The side panel and page button share the owner's job choice for this company during this browser session.
  globalThis.studioLinkedInJob = (company, jobId) => !company || !globalThis.chrome?.runtime?.sendMessage ? Promise.resolve({}) :
    chrome.runtime.sendMessage({studioLinkedInJob: {company, ...(jobId ? {jobId} : {})}}).then(r => r || {}, () => ({}));
  globalThis.studioJobPicker = ({jobs, value = '', onChange, suggested = [], find}) => {
    // find(q): more of your jobs from Studio for what you type (a job just imported wasn't in the list given).
    let extra = [], asked = '', timer;
    const el = (tag, text, css = '') => {
      const e = document.createElement(tag); e.textContent = text;
      if (['button', 'input'].includes(tag)) {
        e.onfocus = () => { e.style.outline = '2px solid #007a43'; e.style.outlineOffset = '2px'; };
        e.onblur = () => { e.style.outline = ''; };
      }
      e.style.cssText = `all:initial;box-sizing:border-box;font:13px -apple-system,system-ui,sans-serif;color:#0b0c0b;${css}`;
      return e;
    };
    const root = el('div', '', 'display:block;min-width:0;width:100%;'); root.value = value;
    const summary = el('button', '', 'display:block;width:100%;text-align:left;white-space:normal;overflow-wrap:anywhere;cursor:pointer;border:1px solid #e4e6e4;border-radius:14px;padding:11px 14px;background:#fff;');
    summary.type = 'button'; summary.setAttribute('aria-expanded', 'false');
    const panel = el('div', '', 'display:block;margin-top:6px;padding:12px;border:1px solid #e4e6e4;border-radius:14px;background:#fff;'); panel.hidden = true; panel.style.display = 'none';
    const search = el('input', '', 'display:block;width:100%;padding:9px 14px;border:1px solid #c9cdca;border-radius:999px;');
    search.placeholder = 'Search company, role, or paste job link…'; search.setAttribute('aria-label', 'Search jobs');
    const filters = el('div', '', 'display:flex;flex-wrap:wrap;gap:6px;margin:8px 0;');
    const results = el('div', '', 'display:block;max-height:260px;overflow-y:auto;');
    const count = el('div', '', 'display:block;color:#555;margin:6px 0;'); count.setAttribute('role', 'status');
    let filter = suggested.length ? 'Suggested' : jobs.some(j => j.active) ? 'Saved & in progress' : 'All jobs', pending = value;
    const updateSummary = () => {
      const j = [...jobs, ...extra].find(j => j.jobId === root.value);
      summary.textContent = j ? `${j.company}\n${j.title}\n${j.location || ''} · ${j.status || ''} · Change` : 'Choose a job…';
      summary.style.whiteSpace = 'pre-line';
    };
    const close = () => { panel.hidden = true; panel.style.display = 'none'; summary.setAttribute('aria-expanded', 'false'); summary.focus(); };
    const draw = () => {
      for (const b of filters.children) b.setAttribute('aria-pressed', String(b.textContent === filter));
      const terms = search.value.toLowerCase().trim().split(/\s+/).filter(Boolean);
      const all = [...jobs, ...extra.filter(x => !jobs.some(j => j.jobId === x.jobId))];
      const found = all.filter(j => extra.includes(j) && filter === 'All jobs' || (filter === 'All jobs' || (filter === 'Suggested' ? suggested.includes(j.jobId) : j.active)) &&
        terms.every(t => `${j.company} ${j.title} ${j.location || ''} ${j.url || ''}`.toLowerCase().includes(t)));
      results.replaceChildren(); count.textContent = `${found.length} jobs${found.length ? '' : ' — try All jobs or another search'}`;
      for (const j of found) {
        const b = el('button', '', 'display:block;width:100%;text-align:left;white-space:normal;cursor:pointer;padding:10px 12px;border:1px solid #e4e6e4;border-radius:12px;margin-bottom:6px;background:#fff;');
        b.type = 'button'; b.setAttribute('aria-pressed', String(j.jobId === pending));
        if (j.jobId === pending) { b.style.background = '#e2f8ec'; b.style.borderColor = '#007a43'; }
        for (const [tag, text, css] of [['strong', j.company, 'font-weight:600;'], ['div', j.title, ''], ['div', [j.location, j.status, j.templateReady && 'Template ready', j.reason].filter(Boolean).join(' · '), 'color:#555;font-size:12px;']]) b.append(el(tag, text, `display:block;overflow-wrap:anywhere;${css}`));
        b.onclick = () => { pending = j.jobId; apply.disabled = false; draw(); apply.focus(); }; results.append(b);
      }
    };
    for (const name of ['Suggested', 'Saved & in progress', 'All jobs']) {
      const b = el('button', name, 'cursor:pointer;padding:5px 11px;border-radius:999px;background:#f4f5f4;'); b.type = 'button';
      b.onclick = () => { filter = name; draw(); }; filters.append(b);
    }
    const apply = el('button', 'Use this job', 'display:inline-block;cursor:pointer;padding:8px 16px;background:#00ff81;color:#0b0c0b;font-weight:600;border-radius:999px;margin-top:8px;'); apply.type = 'button'; apply.disabled = !pending;
    apply.onclick = () => { if (onChange?.(pending) === false) return; root.value = pending; updateSummary(); close(); root.dispatchEvent(new Event('change')); };
    const cancel = el('button', 'Cancel', 'cursor:pointer;padding:7px;'); cancel.type = 'button'; cancel.onclick = close;
    summary.onclick = () => { panel.hidden = !panel.hidden; panel.style.display = panel.hidden ? 'none' : 'block'; summary.setAttribute('aria-expanded', String(!panel.hidden)); pending = root.value; apply.disabled = !pending; draw(); if (!panel.hidden) search.focus(); };
    search.onchange = e => e.stopPropagation();
    search.oninput = () => { if (search.value.trim()) filter = 'All jobs'; draw();
      const q = search.value.trim(); clearTimeout(timer);
      if (find && q.length >= 2 && q !== asked) timer = setTimeout(async () => { asked = q; const more = await find(q).catch(() => []);
        if (search.value.trim() === q) { extra = more; draw(); } }, 250); };
    panel.onkeydown = e => { if (e.key === 'Escape') { e.preventDefault(); close(); } };
    panel.append(search, filters, count, results, apply, cancel); root.append(summary, panel); updateSummary(); return root;
  };
})();

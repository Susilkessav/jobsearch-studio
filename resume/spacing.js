// Spend spare height on line spacing after the final wording has passed its checks.
function fitResumeSpacing(stretch, result, renderAt, max = 1.5) {
  let step = result.pageFill < 85 ? 0.08 : 0.02; // a page with much room left takes bigger steps: each one is a build
  while (result.ok && result.pages === 1 && result.pageFill < 97 && stretch < max) {
    const next = Math.min(max, +(stretch + step).toFixed(2));
    const trial = renderAt(next);
    if (!trial.ok || trial.pages !== 1 || trial.pageFill < result.pageFill) { if (step === 0.02) break; step = 0.02; continue; }
    stretch = next;
    result = trial;
    if (result.pageFill >= 85) step = 0.02;
  }
  return { stretch, result };
}

module.exports = { fitResumeSpacing };

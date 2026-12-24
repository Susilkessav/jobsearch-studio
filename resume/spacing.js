// Spend spare height on line spacing after the final wording has passed its checks.
function fitResumeSpacing(stretch, result, renderAt) {
  while (result.ok && result.pages === 1 && result.pageFill < 97 && stretch < 1.5) {
    const next = Math.min(1.5, +(stretch + 0.02).toFixed(2));
    const trial = renderAt(next);
    if (!trial.ok || trial.pages !== 1 || trial.pageFill < result.pageFill) break;
    stretch = next;
    result = trial;
  }
  return { stretch, result };
}

module.exports = { fitResumeSpacing };

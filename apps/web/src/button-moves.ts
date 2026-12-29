// A button moves the way it means, once, when you press it. `data-do` says what a button does: go is the
// page's one green button, the rest are grey (style.css). Other buttons are known by their first word. One listener for the whole page, and only transform and opacity
// move, so it costs nothing until a press.
export type Does = 'go' | 'skip' | 'dismiss' | 'later' | 'snooze' | 'again' | 'copy' | 'save';
const WORDS: Record<string, Does> = {save: 'save', unsave: 'save', approve: 'go', done: 'go', yes: 'go', start: 'go', continue: 'go', skip: 'skip', dismiss: 'dismiss', remove: 'skip', no: 'skip',
  later: 'later', next: 'later', snooze: 'snooze', pause: 'snooze', retry: 'again', try: 'again', refresh: 'again', reload: 'again', regenerate: 'again', rebuild: 'again', undo: 'again', copy: 'copy'};
const MOVES: Record<Does, [Keyframe[], number]> = {
  // Do it: pressed in, then springs up.
  go: [[{transform: 'scale(1)'}, {transform: 'scale(.92)', offset: .25}, {transform: 'scale(1.05)', offset: .6}, {transform: 'scale(1)'}], 420],
  // Not this one: tossed to the left.
  skip: [[{transform: 'none', opacity: 1}, {transform: 'translateX(-14px) rotate(-5deg)', opacity: .55, offset: .4}, {transform: 'none', opacity: 1}], 420],
  // Let it go: sinks. On a step card the whole card then drops (pieces.tsx).
  dismiss: [[{transform: 'none', opacity: 1}, {transform: 'translateY(10px)', opacity: .5, offset: .45}, {transform: 'none', opacity: 1}], 420],
  // Move on: slides forward.
  later: [[{transform: 'none'}, {transform: 'translateX(12px)', offset: .4}, {transform: 'none'}], 420],
  // Let it sleep: rocks slowly.
  snooze: [[{transform: 'none'}, {transform: 'rotate(-4deg)', offset: .25}, {transform: 'rotate(3deg)', offset: .55}, {transform: 'rotate(-1.5deg)', offset: .8}, {transform: 'none'}], 700],
  // Once more: turns over.
  again: [[{transform: 'perspective(400px) rotateX(0)'}, {transform: 'perspective(400px) rotateX(360deg)'}], 560],
  // Keep it: drops into its place with a small bounce.
  save: [[{transform: 'none'}, {transform: 'translateY(-6px) scale(1.04)', offset: .3}, {transform: 'translateY(3px) scale(.97)', offset: .65}, {transform: 'none'}], 440],
  // Take a copy: lifts off and lands.
  copy: [[{transform: 'none'}, {transform: 'translateY(-7px)', offset: .4}, {transform: 'none'}], 380],
};
export function moveButtons() {
  // Before the button's own work, which may take it off the page or stop the click there (the Deck does).
  document.addEventListener('click', e => {
    const b = (e.target as Element).closest?.<HTMLElement>('button,a[data-do]');
    if (!b || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const does = (b.dataset.do as Does | undefined) || WORDS[(b.textContent || '').trim().toLowerCase().split(/[^a-z]/)[0]];
    if (!does || !MOVES[does]) return;
    const [frames, duration] = MOVES[does];
    b.getAnimations().filter(a => a.id.startsWith('press-')).forEach(a => a.cancel());
    b.animate(frames, {duration, easing: 'cubic-bezier(.22,1,.36,1)', id: `press-${does}`});
  }, true);
}

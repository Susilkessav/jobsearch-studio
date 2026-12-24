// A page kept behind a job or dialog must never act on that screen's keys.
export function workspaceShortcut(e: KeyboardEvent) {
  return !e.defaultPrevented && !e.repeat && !e.metaKey && !e.ctrlKey && !e.altKey
    && !/^#(?:application|review)\//.test(location.hash)
    && !(e.target as HTMLElement)?.closest('input, textarea, select, button, a, [contenteditable], dialog, [role="dialog"]')
    && !document.querySelector('dialog[open], .palette, .folio');
}

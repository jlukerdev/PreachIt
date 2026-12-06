// Arrow-key movement through a set of links or buttons that would otherwise
// be dozens of Tab stops (chapter strips, verse ribbons): only one item is
// tabbable; ←/→ (↑/↓), Home and End move focus between items marked
// [data-roving]. The tabbable item is the current one ([aria-current]), else
// the first.

function items(node: HTMLElement): HTMLElement[] {
  return [...node.querySelectorAll<HTMLElement>('[data-roving]')];
}

function reset(node: HTMLElement) {
  const list = items(node);
  const current = list.find((el) => el.getAttribute('aria-current')) ?? list[0];
  for (const el of list) el.tabIndex = el === current ? 0 : -1;
}

export function roving(node: HTMLElement) {
  function keydown(event: KeyboardEvent) {
    const target = (event.target as HTMLElement).closest<HTMLElement>('[data-roving]');
    if (!target || event.metaKey || event.ctrlKey || event.altKey) return;
    const list = items(node);
    const index = list.indexOf(target);
    let next = -1;
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') next = Math.min(index + 1, list.length - 1);
    else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') next = Math.max(index - 1, 0);
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = list.length - 1;
    if (next < 0) return;
    event.preventDefault();
    for (const el of list) el.tabIndex = -1;
    list[next].tabIndex = 0;
    list[next].focus();
  }
  // Leaving the group: the current item is the Tab stop again
  function focusout(event: FocusEvent) {
    if (!node.contains(event.relatedTarget as Node | null)) reset(node);
  }
  const observer = new MutationObserver(() => {
    if (!node.contains(document.activeElement)) reset(node);
  });
  reset(node);
  observer.observe(node, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-current'] });
  node.addEventListener('keydown', keydown);
  node.addEventListener('focusout', focusout);
  return {
    destroy() {
      observer.disconnect();
      node.removeEventListener('keydown', keydown);
      node.removeEventListener('focusout', focusout);
    },
  };
}

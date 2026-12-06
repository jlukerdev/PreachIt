// Keyboard movement through result lists (search results, passage hits):
// each result has one button marked [data-hit="<sermon id>"]. ↑/↓, Home and
// End move to another result and select it (like the Sermons table);
// ⌘↵ / Ctrl+↵ opens the result's document; ↑ on the first result hands
// focus back (to the search field, say).

export interface ResultKeysOptions {
  /** open the sermon's document */
  onopen?: (id: number) => void;
  /** ↑ from the first result */
  onexit?: () => void;
}

export function resultButtons(node: HTMLElement): HTMLElement[] {
  return [...node.querySelectorAll<HTMLElement>('[data-hit]')];
}

export function resultKeys(node: HTMLElement, options: ResultKeysOptions = {}) {
  let opts = options;
  function keydown(event: KeyboardEvent) {
    const target = (event.target as HTMLElement).closest<HTMLElement>('[data-hit]');
    if (!target || event.altKey || event.shiftKey) return;
    const mod = event.metaKey || event.ctrlKey;
    if (event.key === 'Enter' && mod) {
      event.preventDefault();
      opts.onopen?.(Number(target.dataset.hit));
      return;
    }
    if (mod) return;
    const list = resultButtons(node);
    const index = list.indexOf(target);
    let next = -1;
    if (event.key === 'ArrowDown') next = Math.min(index + 1, list.length - 1);
    else if (event.key === 'ArrowUp') {
      if (index === 0 && opts.onexit) {
        event.preventDefault();
        opts.onexit();
        return;
      }
      next = Math.max(index - 1, 0);
    } else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = list.length - 1;
    if (next < 0 || next === index) {
      if (next === index) event.preventDefault();
      return;
    }
    event.preventDefault();
    list[next].focus();
    list[next].scrollIntoView?.({ block: 'nearest' });
    list[next].click();
  }
  node.addEventListener('keydown', keydown);
  return {
    update(next: ResultKeysOptions) {
      opts = next;
    },
    destroy() {
      node.removeEventListener('keydown', keydown);
    },
  };
}

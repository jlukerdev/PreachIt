<!--
  The 66 books as small squares, shaded by how many sermons cite each (one
  hue, light to dark; uncited books are empty), Old Testament then New.
  Each square opens the book in Scriptures; its name and count are its
  tooltip and accessible name.
-->
<script lang="ts">
  import { bookHref } from '../scripture-links';
  import { plural } from '../format';
  import type { BookStat } from '../types';

  let { books }: { books: BookStat[] } = $props();

  const max = $derived(Math.max(1, ...books.map((b) => b.sermonCount)));
  const heat = (n: number) => (n <= 0 ? 0 : 12 + Math.round((Math.min(n, max) / max) * 88));
  const testaments = $derived([
    { key: 'OT', label: 'Old Testament', books: books.filter((b) => b.testament === 'OT') },
    { key: 'NT', label: 'New Testament', books: books.filter((b) => b.testament === 'NT') },
  ]);
  const describe = (b: BookStat) => (b.sermonCount ? `${b.name}: ${plural(b.sermonCount, 'sermon')}` : `${b.name}: not cited`);
</script>

<div class="coverage">
  {#each testaments as t (t.key)}
    <div class="testament">
      <p class="label">{t.label} <span class="tabular">{t.books.filter((b) => b.sermonCount).length}/{t.books.length}</span></p>
      <ul class="grid" aria-label={t.label}>
        {#each t.books as book (book.id)}
          <li>
            <a class="cell" class:zero={!book.sermonCount} href={bookHref(book.id)} title={describe(book)} aria-label={describe(book)} style:--heat="{heat(book.sermonCount)}%"></a>
          </li>
        {/each}
      </ul>
    </div>
  {/each}
</div>

<style>
  .coverage {
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
  }
  .label {
    font-size: var(--text-12);
    color: var(--text-secondary);
    margin-bottom: var(--space-1);
  }
  .grid {
    list-style: none;
    display: grid;
    /* 20px squares 24px apart: the WCAG 2.2 target-size spacing exception */
    grid-template-columns: repeat(auto-fill, 20px);
    gap: 4px;
  }
  .cell {
    display: block;
    width: 20px;
    height: 20px;
    border-radius: 3px;
    background: color-mix(in srgb, var(--accent) var(--heat), var(--bg-surface));
    border: 1px solid color-mix(in srgb, var(--accent) var(--heat), var(--border-default));
  }
  .cell.zero {
    background: transparent;
    border-color: var(--border-default);
  }
  .cell:hover {
    border-color: var(--text-primary);
  }
</style>

<!--
  The 66 books in canonical order, Old and New Testament, each shaded by how
  many sermons cite it; books never cited are dimmed (coverage gaps). Each
  cell opens the book's page.
-->
<script lang="ts">
  import HeatCell from '../components/HeatCell.svelte';
  import { bookHref } from '../scripture-links';
  import { plural } from '../format';
  import type { BookStat } from '../types';

  let { books }: { books: BookStat[] } = $props();

  const max = $derived(Math.max(1, ...books.map((b) => b.sermonCount)));
  const testaments = $derived([
    { key: 'OT', title: 'Old Testament', books: books.filter((b) => b.testament === 'OT') },
    { key: 'NT', title: 'New Testament', books: books.filter((b) => b.testament === 'NT') },
  ]);
  const describe = (b: BookStat) =>
    b.sermonCount
      ? `${b.name}: ${plural(b.sermonCount, 'sermon')} cite it${b.mainCount ? `, ${b.mainCount} as a main text` : ''}`
      : `${b.name}: not cited yet`;
</script>

<div class="testaments">
  {#each testaments as t (t.key)}
    <section aria-labelledby="testament-{t.key}">
      <h2 id="testament-{t.key}">
        {t.title}
        <span class="subtle tabular">{t.books.filter((b) => b.sermonCount).length} of {t.books.length} books cited</span>
      </h2>
      <ul class="grid">
        {#each t.books as book (book.id)}
          <li>
            <HeatCell value={book.sermonCount} {max} label={book.name} href={bookHref(book.id)} title={describe(book)}>
              <span class="visually-hidden">{describe(book)}</span>
              <span class="name" aria-hidden="true">{book.name}</span>
              <span class="counts tabular" aria-hidden="true">
                {#if book.sermonCount}
                  <span>{book.sermonCount}</span>
                  {#if book.mainCount}<span class="main">· {book.mainCount} main</span>{/if}
                {:else}
                  <span>—</span>
                {/if}
              </span>
            </HeatCell>
          </li>
        {/each}
      </ul>
    </section>
  {/each}
</div>

<style>
  .testaments {
    display: flex;
    flex-direction: column;
    gap: var(--space-6);
  }
  h2 {
    display: flex;
    align-items: baseline;
    gap: var(--space-2);
    font-size: var(--text-14);
    margin: 0 0 var(--space-3);
  }
  h2 .subtle {
    font-size: var(--text-12);
    font-weight: var(--weight-regular);
  }
  .grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(124px, 1fr));
    gap: var(--space-2);
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .name {
    font-size: var(--text-13);
    font-weight: var(--weight-medium);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .counts {
    font-size: var(--text-12);
    display: flex;
    gap: var(--space-1);
  }
  .main {
    opacity: 0.85;
  }
</style>

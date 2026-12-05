<!--
  Sermons per year as a small bar chart (one series, so no legend: the card
  title names it). Every year from the first to the last is shown, empty
  ones too. Each bar is a link to that year's sermons (its count is what the
  click lists), named for screen readers; the count shows on hover or focus,
  and stays visible for the busiest and the latest year.
-->
<script lang="ts">
  import { plural } from '../format';

  interface Props {
    years: Array<{ year: number; count: number }>;
    hrefFor: (year: number) => string;
  }

  let { years, hrefFor }: Props = $props();

  const filled = $derived.by(() => {
    if (!years.length) return [];
    const counts = new Map(years.map((y) => [y.year, y.count]));
    const first = years[0].year;
    const last = years[years.length - 1].year;
    // Gaps are filled (a quiet year shows as one), unless a stray date (a
    // typo such as 0224) would spread the chart over centuries: then only
    // the years with sermons
    if (last - first + 1 > Math.max(40, years.length * 2)) return years.map((y) => ({ year: y.year, count: y.count }));
    return Array.from({ length: last - first + 1 }, (_, i) => ({ year: first + i, count: counts.get(first + i) ?? 0 }));
  });
  const max = $derived(Math.max(1, ...filled.map((y) => y.count)));
  const busiest = $derived(filled.reduce((best, y) => (y.count > best.count ? y : best), { year: 0, count: -1 }).year);
  const latest = $derived(filled.at(-1)?.year);
  // Label every year when they fit, else every other one (and the last)
  const step = $derived(filled.length > 14 ? 2 : 1);
</script>

<ul class="bars" aria-label="Sermons per year">
  {#each filled as y, i (y.year)}
    {@const pinned = y.year === busiest || y.year === latest}
    <li>
      <a class="column" href={hrefFor(y.year)} aria-label="{y.year}: {plural(y.count, 'sermon')}" title="{y.year}: {plural(y.count, 'sermon')}">
        <!-- the year first, then the count: the visible text in the order of the name (WCAG 2.5.3); the grid places them -->
        <span class="year tabular" aria-hidden="true">{i % step === 0 || y.year === latest ? y.year : ''}</span>
        <span class="value tabular" class:pinned aria-hidden="true">{y.count}</span>
        <span class="bar" class:empty={y.count === 0} style:height="{(y.count / max) * 100}%"></span>
      </a>
    </li>
  {/each}
</ul>

<style>
  .bars {
    list-style: none;
    display: flex;
    align-items: stretch;
    gap: 2px;
    height: 156px;
  }
  li {
    flex: 1 1 0;
    max-width: 48px;
    min-width: 0;
    display: flex;
  }
  .column {
    flex: 1;
    display: grid;
    grid-template-rows: 18px 1fr 18px;
    color: inherit;
    text-decoration: none;
    border-radius: var(--radius-sm);
  }
  .column > .bar {
    grid-row: 2;
    align-self: end;
    width: 100%;
    min-height: 0;
    background: var(--accent);
    border-radius: 4px 4px 0 0;
    transition: background var(--motion-fast) var(--ease-standard);
  }
  .column {
    position: relative;
  }
  .column::after {
    /* the baseline */
    content: '';
    grid-row: 2;
    grid-column: 1;
    align-self: end;
    height: 1px;
    background: var(--border-default);
  }
  .bar,
  .column::after {
    grid-column: 1;
  }
  .bar.empty {
    height: 0;
  }
  .value {
    grid-row: 1;
    text-align: center;
    font-size: var(--text-11);
    color: var(--text-secondary);
    visibility: hidden;
  }
  .value.pinned,
  .column:hover .value,
  .column:focus-visible .value {
    visibility: visible;
  }
  .column:hover .bar,
  .column:focus-visible .bar {
    background: var(--accent-hover);
  }
  .year {
    grid-row: 3;
    text-align: center;
    font-size: var(--text-11);
    color: var(--text-tertiary);
    padding-top: var(--space-1);
    white-space: nowrap;
  }
</style>

<!-- A year range (From/To); either end may be open (null). -->
<script lang="ts">
  import Select from './Select.svelte';

  interface Props {
    label: string;
    years: number[];
    from?: number | null;
    to?: number | null;
    onchange?: (range: { from: number | null; to: number | null }) => void;
  }

  let { label, years, from = $bindable(null), to = $bindable(null), onchange }: Props = $props();

  const ANY = '';
  const sorted = $derived([...years].sort((a, b) => a - b));
  const fromOptions = $derived([
    { value: ANY, label: 'Any' },
    ...sorted.filter((y) => to === null || y <= to).map((y) => ({ value: String(y), label: String(y) })),
  ]);
  const toOptions = $derived([
    { value: ANY, label: 'Any' },
    ...sorted.filter((y) => from === null || y >= from).map((y) => ({ value: String(y), label: String(y) })),
  ]);

  function set(which: 'from' | 'to', value: string) {
    const year = value === ANY ? null : Number(value);
    if (which === 'from') from = year;
    else to = year;
    onchange?.({ from, to });
  }
</script>

<fieldset class="range">
  <legend class="visually-hidden">{label}</legend>
  <Select label="From" value={from === null ? ANY : String(from)} options={fromOptions} onchange={(v) => set('from', v)} />
  <span class="dash" aria-hidden="true">–</span>
  <Select label="To" value={to === null ? ANY : String(to)} options={toOptions} onchange={(v) => set('to', v)} />
</fieldset>

<style>
  .range {
    display: flex;
    align-items: flex-end;
    gap: var(--space-2);
    border: none;
    padding: 0;
    margin: 0;
  }
  .dash {
    padding-bottom: 6px;
    color: var(--text-tertiary);
  }
</style>

<script lang="ts">
  import DataTable, { type Column } from '../../../src/Application/App/electron/src/renderer/lib/components/DataTable.svelte';

  interface Props {
    onselect: (id: number, via: string) => void;
    onactivate: (id: number) => void;
    onsort: (key: string, dir: string) => void;
  }
  let { onselect, onactivate, onsort }: Props = $props();
  const rows = [
    { id: 1, title: 'One' },
    { id: 2, title: 'Two' },
    { id: 3, title: 'Three' },
  ];
  const columns: Column[] = [
    { key: 'title', label: 'Title', sortable: true },
    { key: 'id', label: 'Id' },
  ];
  let selected = $state<number | null>(null);
</script>

<DataTable
  label="Rows"
  {columns}
  {rows}
  rowKey={(r) => r.id}
  sortKey="title"
  sortDir="asc"
  {selected}
  onselect={(r, via) => {
    selected = r.id;
    onselect(r.id, via);
  }}
  onactivate={(r) => onactivate(r.id)}
  {onsort}
>
  {#snippet cell(row, column)}{column.key === 'title' ? row.title : row.id}{/snippet}
</DataTable>

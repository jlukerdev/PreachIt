<!--
  Every component in both themes, side by side, for visual QA (#/kitchen-sink;
  not in the navigation). Each column sets its own data-theme.
-->
<script lang="ts">
  import Plus from '@lucide/svelte/icons/plus';
  import Trash from '@lucide/svelte/icons/trash-2';
  import BookOpen from '@lucide/svelte/icons/book-open';
  import Inbox from '@lucide/svelte/icons/inbox';
  import TopBar from '../lib/shell/TopBar.svelte';
  import Button from '../lib/components/Button.svelte';
  import TextField from '../lib/components/TextField.svelte';
  import SearchField from '../lib/components/SearchField.svelte';
  import Select from '../lib/components/Select.svelte';
  import Textarea from '../lib/components/Textarea.svelte';
  import Checkbox from '../lib/components/Checkbox.svelte';
  import RadioGroup from '../lib/components/RadioGroup.svelte';
  import Switch from '../lib/components/Switch.svelte';
  import SegmentedControl from '../lib/components/SegmentedControl.svelte';
  import DateRangePicker from '../lib/components/DateRangePicker.svelte';
  import Combobox from '../lib/components/Combobox.svelte';
  import Chip from '../lib/components/Chip.svelte';
  import Badge from '../lib/components/Badge.svelte';
  import StatTile from '../lib/components/StatTile.svelte';
  import Card from '../lib/components/Card.svelte';
  import ListRow from '../lib/components/ListRow.svelte';
  import DataTable, { type Column } from '../lib/components/DataTable.svelte';
  import Disclosure from '../lib/components/Disclosure.svelte';
  import Tabs from '../lib/components/Tabs.svelte';
  import Breadcrumbs from '../lib/components/Breadcrumbs.svelte';
  import Kbd from '../lib/components/Kbd.svelte';
  import Highlight from '../lib/components/Highlight.svelte';
  import HeatCell from '../lib/components/HeatCell.svelte';
  import InlineAlert from '../lib/components/InlineAlert.svelte';
  import EmptyState from '../lib/components/EmptyState.svelte';
  import Skeleton from '../lib/components/Skeleton.svelte';
  import ProgressBar from '../lib/components/ProgressBar.svelte';
  import Spinner from '../lib/components/Spinner.svelte';
  import Dialog from '../lib/components/Dialog.svelte';
  import LogConsole from '../lib/domain/LogConsole.svelte';
  import FolderTreeChecklist from '../lib/domain/FolderTreeChecklist.svelte';
  import LayoutEditor from '../lib/domain/LayoutEditor.svelte';
  import LayoutPreview from '../lib/domain/LayoutPreview.svelte';
  import ChatAnswer from '../lib/domain/ChatAnswer.svelte';
  import ChatActivity from '../lib/domain/ChatActivity.svelte';
  import type { ChatActivity as Activity } from '../lib/types';
  import type { LayoutPreview as Preview, LayoutSuggestion, LibraryLayout } from '../lib/types';
  import { toast } from '../lib/stores/toasts.svelte';
  import { confirm } from '../lib/stores/dialogs.svelte';

  const people = [
    { id: 1, date: '2023-03-12', title: 'Hope in Suffering', text: 'Romans 8:18-30' },
    { id: 2, date: '2024-06-02', title: 'The Spirit Who Helps', text: 'Romans 8:26-27' },
    { id: 3, date: '2021-10-17', title: 'When God Seems Silent', text: 'Psalm 13' },
  ];
  const columns: Column[] = [
    { key: 'date', label: 'Date', sortable: true, width: '110px' },
    { key: 'title', label: 'Title', sortable: true },
    { key: 'text', label: 'Main text' },
  ];
  const folders = [
    { name: 'Through Books', path: '/a', relativePath: 'a', depth: 0 },
    { name: 'Romans', path: '/a/r', relativePath: 'a/r', depth: 1 },
    { name: 'Holidays', path: '/h', relativePath: 'h', depth: 0 },
  ];

  // The library layout editor and preview, with stub data
  let layout = $state<LibraryLayout>({
    version: 1, mode: 'levels', levels: ['location', 'year', 'series'], notSeries: [], seriesName: 'folder',
    filename: { date: 'YMD', title: true },
  });
  const suggestion: LayoutSuggestion = {
    layout: { version: 1, mode: 'levels', levels: ['location', 'year', 'series'], notSeries: [], seriesName: 'folder', filename: { date: 'YMD', title: true } },
    confidence: { levels: ['high', 'high', 'low'], date: 'high' },
    dateOrder: 'YMD', dateAmbiguous: null, dateExample: null, dateMatched: 3, documents: 4,
    examples: ['Grace Church/2019/Romans/2019-03-04 Romans 1.docx', 'Grace Church/2019/Easter.docx'],
  };
  const field = (asked: boolean, unmatched: number, files: string[] = []) => ({ asked, matched: 4 - unmatched, unmatched, unmatchedFiles: files });
  const layoutPreview: Preview = {
    layout: suggestion.layout, documents: 5, indexed: 4, notIndexed: 1, notIndexedFiles: ['.drafts/Old.docx'],
    rows: [
      { relative: 'Grace Church/2019/Romans/2019-03-04 Romans 1.docx', series: 'Romans', seriesFolder: 'Grace Church/2019/Romans', location: 'Grace Church', year: 2019, date: '2019-03-04', title: 'Romans 1', order: null, warnings: [] },
      { relative: 'Grace Church/2019/Romans/2018-12-30 Romans 2.docx', series: 'Romans', seriesFolder: 'Grace Church/2019/Romans', location: 'Grace Church', year: 2018, date: '2018-12-30', title: 'Romans 2', order: null, warnings: ['yearMismatch'] },
      { relative: 'Grace Church/2019/Easter.docx', series: null, seriesFolder: null, location: 'Grace Church', year: 2019, date: null, title: 'Easter', order: null, warnings: [] },
      { relative: 'Welcome.docx', series: null, seriesFolder: null, location: null, year: null, date: null, title: 'Welcome', order: null, warnings: [] },
    ],
    fields: {
      series: field(true, 2), location: field(true, 1, ['Welcome.docx']), year: field(true, 1, ['Welcome.docx']),
      date: field(true, 2, ['Grace Church/2019/Easter.docx', 'Welcome.docx']), title: field(true, 0), order: field(true, 2),
    },
    warnings: { yearMismatch: { count: 1, files: ['Grace Church/2019/Romans/2018-12-30 Romans 2.docx'] } },
    series: [
      { folder: 'Grace Church/2019/Misc', name: 'Misc', documents: 1, excluded: true },
      { folder: 'Grace Church/2019/Romans', name: 'Romans', documents: 2, excluded: false },
    ],
    seriesCount: 1,
  };

  // The chat's answer and activity lines, with stub data (sermon links look their titles up)
  const chatAnswer = [
    '## Yes, three times',
    'You told the story of the prodigal son in [[sermon:12]] and again in [[sermon:48]], both times about the **father running** to meet him.',
    '- At Riverside in 2019 it was the *main text*.',
    '- In 2022 it was a passing illustration.',
    '> The father saw him a long way off and ran.',
  ].join('\n\n');
  const chatActivity: Activity[] = [
    { id: 'a', tool: 'search_sermons', input: { query: 'prodigal son' }, done: true, summary: { total: 6 } },
    { id: 'b', tool: 'examine_sermons', input: { sermon_ids: [1, 2, 3, 4, 5, 6] }, done: true, summary: { count: 3, total: 6 } },
    { id: 'c', tool: 'get_sermon_text', input: { id: 12 }, done: true, summary: { title: 'The Father Who Runs', year: 2019 } },
    { id: 'd', tool: 'get_sermon', input: { id: 999 }, done: true, summary: { error: 'There is no sermon with id 999' } },
  ];
  const chatActivityRunning: Activity[] = [
    { id: 'e', tool: 'search_sermons', input: { query: 'lament' }, done: true, summary: { total: 38 } },
    { id: 'f', tool: 'examine_sermons', input: { sermon_ids: [1, 2] }, progress: { done: 12, total: 38 } },
  ];

  let dialogOpen = $state(false);
  let selected = $state<number | null>(2);
  let checked = $state(new Set(['/a', '/a/r']));
</script>

{#snippet showcase(theme: 'dark' | 'light')}
  <div class="column" data-theme={theme}>
    <h2>{theme === 'dark' ? 'Dark' : 'Light'}</h2>

    <section>
      <h3>Buttons</h3>
      <div class="row">
        <Button variant="primary" icon={Plus}>Primary</Button>
        <Button>Secondary</Button>
        <Button variant="ghost">Ghost</Button>
        <Button variant="danger" icon={Trash}>Danger</Button>
        <Button icon={Plus} iconOnly label="Add" />
        <Button size="sm">Small</Button>
        <Button disabled>Disabled</Button>
      </div>
    </section>

    <section>
      <h3>Inputs</h3>
      <TextField label="Title" value="Hope in Suffering" hint="Shown in lists" />
      <TextField label="With error" value="" error="A sermon needs a title." />
      <SearchField label="Filter" placeholder="Filter sermons…" shortcut="⌘F" />
      <Select label="Year" value="2023" options={[{ value: '2023', label: '2023' }, { value: '2024', label: '2024' }]} />
      <Combobox label="Location" options={[{ value: 'OGBC', label: 'OGBC', count: 224 }, { value: 'Camp', label: 'Camp', count: 4 }]} value="OGBC" />
      <Combobox label="Topics" multiple values={['Hope']} options={[{ value: 'Hope', label: 'Hope' }, { value: 'Grace', label: 'Grace' }]} />
      <Textarea label="Summary" value="Paul contrasts present suffering with future glory." rows={3} />
      <Checkbox label="Include archived" description="Show archived sermons" checked />
      <RadioGroup legend="Mode" value="normal" options={[{ value: 'normal', label: 'Normal', description: 'New and changed only' }, { value: 'reindex', label: 'Full re-index' }]} />
      <Switch label="Use Claude" description="Analyze while indexing" checked />
      <SegmentedControl label="Theme" value="dark" options={[{ value: 'dark', label: 'Dark' }, { value: 'light', label: 'Light' }, { value: 'system', label: 'System' }]} />
      <DateRangePicker label="Years" years={[2019, 2020, 2021, 2022, 2023]} from={2020} to={null} />
    </section>

    <section>
      <h3>Display</h3>
      <div class="row">
        <Chip label="Romans 8:28" hue="scripture" onclick={() => {}} />
        <Chip label="Hope" hue="topic" count={14} onclick={() => {}} />
        <Chip label="Victory" hue="series" />
        <Chip label="OGBC" hue="location" />
        <Chip label="Removable" onremove={() => {}} />
      </div>
      <div class="row">
        <Badge>Neutral</Badge><Badge kind="accent">Edited</Badge><Badge kind="success">Done</Badge>
        <Badge kind="warning">Archived</Badge><Badge kind="danger">Failed</Badge><Badge kind="info">Reading</Badge>
      </div>
      <div class="tiles"><StatTile label="Sermons" value={264} hint="11 archived" /><StatTile label="Series" value={31} /></div>
      <Card title="Card title" description="A description line.">
        <ListRow title="Hope in Suffering" onclick={() => {}}>
          {#snippet meta()}Romans 8:18-30{/snippet}
          {#snippet trailing()}Mar 12, 2023{/snippet}
        </ListRow>
        <ListRow title="Current row" current onclick={() => {}} />
      </Card>
      <div class="table">
        <DataTable label="Example" {columns} rows={people} rowKey={(r) => r.id} sortKey="date" sortDir="desc" {selected} onselect={(r) => (selected = r.id)}>
          {#snippet cell(row, column)}{row[column.key as 'date' | 'title' | 'text']}{/snippet}
        </DataTable>
      </div>
      <Disclosure label="Disclosure" meta="3" open>Hidden content, shown.</Disclosure>
      <Tabs label="Example tabs" tabs={[{ id: 'a', label: 'Main text', count: 6 }, { id: 'b', label: 'Also cited', count: 45 }]}>
        {#snippet children(tab)}Panel {tab}{/snippet}
      </Tabs>
      <Breadcrumbs items={[{ label: 'Scriptures', href: '#' }, { label: 'Romans', href: '#' }, { label: '8' }]} />
      <p>Press <Kbd keys="⌘K" /> to search.</p>
      <p class="snippet"><Highlight html={'…the &lt;b&gt; <mark>suffering</mark> of the righteous is not the end…'} /></p>
      <div class="heat">
        {#each [0, 2, 8, 20, 41] as n (n)}<HeatCell value={n} max={41} label="Book" />{/each}
      </div>
    </section>

    <section>
      <h3>Feedback</h3>
      <InlineAlert kind="info" title="Info">Something to know.</InlineAlert>
      <InlineAlert kind="success">Saved.</InlineAlert>
      <InlineAlert kind="warning" title="Needs an upgrade">A backup is made first.</InlineAlert>
      <InlineAlert kind="danger" title="Failed">exit code 1</InlineAlert>
      <EmptyState icon={Inbox} title="Nothing here" compact>Try fewer filters.</EmptyState>
      <Skeleton lines={3} />
      <ProgressBar label="Progress" value={40} max={100} />
      <ProgressBar label="Indeterminate" />
      <Spinner />
      <div class="row">
        <Button onclick={() => (dialogOpen = true)}>Dialog</Button>
        <Button onclick={() => toast.success('Saved', { label: 'Undo', run: () => {} })}>Toast</Button>
        <Button onclick={() => toast.error('Something failed')}>Error toast</Button>
        <Button onclick={() => confirm({ title: 'Archive?', message: 'It is hidden from lists.', confirmLabel: 'Archive', danger: true })}>Confirm</Button>
      </div>
    </section>

    <section>
      <h3>Domain</h3>
      <LogConsole lines={[{ id: 1, level: 'info', text: 'Indexing 3 documents', stream: 'stdout' }, { id: 2, level: 'warning', text: 'No date in footer', stream: 'stdout' }, { id: 3, level: 'error', text: 'Traceback…', stream: 'stderr' }, { id: 4, level: 'success', text: 'Indexing complete', stream: 'app' }]} />
      <FolderTreeChecklist label="Folders" {folders} {checked} onchange={(next) => (checked = next)} />
    </section>

    <section>
      <h3>Chat</h3>
      <ChatActivity activity={chatActivityRunning} running />
      <ChatActivity activity={chatActivity} />
      <ChatAnswer text={chatAnswer} />
    </section>

    <section>
      <h3>Library layout</h3>
      <LayoutEditor bind:layout folder={undefined} {suggestion} preview={layoutPreview} />
      <LayoutPreview folder={undefined} {layout} data={layoutPreview} />
    </section>
  </div>
{/snippet}

<div class="view">
  <TopBar title="Kitchen sink" subtitle="Components in both themes" showSearch={false} />
  <div class="scroll">
    <div class="columns">
      {@render showcase('dark')}
      {@render showcase('light')}
    </div>
  </div>
</div>

<Dialog bind:open={dialogOpen} title="Dialog title" description="Dialogs trap focus and close with Esc.">
  <TextField label="Name" />
  {#snippet footer()}
    <Button onclick={() => (dialogOpen = false)}>Cancel</Button>
    <Button variant="primary" icon={BookOpen} onclick={() => (dialogOpen = false)}>Done</Button>
  {/snippet}
</Dialog>

<style>
  .view {
    display: flex;
    flex-direction: column;
    height: 100%;
    min-height: 0;
  }
  .scroll {
    flex: 1;
    overflow-y: auto;
  }
  .columns {
    display: grid;
    grid-template-columns: 1fr 1fr;
  }
  .column {
    display: flex;
    flex-direction: column;
    gap: var(--space-6);
    padding: var(--space-6);
    background: var(--bg-app);
    color: var(--text-primary);
    min-width: 0;
  }
  section {
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
  }
  h2 {
    font-size: var(--text-18);
  }
  h3 {
    font-size: var(--text-13);
    color: var(--text-secondary);
  }
  .row {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-2);
    align-items: center;
  }
  .tiles {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: var(--space-3);
  }
  .table {
    height: 160px;
    border: 1px solid var(--border-default);
    border-radius: var(--radius-md);
    overflow: hidden;
  }
  .heat {
    display: grid;
    grid-template-columns: repeat(5, 1fr);
    gap: var(--space-1);
  }
  .snippet {
    font-family: var(--font-serif);
  }
</style>

<!-- Folders as an indented checklist (folders.ts has the checking rules). -->
<script lang="ts">
  import Folder from '@lucide/svelte/icons/folder';
  import { toggleFolder } from '../folders';
  import type { FolderEntry } from '../types';

  interface Props {
    folders: FolderEntry[];
    checked: Set<string>;
    label: string;
    disabled?: boolean;
    onchange: (checked: Set<string>) => void;
  }

  let { folders, checked, label, disabled = false, onchange }: Props = $props();
  const id = $props.id();
</script>

<ul class="tree" aria-label={label}>
  {#each folders as folder, index (folder.path)}
    <li style:padding-inline-start="{folder.depth * 20}px">
      <input
        id="{id}-{index}"
        type="checkbox"
        checked={checked.has(folder.path)}
        {disabled}
        onchange={() => onchange(toggleFolder(folders, checked, index))}
      />
      <label for="{id}-{index}">
        <Folder size={14} aria-hidden="true" />
        {folder.name}
      </label>
    </li>
  {/each}
</ul>

<style>
  .tree {
    list-style: none;
    max-height: 360px;
    overflow: auto;
    padding: var(--space-2);
    background: var(--bg-sunken);
    border: 1px solid var(--border-default);
    border-radius: var(--radius-md);
  }
  li {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    min-height: 28px;
  }
  input {
    accent-color: var(--accent);
    margin: 0;
  }
  label {
    display: inline-flex;
    align-items: center;
    gap: var(--space-2);
    font-size: var(--text-13);
    cursor: pointer;
  }
  label :global(svg) {
    color: var(--text-tertiary);
  }
</style>

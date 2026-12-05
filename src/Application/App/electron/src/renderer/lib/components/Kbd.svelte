<script lang="ts">
  let { keys }: { keys: string } = $props();
</script>

<kbd>{keys}</kbd>

<style>
  kbd {
    display: inline-flex;
    align-items: center;
    padding: 0 var(--space-1);
    min-width: 18px;
    height: 18px;
    justify-content: center;
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-sm);
    background: var(--bg-raised);
    color: var(--text-secondary);
    font-family: var(--font-sans);
    font-size: var(--text-11);
    line-height: 1;
    white-space: nowrap;
  }
</style>

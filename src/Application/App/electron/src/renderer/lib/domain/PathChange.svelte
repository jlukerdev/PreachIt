<!-- Where a file or folder is, and where it will be -->
<script lang="ts">
  let { from, to }: { from: string; to: string } = $props();
</script>

<dl>
  <dt>From</dt>
  <dd>{from}</dd>
  <dt>To</dt>
  <dd class="to">{to}</dd>
</dl>

<style>
  dl {
    display: grid;
    grid-template-columns: auto 1fr;
    gap: var(--space-1) var(--space-3);
    font-size: var(--text-12);
  }
  dt {
    color: var(--text-secondary);
  }
  dd {
    margin: 0;
    color: var(--text-secondary);
    font-family: var(--font-mono);
    overflow-wrap: anywhere;
  }
  .to {
    color: var(--text-primary);
  }
</style>

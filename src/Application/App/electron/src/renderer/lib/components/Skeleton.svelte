<!-- Placeholder blocks while content loads (hidden from assistive tech). -->
<script lang="ts">
  interface Props {
    lines?: number;
    height?: string;
  }
  let { lines = 3, height = '12px' }: Props = $props();
</script>

<div class="skeleton" aria-hidden="true">
  {#each Array.from({ length: lines }, (_, i) => i) as i (i)}
    <span class="line" style:height style:width={i === lines - 1 && lines > 1 ? '60%' : '100%'}></span>
  {/each}
</div>

<style>
  .skeleton {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
  }
  .line {
    display: block;
    border-radius: var(--radius-sm);
    background: var(--bg-hover);
    animation: pulse 1.4s ease-in-out infinite;
  }
  @keyframes pulse {
    50% {
      opacity: 0.5;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .line {
      animation: none;
    }
  }
</style>

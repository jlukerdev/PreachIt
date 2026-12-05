<!-- Determinate when max > 0, otherwise indeterminate. -->
<script lang="ts">
  interface Props {
    value?: number;
    max?: number;
    label: string;
  }
  let { value = 0, max = 0, label }: Props = $props();
  const pct = $derived(max > 0 ? Math.max(0, Math.min(100, (value / max) * 100)) : 0);
</script>

<div
  class="track"
  class:indeterminate={max <= 0}
  role="progressbar"
  aria-label={label}
  aria-valuemin={max > 0 ? 0 : undefined}
  aria-valuemax={max > 0 ? max : undefined}
  aria-valuenow={max > 0 ? value : undefined}
>
  <span class="bar" style:width={max > 0 ? `${pct}%` : undefined}></span>
</div>

<style>
  .track {
    position: relative;
    height: 6px;
    border-radius: var(--radius-full);
    background: var(--bg-sunken);
    border: 1px solid var(--border-default);
    overflow: hidden;
  }
  .bar {
    position: absolute;
    inset: 0 auto 0 0;
    border-radius: inherit;
    background: var(--accent);
    transition: width var(--motion-base) var(--ease-standard);
  }
  .indeterminate .bar {
    width: 30%;
    animation: slide 1.2s ease-in-out infinite;
  }
  @keyframes slide {
    from {
      transform: translateX(-100%);
    }
    to {
      transform: translateX(340%);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .indeterminate .bar {
      animation: none;
      width: 100%;
      opacity: 0.4;
    }
  }
</style>

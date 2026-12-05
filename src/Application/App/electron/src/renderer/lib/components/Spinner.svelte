<script lang="ts">
  import LoaderCircle from '@lucide/svelte/icons/loader-circle';
  interface Props {
    size?: number;
    label?: string;
  }
  let { size = 16, label = 'Loading' }: Props = $props();
</script>

<span class="spinner" role="status" aria-label={label}><LoaderCircle {size} aria-hidden="true" /></span>

<style>
  .spinner {
    display: inline-flex;
    color: var(--text-tertiary);
    animation: spin 0.9s linear infinite;
  }
  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .spinner {
      animation-duration: 3s;
    }
  }
</style>

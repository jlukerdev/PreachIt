<!-- A scripture reference that opens its passage in Scriptures (§3.4). -->
<script lang="ts">
  import { passageHref } from '../scripture-links';

  interface Props {
    reference: string;
    /** keep this sermon open in the Scriptures view's pane */
    sermon?: number | null;
  }

  let { reference, sermon = null }: Props = $props();
</script>

<a class="ref" href={passageHref(reference, { sermon })} title="Sermons on {reference}">{reference}</a>

<style>
  .ref {
    color: var(--scripture);
    font-weight: var(--weight-medium);
    text-decoration: none;
  }
  .ref:hover {
    text-decoration: underline;
  }
</style>

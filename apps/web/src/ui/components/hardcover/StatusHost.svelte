<script lang="ts">
  import { onMount } from 'svelte';
  import { dropLeftStep } from '../../historyStep';
  import { getAppContext, statusOf } from '../../stores/app';
  import StatusSheet from './StatusSheet.svelte';

  const hardcover = getAppContext()?.hardcover;
  onMount(() => {
    if (!$statusOf) dropLeftStep('statusSheet');
  });
</script>

{#if hardcover && $statusOf}
  {#key $statusOf}<StatusSheet {hardcover} bookId={$statusOf.bookId} proposed={$statusOf.status} />{/key}
{/if}

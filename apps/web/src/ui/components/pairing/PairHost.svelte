<script lang="ts">
  /** The sheet that puts an audiobook and an ebook together, once at the app root like the edit sheet. */
  import { onMount } from 'svelte';
  import { dropLeftStep } from '../../historyStep';
  import { pairingOf } from '../../stores/app';
  import PairSheet from './PairSheet.svelte';

  onMount(() => {
    if (!$pairingOf) dropLeftStep('pairSheet');
  });
</script>

{#if $pairingOf}{#key $pairingOf}<PairSheet bookId={$pairingOf} />{/key}{/if}

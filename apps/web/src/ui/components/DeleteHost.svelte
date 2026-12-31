<script lang="ts">
  import { onMount } from 'svelte';
  import { dropLeftStep } from '../historyStep';
  import { deleteOf, getAppContext } from '../stores/app';
  import DeleteBook from './DeleteBook.svelte';

  onMount(() => {
    if (!$deleteOf) dropLeftStep('deleteBook');
  });
</script>

{#if $deleteOf && getAppContext()?.removing}
  {#key $deleteOf}<DeleteBook bookId={$deleteOf} />{/key}
{/if}

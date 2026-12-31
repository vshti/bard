<script lang="ts">
  /** The story so far, once at the app root. Late, as few starts of Bard need it. */
  import { onMount } from 'svelte';
  import { dropLeftStep } from '../historyStep';
  import { storyOf } from '../stores/storySoFar';
  import Sheet from './Sheet.svelte';

  const close = (): void => storyOf.set(null);
  onMount(() => {
    if ($storyOf === null) dropLeftStep('storySheet');
  });
</script>

{#if $storyOf !== null}
  {#await import('./StorySheet.svelte') then { default: StorySheet }}
    <StorySheet bookId={$storyOf} onClose={close} />
  {:catch}
    <Sheet open title="The story so far" onClose={close}><p class="notice" role="alert">Bard couldn't load this. Check your connection, then try again.</p></Sheet>
  {/await}
{/if}

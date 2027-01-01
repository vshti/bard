<script lang="ts">
  /** The sheets about an audiobook's text, once at the app root like the edit sheet. */
  import { onMount } from 'svelte';
  import { dropLeftStep } from '../../historyStep';
  import { getAppContext, spokenExplained, spokenOf } from '../../stores/app';
  import AskSheet from './AskSheet.svelte';
  import SpokenSheet from './SpokenSheet.svelte';

  const writer = getAppContext()?.spoken?.writer;
  onMount(() => {
    if (!$spokenOf) dropLeftStep('spokenSheet');
    if (!$spokenExplained) dropLeftStep('spokenExplained');
  });
</script>

{#if $spokenOf && getAppContext()?.spoken}
  {#key $spokenOf}
    {#if writer}<SpokenSheet {writer} bookId={$spokenOf} />{:else}<AskSheet bookId={$spokenOf} />{/if}
  {/key}
{/if}
{#if $spokenExplained}
  <!-- Late, as the reader is, whose look it has. -->
  {#await import('./SpokenExplain.svelte') then { default: SpokenExplain }}<SpokenExplain />{:catch}{/await}
{/if}

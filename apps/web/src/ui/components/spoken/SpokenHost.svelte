<script lang="ts">
  /** The sheets about an audiobook's text, once at the app root like the edit sheet. */
  import { onMount } from 'svelte';
  import { readable } from 'svelte/store';
  import { dropLeftStep, historyStep } from '../../historyStep';
  import { returnFocus } from '../../returnFocus';
  import { getAppContext, spokenExplained, spokenOf } from '../../stores/app';
  import AskSheet from './AskSheet.svelte';
  import SpokenSheet from './SpokenSheet.svelte';

  const ctx = getAppContext();
  const writer = ctx?.spoken?.writer;
  const isAble = writer?.isAble ?? readable(false);
  const asks = ctx?.spokenAsks?.all ?? readable({});
  /** The phone can do it itself, but the PC was asked. */
  const isAsked = $derived(!!writer?.isMobile && !!$spokenOf && $spokenOf in $asks);

  // Here, as one of the two sheets can take the place of the other.
  const isOpen = $derived(!!$spokenOf);
  $effect(() => {
    if (isOpen) return historyStep('spokenSheet', close);
  });
  function close(): void {
    spokenOf.set(null);
    void returnFocus();
  }
  onMount(() => {
    if (!$spokenOf) dropLeftStep('spokenSheet');
    if (!$spokenExplained) dropLeftStep('spokenExplained');
  });
</script>

{#if $spokenOf && ctx?.spoken}
  {#key $spokenOf}
    {#if writer && $isAble && !isAsked}<SpokenSheet {writer} bookId={$spokenOf} {close} />{:else}<AskSheet bookId={$spokenOf} {close} />{/if}
  {/key}
{/if}
{#if $spokenExplained}
  <!-- Late, as the reader is, whose look it has. -->
  {#await import('./SpokenExplain.svelte') then { default: SpokenExplain }}<SpokenExplain />{:catch}{/await}
{/if}

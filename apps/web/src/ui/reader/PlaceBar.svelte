<script lang="ts">
  /** Plan 4.2 Task 4: where Bard went by itself, or where the book was read on elsewhere, with what to do about it. */
  import type { PlaceBar } from '../../core/reading/readingPlace';
  import { pageOf } from '../../core/reading/units';
  import Icon from '../icons/Icon.svelte';
  import { swallowSecondTap } from '../secondTap';

  let {
    bar,
    onUndo,
    onDismiss,
    onGoThere,
    onStayHere,
    onDone,
  }: {
    bar: PlaceBar;
    onUndo: () => void;
    onDismiss: () => void;
    onGoThere: () => void;
    onStayHere: () => void;
    /** Answered from the keyboard: the button with the focus is going. */
    onDone: () => void;
  } = $props();

  const device = $derived(bar?.deviceName?.trim());

  function answer(e: MouseEvent, act: () => void): void {
    swallowSecondTap(e);
    act();
    if (e.detail === 0) onDone();
  }
</script>

<!-- Always here: a screen reader announces only what changes in an element it already knows. -->
<div class="reader-place" role="status">
  {#if bar?.kind === 'moved'}
    <div class="reader-bar">
      <span>Moved to page {pageOf(bar.toMs)}{bar.heard ? ', where you stopped listening' : ` from ${device || 'another device'}`}</span>
      <button class="reader-strong" onclick={(e) => answer(e, onUndo)}>Undo</button>
      <button aria-label="Dismiss" onclick={(e) => answer(e, onDismiss)}><Icon name="close" size={18} /></button>
    </div>
  {:else if bar}
    <div class="reader-bar">
      <span>{device || 'Another device'} is at page {pageOf(bar.toMs)}</span>
      <button class="reader-strong" onclick={(e) => answer(e, onGoThere)}>Go there</button>
      <button onclick={(e) => answer(e, onStayHere)}>Stay here</button>
    </div>
  {/if}
</div>

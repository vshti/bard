<script lang="ts">
  // A book plays on another linked device: one tap, and it goes on here. Where the "Moved" bar hangs, after every other.
  import { readable } from 'svelte/store';
  import { NoAnswerError, type Playing } from '../../app/carryOn';
  import Icon from '../icons/Icon.svelte';
  import { nameOfDevice } from '../linked';
  import { swallowSecondTap } from '../secondTap';
  import { getAppContext, jumpOffer, justHidden, napOffer, positionMove, resetDone } from '../stores/app';

  const SAID_MS = 6_000;
  const carryOn = getAppContext()?.carryOn;
  const offer = carryOn?.offer ?? readable(null);
  let busy = $state.raw<Playing | null>(null);
  let trouble = $state('');
  let timer: ReturnType<typeof setTimeout> | undefined;
  $effect(() => () => clearTimeout(timer));

  async function here(e: MouseEvent, playing: Playing): Promise<void> {
    swallowSecondTap(e);
    busy = playing;
    try {
      await carryOn!.here(playing);
    } catch (err) {
      trouble = err instanceof NoAnswerError ? `${nameOfDevice(playing.device)} doesn’t answer.` : 'It couldn’t go on here.';
      clearTimeout(timer);
      timer = setTimeout(() => (trouble = ''), SAID_MS);
    }
    busy = null;
  }
  function dismiss(e: MouseEvent): void {
    swallowSecondTap(e);
    carryOn?.dismiss();
  }
  const showHere = getAppContext()?.showHere;
  const quiet = (e: Event): void => e.stopPropagation();
  const shown = $derived(busy ?? $offer);
</script>

<div role="status">{#if (shown || trouble) && !$positionMove && !$resetDone && !$napOffer && !$justHidden && !$jumpOffer}
  <div class="moved-bar carry-bar" role="presentation" onmousemove={quiet} onfocusin={quiet} onfocusout={quiet}>
    {#if trouble}
      <span class="moved-text">{trouble}</span>
    {:else if shown}
      <span class="moved-text">{nameOfDevice(shown.device)} is playing “{shown.book.title}”</span>
      <button class="moved-undo" disabled={!!busy} onclick={(e) => void here(e, shown)}>{busy ? 'One moment…' : 'Carry on here'}</button>
      {#if showHere && !busy}<button class="moved-undo carry-show" onclick={(e) => (swallowSecondTap(e), showHere(shown))}>Show here</button>{/if}
      <button class="moved-close" aria-label="Dismiss" onclick={dismiss}><Icon name="close" size={18} /></button>
    {/if}
  </div>
{/if}</div>

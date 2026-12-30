<script lang="ts">
  // Plan 6.2: "Fell asleep?", where the "Moved" bar hangs too, and only without that one.
  import Icon from '../icons/Icon.svelte';
  import { swallowSecondTap } from '../secondTap';
  import { formatClock, getAppContext, napOffer, positionMove, resetDone } from '../stores/app';

  const NAMES = { set: 'Timer set', touched: 'Last touched' };

  function press(e: MouseEvent, act: () => unknown): void {
    swallowSecondTap(e);
    void act();
  }

  /** The player wakes its controls on any movement or focus it hears of; the bar is not one of them. */
  const quiet = (e: Event): void => e.stopPropagation();
</script>

<div role="status">{#if $napOffer && !$positionMove && !$resetDone}
  <div class="moved-bar nap-bar" role="presentation" onmousemove={quiet} onfocusin={quiet} onfocusout={quiet}>
    {#if $napOffer.kind === 'ask'}
      <span class="moved-text">Fell asleep? The timer stopped at {formatClock($napOffer.stoppedMs)}. Go back to:</span>
      {#each $napOffer.ways as way (way.what)}
        <button class="nap-way" onclick={(e) => press(e, () => getAppContext()?.naps.goBack(way))}>
          <span>{NAMES[way.what]}</span> {formatClock(way.ms)}
        </button>
      {/each}
    {:else}
      <span class="moved-text">Back at {formatClock($napOffer.ms)}</span>
      <button class="moved-undo" onclick={(e) => press(e, () => getAppContext()?.naps.undo())}>Undo</button>
    {/if}
    <button class="moved-close" aria-label="Dismiss" onclick={(e) => press(e, () => getAppContext()?.naps.dismiss())}><Icon name="close" size={18} /></button>
  </div>
{/if}</div>

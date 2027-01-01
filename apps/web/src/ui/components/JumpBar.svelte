<script lang="ts">
  // The way back after a jump in the open book, where the "Moved" bar hangs too. Every other bar goes first.
  import Icon from '../icons/Icon.svelte';
  import { swallowSecondTap } from '../secondTap';
  import { formatClock, getAppContext, jumpOffer, justHidden, napOffer, positionMove, resetDone } from '../stores/app';

  function press(e: MouseEvent, act: () => unknown): void {
    swallowSecondTap(e);
    void act();
  }

  /** The player wakes its controls on any movement or focus it hears of; the bar is not one of them. */
  const quiet = (e: Event): void => e.stopPropagation();
</script>

<div role="status">{#if $jumpOffer && !$positionMove && !$resetDone && !$napOffer && !$justHidden}
  <div class="moved-bar" role="presentation" onmousemove={quiet} onfocusin={quiet} onfocusout={quiet}>
    <span class="moved-text">{$jumpOffer.isScene ? 'From the start of the scene' : `Jumped to ${formatClock($jumpOffer.toMs)}`}</span>
    <button class="moved-undo" onclick={(e) => press(e, () => getAppContext()?.jumps.goBack())}>Back to {formatClock($jumpOffer.backMs)}</button>
    <button class="moved-close" aria-label="Dismiss" onclick={(e) => press(e, () => getAppContext()?.jumps.dismiss())}><Icon name="close" size={18} /></button>
  </div>
{/if}</div>

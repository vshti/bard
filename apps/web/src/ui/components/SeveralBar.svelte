<script lang="ts">
  /** What was just done to several books, with Undo where there is one. In the place of `MovedBar`, which goes first. */
  import { justHidden, napOffer, positionMove, resetDone, severalDone } from '../stores/app';
  import { swallowSecondTap } from '../secondTap';
  import Icon from '../icons/Icon.svelte';

  const SHOWS_MS = 10_000;
  let failed = $state(false);

  $effect(() => {
    const shown = $severalDone;
    failed = false;
    if (!shown) return;
    const timer = setTimeout(() => severalDone.update((now) => (now === shown ? null : now)), SHOWS_MS);
    return () => clearTimeout(timer);
  });
  // Another bar tells of something newer.
  $effect(() => {
    if ($justHidden || $resetDone) severalDone.set(null);
  });

  function close(e: MouseEvent): void {
    swallowSecondTap(e);
    severalDone.set(null);
  }
  async function undo(e: MouseEvent): Promise<void> {
    const shown = $severalDone;
    if (!shown?.undo) return;
    swallowSecondTap(e);
    try {
      await shown.undo();
      severalDone.update((now) => (now === shown ? null : now));
    } catch {
      failed = true;
    }
  }
</script>

<div role="status">{#if $severalDone && !$positionMove && !$napOffer}
  <div class="moved-bar">
    <span class="moved-text">{failed ? "Couldn't undo it for all of them. Try again." : $severalDone.text}</span>
    {#if $severalDone.undo}<button class="moved-undo" onclick={(e) => void undo(e)}>Undo</button>{/if}
    <button class="moved-close" aria-label="Dismiss" onclick={close}><Icon name="close" size={18} /></button>
  </div>
{/if}</div>

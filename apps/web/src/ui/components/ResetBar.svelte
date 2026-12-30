<script lang="ts">
  // "Dune was reset", with Undo, where the "Moved" bar hangs too, and only without that one.
  import Icon from '../icons/Icon.svelte';
  import { swallowSecondTap } from '../secondTap';
  import { getAppContext, isReset, justHidden, positionMove, progressByBook, resetDone } from '../stores/app';

  const SHOWN_MS = 30_000;

  let failed = $state(false);

  $effect(() => {
    const shown = $resetDone;
    failed = false;
    if (!shown) return;
    const timer = setTimeout(() => resetDone.update((now) => (now === shown ? null : now)), SHOWN_MS);
    return () => clearTimeout(timer);
  });
  // Begun again, here or elsewhere: Undo would lose that place.
  $effect(() => {
    if ($resetDone && !isReset($progressByBook[$resetDone.bookId])) resetDone.set(null);
  });

  async function undo(e: MouseEvent): Promise<void> {
    swallowSecondTap(e);
    failed = false;
    try {
      await getAppContext()?.services.undoReset();
    } catch {
      failed = true;
    }
  }

  function dismiss(e: MouseEvent): void {
    swallowSecondTap(e);
    failed = false;
    resetDone.set(null);
  }

  /** The player wakes its controls on any movement or focus it hears of; the bar is not one of them. */
  const quiet = (e: Event): void => e.stopPropagation();
</script>

<div role="status">{#if $resetDone && !$positionMove && !$justHidden}
  <div class="moved-bar" role="presentation" onmousemove={quiet} onfocusin={quiet} onfocusout={quiet}>
    <span class="moved-text">{failed ? "Couldn't undo it. Try again." : `${$resetDone.title} is back to not started`}</span>
    <button class="moved-undo" onclick={undo}>Undo</button>
    <button class="moved-close" aria-label="Dismiss" onclick={dismiss}><Icon name="close" size={18} /></button>
  </div>
{/if}</div>

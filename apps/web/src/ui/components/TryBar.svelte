<script lang="ts">
  // Says in the player that the open book is only tried, where the "Moved" bar hangs too. Every other bar goes first.
  import Icon from '../icons/Icon.svelte';
  import { swallowSecondTap } from '../secondTap';
  import { controllerState, getAppContext, jumpOffer, justHidden, napOffer, positionMove, resetDone, triedBooks } from '../stores/app';

  let { inPlayer }: { inPlayer: boolean } = $props();

  const SHOWN_MS = 20_000;

  const bookId = $derived(inPlayer ? ($controllerState?.bookId ?? null) : null);
  const isTried = $derived(bookId !== null && $triedBooks.has(bookId));
  /** Said already, since the player opened with this book. */
  let isSaid = $state(false);
  let failed = $state(false);
  $effect(() => {
    void bookId;
    isSaid = failed = false;
    if (!isTried) return;
    const timer = setTimeout(() => (isSaid = true), SHOWN_MS);
    return () => clearTimeout(timer);
  });

  async function count(e: MouseEvent): Promise<void> {
    swallowSecondTap(e);
    failed = false;
    try {
      await getAppContext()?.services.setTried(bookId!, false);
    } catch {
      failed = true;
    }
  }
  function dismiss(e: MouseEvent): void {
    swallowSecondTap(e);
    isSaid = true;
  }
  /** The player wakes its controls on any movement or focus it hears of; the bar is not one of them. */
  const quiet = (e: Event): void => e.stopPropagation();
</script>

<div role="status">{#if isTried && !isSaid && !$jumpOffer && !$positionMove && !$resetDone && !$napOffer && !$justHidden}
  <div class="moved-bar" role="presentation" onmousemove={quiet} onfocusin={quiet} onfocusout={quiet}>
    <span class="moved-text">{failed ? "Couldn't store it. Try again." : "Only trying: this book doesn't count as started"}</span>
    <button class="moved-undo" onclick={count}>Count it</button>
    <button class="moved-close" aria-label="Dismiss" onclick={dismiss}><Icon name="close" size={18} /></button>
  </div>
{/if}</div>

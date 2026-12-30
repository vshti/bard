<script lang="ts">
  /** What was just hidden, with Undo: its tile is gone, and nothing on this screen says where to. */
  import { getAppContext, justHidden, napOffer, positionMove, resetDone } from '../stores/app';
  import { swallowSecondTap } from '../secondTap';
  import Icon from '../icons/Icon.svelte';

  const SHOWS_MS = 10_000;

  $effect(() => {
    if (!$justHidden) return;
    const timer = setTimeout(() => justHidden.set(null), SHOWS_MS);
    return () => clearTimeout(timer);
  });

  let failed = $state(false);
  $effect(() => {
    if ($justHidden) failed = false;
  });

  function close(e: MouseEvent): void {
    swallowSecondTap(e);
    justHidden.set(null);
  }
  async function undo(e: MouseEvent): Promise<void> {
    const ids = $justHidden?.ids;
    if (!ids) return;
    swallowSecondTap(e);
    try {
      await getAppContext()?.services.setHidden(ids, false);
    } catch {
      failed = true;
    }
  }
</script>

<!-- Always here, as `MovedBar`, whose place this has: what that and the sleep timer say goes first. -->
<div role="status">{#if $justHidden && !$positionMove && (!$napOffer || $resetDone)}
  <div class="moved-bar">
    <span class="moved-text">{failed ? "Couldn't bring it back. Try again." : `${$justHidden.what} hidden. Settings has the list.`}</span>
    <button class="moved-undo" onclick={(e) => void undo(e)}>Undo</button>
    <button class="moved-close" aria-label="Dismiss" onclick={close}><Icon name="close" size={18} /></button>
  </div>
{/if}</div>

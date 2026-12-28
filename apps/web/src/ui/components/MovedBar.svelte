<script lang="ts">
  /**
   * Plan 1.5 Task 3: "Moved to 3:10:00 from iPad", with Undo and ✕, after Bard
   * continued from another device's position by itself. App.svelte places it
   * under the player's header, or above the mini player on other screens.
   * The controller owns the move and its 15 s; this only shows it.
   */
  import { tick } from 'svelte';
  import Icon from '../icons/Icon.svelte';
  import { swallowSecondTap } from '../secondTap';
  import { formatClock, getAppContext, positionMove } from '../stores/app';

  let busy = false;

  /** Plan 1.6.1: where it says so, the place is only about the same one, as its file isn't there. */
  const text = $derived.by((): string => {
    if (!$positionMove) return '';
    const { missing, toMs, deviceName } = $positionMove;
    if (missing === 'gone') return 'The file you were in is gone. This is about the same place.';
    if (missing) return "Bard can't find the file you were in. This is about the same place.";
    return `Moved to ${formatClock(toMs)} from ${deviceName?.trim() || 'another device'}`;
  });

  /**
   * The pressed button goes with the bar. From the keyboard, the focus then
   * moves to the play button instead of the top of the page, unless the user
   * has moved it meanwhile.
   */
  async function keepFocus(press: MouseEvent): Promise<void> {
    if (press.detail !== 0) return; // a pointer
    await tick();
    if (document.activeElement && document.activeElement !== document.body) return;
    // Plan 1.7 Task 2: the small player's button is still there under the player, out of reach.
    const play = [...document.querySelectorAll<HTMLElement>('.ctl-play, .mini-toggle')].find((el) => !el.closest('[inert]'));
    play?.focus({ preventScroll: true });
  }

  async function undo(e: MouseEvent): Promise<void> {
    if (busy) return;
    busy = true;
    swallowSecondTap(e);
    try {
      await getAppContext()?.services.undoMove();
    } finally {
      busy = false;
      void keepFocus(e);
    }
  }

  function dismiss(e: MouseEvent): void {
    swallowSecondTap(e);
    getAppContext()?.services.dismissMove();
    void keepFocus(e);
  }

  /** The player wakes its controls on any movement or focus it hears of; the bar is not one of them. */
  const quiet = (e: Event): void => e.stopPropagation();
</script>

<!-- Always here: a screen reader announces only what changes in an element it
     already knows. Empty it has no size; the bar in it is out of the flow. -->
<div role="status">{#if $positionMove}
  <div class="moved-bar" role="presentation" onmousemove={quiet} onfocusin={quiet} onfocusout={quiet}>
    <span class="moved-text">{text}</span>
    {#if $positionMove.previous}<button class="moved-undo" onclick={undo}>Undo</button>{/if}
    <button class="moved-close" aria-label="Dismiss" onclick={dismiss}><Icon name="close" size={18} /></button>
  </div>
{/if}</div>

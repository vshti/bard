<script lang="ts">
  /** The next book of the series, once the open one is finished: at the end of the player, and on the last page. */
  import { getAppContext, justHidden, controllerState, indexEntries, jumpOffer, library, napOffer, openAndShow, positionMove, progressByBook, resetDone, shownLibrary } from '../stores/app';
  import { isEbook } from '../../core/types';
  import { nextInSeries } from '../homeShelves';
  import { swallowSecondTap } from '../secondTap';
  import Icon from '../icons/Icon.svelte';

  /** `reading`: the ebook on the screen; else it is about the one in the player. */
  let { reading = null, onDone }: { reading?: string | null; onDone?: () => void } = $props();

  const openId = $derived(reading ?? $controllerState?.bookId ?? null);
  /** Undefined: nothing is known of it, as while Bard starts, or of one that has just begun. */
  const isFinished = $derived(openId === null ? undefined : $progressByBook[openId]?.finished);

  const isPlaying = $derived(reading === null && $controllerState?.playing === true);

  /** Only a book that is finished while it is open: opening an old one says nothing. */
  let before: { id: string | null; finished: boolean | undefined; heard: boolean } = { id: null, finished: undefined, heard: false };
  let ended = $state<string | null>(null);
  $effect(() => {
    const now = { id: openId, finished: isFinished, heard: isPlaying || (before.id === openId && before.heard) };
    if (now.id !== before.id || !now.finished) ended = null;
    else if (before.finished === false || (before.finished === undefined && before.heard)) ended = now.id;
    before = now;
  });

  const next = $derived(ended === null ? null : nextInSeries({ library: $shownLibrary, progress: $progressByBook, index: $indexEntries }, ended, $library));
  const series = $derived(next?.seriesId ? $shownLibrary.series[next.seriesId]?.title : undefined);
  /** The other bars of this place go first; the page has none of them. */
  const isFree = $derived(reading !== null || (!$positionMove && !$napOffer && !$resetDone && !$justHidden && !$jumpOffer));

  function press(e: MouseEvent, act?: () => unknown): void {
    swallowSecondTap(e);
    // First, as it asks for `next`.
    if (act) void act();
    else onDone?.();
    ended = null;
  }

  /** The player wakes its controls on any movement or focus it hears of; the bar is not one of them. */
  const quiet = (e: Event): void => e.stopPropagation();
</script>

<div role="status">{#if next && isFree && getAppContext()}
  <div class={reading === null ? 'moved-bar' : 'reader-bar'} role="presentation" onmousemove={quiet} onfocusin={quiet} onfocusout={quiet}>
    <span class={reading === null ? 'moved-text' : ''}>Next in {series ?? 'the series'}: {next.title}</span>
    <button class={reading === null ? 'moved-undo' : 'reader-strong'} onclick={(e) => press(e, () => openAndShow(next))}>{isEbook(next) ? 'Read' : 'Play'}</button>
    <button class={reading === null ? 'moved-close' : ''} aria-label="Dismiss" onclick={(e) => press(e)}><Icon name="close" size={18} /></button>
  </div>
{/if}</div>

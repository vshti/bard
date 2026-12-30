<script lang="ts">
  // Plan 1.1 Task 8 (#19): the desktop player bar (player-and-windows.html §2)
  // in place of the mini player at ≥ 900 px. Left: cover + chapter (opens the
  // full player). Centre: transport and a scrubber with elapsed / remaining.
  // Right: speed, sleep, chapters (the same sheets) and volume where it can
  // be set (A12).
  import PlayerSheets from './PlayerSheets.svelte';
  import {
    getAppContext,
    indexEntries,
    isReset,
    hiddenBooks,
    library,
    progressByBook,
    settings,
    silenceText,
  } from '../stores/app';
  import { clockText, timeLeft, drawNow, drawnState } from '../stores/drawnState';
  import { playerSheet, sheetAnchor, type PlayerSheet } from '../stores/layout';
  import Icon from '../icons/Icon.svelte';
  import CoverArt from './CoverArt.svelte';
  import { isEbook } from '../../core/types';
  import { onDestroy } from 'svelte';
  import { draggable, sliderHold } from '../gestures/drag';
  import { playerDrag } from '../gestures/playerDrag';
  import { growFrom, playerLayer, sceneOpacity } from '../playerLayer';

  const ctx = getAppContext();
  const { phase, progress } = playerLayer;
  /** Plan 10: at its button, as in the player. */
  function show(sheet: PlayerSheet, at: HTMLElement): void {
    sheetAnchor.set(at);
    playerSheet.set(sheet);
  }
  const st = $derived($drawnState);
  /**
   * Not one that was reset, as it counts as never begun, nor a hidden one. While either plays, as from Android's widget,
   * it must have a way to stop.
   */
  const book = $derived(
    st?.bookId && (st.playing || !(isReset($progressByBook[st.bookId]) || $hiddenBooks.has(st.bookId))) ? $library.books[st.bookId] : undefined,
  );
  const entry = $derived(st?.bookId ? $indexEntries[st.bookId] : undefined);
  const chapterTitle = $derived(
    st && entry?.chapters[st.chapterIndex] ? entry.chapters[st.chapterIndex].title : (book?.title ?? ''),
  );
  const canVolume = $derived(ctx?.controller.canSetVolume ?? false);
  const sleeping = $derived(st?.sleepRemainingMs !== null && st?.sleepRemainingMs !== undefined);
  let vol = $state(ctx?.controller.volume ?? 1);
  // Plan 1.7 Task 2: the bar stays under the player, where the volume may have changed.
  $effect(() => {
    if ($phase === 'closed') vol = ctx?.controller.volume ?? 1;
  });

  // Plan 1.2 Task 9 (L4): the scrubber spans the current chapter, like the
  // full player. Dragging moves the times; the seek happens on release.
  const chapters = $derived(entry?.chapters ?? []);
  const chStart = $derived(chapters[st?.chapterIndex ?? 0]?.startMs ?? 0);
  const chEnd = $derived(chapters[(st?.chapterIndex ?? 0) + 1]?.startMs ?? st?.totalMs ?? 0);
  let dragMs = $state<number | null>(null);
  const shownMs = $derived(dragMs ?? Math.max(0, (st?.bookMs ?? 0) - chStart));

  /** Android's Back lets go of the thumb. */
  const hold = sliderHold(() => (dragMs = null));
  onDestroy(hold.release);

  /** The thumb is let go. Without a `change` when it is back where it was; else that comes first. */
  function letGo(): void {
    hold.release();
    setTimeout(() => (dragMs = null));
  }

  // The player takes over: a thumb still held here seeks nothing.
  $effect(() => {
    if ($phase === 'closed') return;
    dragMs = null;
    hold.release();
  });

  const drag = playerDrag('up');

  function goPlayer(): void {
    growFrom(null);
    location.hash = '#/player';
  }
</script>

{#if st?.bookId && book}
  <section class="pbar" aria-label="Player bar" style:opacity={1 - sceneOpacity($progress)} {@attach draggable(() => drag)}>
    <button class="pbar-now" aria-label={`Open player for ${book.title}`} onclick={goPlayer}>
      <CoverArt bookId={book.id} title={book.title} voice ebook={isEbook(book)} class="pbar-cover" />
      <span class="pbar-text">
        <span class="pbar-chapter">{$silenceText || chapterTitle}</span>
        <span class="pbar-book">{book.title}</span>
      </span>
    </button>

    <div class="pbar-centre">
      <div class="pbar-controls">
        <button class="ctl" aria-label="Previous chapter" onclick={() => void ctx?.jumps.by(() => ctx.controller.previousChapter())}><Icon name="prev" size={20} /></button>
        <button
          class="ctl"
          aria-label={`Skip back ${$settings.skipBackMs / 1000} seconds`}
          onclick={() => void ctx?.controller.skip(-$settings.skipBackMs)}
        ><Icon name="back" size={24} seconds={Math.round($settings.skipBackMs / 1000)} /></button>
        <button
          class={['ctl ctl-play', $silenceText ? 'no-sound' : '']}
          aria-label={st.playing ? 'Pause' : 'Play'}
          disabled={st.awaitingDecision}
          onclick={() => void ctx?.controller.togglePlay()}
        ><Icon name={st.playing ? 'pause' : 'play'} size={22} /></button>
        <button
          class="ctl"
          aria-label={`Skip forward ${$settings.skipForwardMs / 1000} seconds`}
          onclick={() => void ctx?.controller.skip($settings.skipForwardMs)}
        ><Icon name="forward" size={24} seconds={Math.round($settings.skipForwardMs / 1000)} /></button>
        <button class="ctl" aria-label="Next chapter" onclick={() => void ctx?.jumps.by(() => ctx.controller.nextChapter())}><Icon name="next" size={20} /></button>
      </div>
      <div class="pbar-scrub">
        <span class="pbar-time">{$clockText(shownMs)}</span>
        <input
          type="range"
          onkeydown={drawNow}
          aria-label="Seek"
          min="0"
          max={Math.max(1, chEnd - chStart)}
          step="1000"
          value={shownMs}
          onpointerdown={hold.press}
          onpointerup={letGo}
          onpointercancel={letGo}
          onblur={letGo}
          oninput={(e) => {
            if ($phase === 'closed' && !hold.cancelled) dragMs = Number(e.currentTarget.value);
            else e.currentTarget.value = String(shownMs);
          }}
          onchange={(e) => {
            if ($phase !== 'closed' || hold.cancelled) return;
            const v = Number(e.currentTarget.value);
            dragMs = null;
            void ctx?.jumps.by(() => ctx.controller.seekBook(chStart + v));
          }}
        />
        <span class="pbar-time">{timeLeft($clockText(Math.max(0, chEnd - chStart - shownMs)))}</span>
      </div>
    </div>

    <div class="pbar-right">
      <button aria-label={`Speed ${st.speed}×`} onclick={(e) => show('speed', e.currentTarget)}>{st.speed}×</button>
      <button
        aria-label={sleeping ? `Sleep timer, ${$clockText(st.sleepRemainingMs ?? 0)} left` : 'Sleep timer'}
        class={sleeping ? 'active' : ''}
        onclick={(e) => show('sleep', e.currentTarget)}
      ><Icon name="clock" size={18} /></button>
      <button aria-label="Chapters" onclick={(e) => show('chapters', e.currentTarget)}><Icon name="list" size={18} /></button>
      {#if canVolume}
        <label class="pbar-volume">
          <Icon name="volume" size={18} />
          <input
            type="range"
            aria-label="Volume"
            data-own-arrows
            min="0"
            max="1"
            step="0.05"
            bind:value={vol}
            oninput={(e) => ctx?.controller.setVolume(Number(e.currentTarget.value))}
          />
        </label>
      {/if}
    </div>
  </section>
  <!-- The player has its own; both read `playerSheet`. -->
  {#if $phase === 'closed'}<PlayerSheets />{/if}
{/if}

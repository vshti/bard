<script lang="ts">
import { getAppContext, hiddenBooks, indexEntries, isReset, library, progressByBook, settings, silenceText } from '../stores/app';
import { drawnState } from '../stores/drawnState';
import Icon from '../icons/Icon.svelte';
import CoverArt from './CoverArt.svelte';
import { isEbook } from '../../core/types';
import { draggable } from '../gestures/drag';
import { playerDrag } from '../gestures/playerDrag';
import { skipStep } from '../skip';
import { growFrom, playerLayer, sceneOpacity } from '../playerLayer';

// Glass mini player pinned above the bottom edge (mockup option B). Hidden
// until a book is open; tapping it, or dragging it up, opens the full player (Task 16).
const { progress } = playerLayer;
const st = $derived($drawnState);
/**
 * Not one that was reset, as it counts as never begun, nor a hidden one. While either plays, as from Android's widget,
 * it must have a way to stop.
 */
const book = $derived(
  st?.bookId && (st.playing || !(isReset($progressByBook[st.bookId]) || $hiddenBooks.has(st.bookId))) ? $library.books[st.bookId] : undefined,
);
const entry = $derived(st?.bookId ? $indexEntries[st.bookId] : undefined);
const pct = $derived(st && st.totalMs > 0 ? Math.min(1, st.bookMs / st.totalMs) : 0);
/** Not a second time, of a book that is one chapter by its own name. */
const chapterTitle = $derived.by(() => {
  const title = st && entry?.chapters[st.chapterIndex]?.title;
  return title && title !== book?.title ? title : '';
});
const backSec = $derived(Math.round($settings.skipBackMs / 1000));

function skipBack(): void {
  const ctx = getAppContext();
  if (ctx) skipStep(ctx, 'back');
}

async function toggle(): Promise<void> {
  const ctx = getAppContext();
  if (ctx) {
    try {
      await ctx.controller.togglePlay();
    } catch {
      // Playback errors surface on the player screen.
    }
  }
}

const drag = playerDrag('up');

function goPlayer(): void {
  growFrom(null);
  location.hash = '#/player';
}
</script>

<!-- Plan 1.2 Task 9 (M5): two sibling buttons, no interactive wrapper, so
     Enter/Space on play never also opens the player. -->
{#if st?.bookId && book}
  <div class="mini" style:opacity={1 - sceneOpacity($progress)} {@attach draggable(() => drag)}>
    <button class="mini-open" onclick={goPlayer} aria-label={`Open player for ${book.title}`}>
      <CoverArt bookId={book.id} title={book.title} voice ebook={isEbook(book)} class="mini-cover" />
      <span class="mini-text">
        <span class="mini-title">{book.title}</span>
        <!-- Always there, so that nothing moves when it comes. -->
        <span class="mini-chapter">{$silenceText || chapterTitle || '\u00a0'}</span>
        <span class="mini-bar"><span class="mini-fill" style="width: {(pct * 100).toFixed(2)}%"></span></span>
      </span>
    </button>
    <button class="mini-skip" aria-label={`Skip back ${backSec} seconds`} disabled={st.awaitingDecision} onclick={skipBack}><Icon name="back" size={26} seconds={backSec} /></button>
    <button
      class={['mini-toggle', $silenceText ? 'no-sound' : '']}
      aria-label={st.playing ? 'Pause' : 'Play'}
      disabled={st.awaitingDecision}
      onclick={() => void toggle()}
    ><Icon name={st.playing ? 'pause' : 'play'} size={18} /></button>
  </div>
{/if}

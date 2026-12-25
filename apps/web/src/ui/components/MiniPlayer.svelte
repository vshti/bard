<script lang="ts">
import { controllerState, coverUrls, getAppContext, indexEntries, library, placeholderGradient, silenceText } from '../stores/app';
import Icon from '../icons/Icon.svelte';
import { draggable } from '../gestures/drag';
import { playerDrag } from '../gestures/playerDrag';
import { playerLayer, sceneOpacity } from '../playerLayer';

// Glass mini player pinned above the bottom edge (mockup option B). Hidden
// until a book is open; tapping it, or dragging it up, opens the full player (Task 16).
const { progress } = playerLayer;
const st = $derived($controllerState);
const book = $derived(st?.bookId ? $library.books[st.bookId] : undefined);
const entry = $derived(st?.bookId ? $indexEntries[st.bookId] : undefined);
const url = $derived(st?.bookId ? ($coverUrls[st.bookId] as string | undefined) : undefined);
const pct = $derived(st && st.totalMs > 0 ? Math.min(1, st.bookMs / st.totalMs) : 0);
const chapterTitle = $derived(
  st && entry && entry.chapters[st.chapterIndex] ? entry.chapters[st.chapterIndex].title : book?.title ?? '',
);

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
  location.hash = '#/player';
}
</script>

<!-- Plan 1.2 Task 9 (M5): two sibling buttons, no interactive wrapper, so
     Enter/Space on play never also opens the player. -->
{#if st?.bookId && book}
  <div class="mini" style:opacity={1 - sceneOpacity($progress)} {@attach draggable(() => drag)}>
    <button class="mini-open" onclick={goPlayer} aria-label={`Open player for ${book.title}`}>
      <span
        class="mini-cover"
        style={url ? `background-image: url("${url}")` : `background: ${placeholderGradient(book.id)}`}
      ></span>
      <span class="mini-text">
        <span class="mini-title">{$silenceText || chapterTitle}</span>
        <span class="mini-bar"><span class="mini-fill" style="width: {(pct * 100).toFixed(2)}%"></span></span>
      </span>
    </button>
    <button
      class={['mini-toggle', $silenceText ? 'no-sound' : '']}
      aria-label={st.playing ? 'Pause' : 'Play'}
      disabled={st.awaitingDecision}
      onclick={() => void toggle()}
    ><Icon name={st.playing ? 'pause' : 'play'} size={18} /></button>
  </div>
{/if}

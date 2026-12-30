<script lang="ts">
  // Plan 1.3 Task 3: chapter-level scrubber (restyled from the old player-times).
  // 4 px track, white knob, labels: elapsed · Chapter · −remaining.
  // Seeks on change (release); shows dragged value on input without seeking.
  import { onDestroy } from 'svelte';
  import { sliderHold } from '../../gestures/drag';
  import { indexEntries, getAppContext } from '../../stores/app';
  import { clockText, timeLeft, drawNow, drawnState } from '../../stores/drawnState';
  import { chapterBounds } from '../../progress';

  interface Props {
    /** It shows the place, and changes nothing. */
    locked?: boolean;
    /** Plan 6.1: of a book that the player may not have. Without it: what the player says. */
    at?: { chapters: { startMs: number }[]; chapterIndex: number; bookMs: number; totalMs: number };
    onSeek?: (bookMs: number) => void;
    onDragStart?: () => void;
    onDragEnd?: () => void;
  }
  let { locked = false, at = undefined, onSeek = undefined, onDragStart, onDragEnd }: Props = $props();

  const ctx = getAppContext();
  const st = $derived($drawnState);
  const entry = $derived(st?.bookId ? $indexEntries[st.bookId] : undefined);
  const chapters = $derived(at?.chapters ?? entry?.chapters ?? []);

  const totalMs = $derived((at ?? st)?.totalMs ?? 0);
  const bookMs = $derived((at ?? st)?.bookMs ?? 0);
  const chapterIndex = $derived((at ?? st)?.chapterIndex ?? 0);

  const bounds = $derived(chapterBounds(chapters, chapterIndex, totalMs));
  const chDuration = $derived(Math.max(1, bounds.endMs - bounds.startMs));

  // Drag state: while dragging, show the dragged offset instead of live position.
  let dragOffsetMs = $state<number | null>(null);
  const shownOffset = $derived(dragOffsetMs ?? Math.max(0, bookMs - bounds.startMs));

  const elapsed = $derived($clockText(shownOffset));
  const remaining = $derived($clockText(Math.max(0, chDuration - shownOffset)));

  /** Android's Back lets go of the thumb. */
  const hold = sliderHold(() => (dragOffsetMs = null));
  onDestroy(hold.release);

  function handleInput(e: Event): void {
    const slider = e.currentTarget as HTMLInputElement;
    if (locked || hold.cancelled) slider.value = String(shownOffset);
    else dragOffsetMs = Number(slider.value);
  }

  function handleChange(e: Event): void {
    if (locked || hold.cancelled) {
      (e.currentTarget as HTMLInputElement).value = String(shownOffset);
      return;
    }
    const v = Number((e.currentTarget as HTMLInputElement).value);
    dragOffsetMs = null;
    if (onSeek) onSeek(bounds.startMs + v);
    else void ctx?.controller.seekBook(bounds.startMs + v);
  }

  // A thumb still held gives the bar back to the book.
  $effect(() => {
    if (!locked) return;
    dragOffsetMs = null;
    hold.release();
  });

  /** The thumb is let go. Without a `change` when it is back where it was; else that comes first. */
  function letGo(): void {
    hold.release();
    setTimeout(() => (dragOffsetMs = null));
  }

  function handlePointerDown(): void {
    if (!locked) hold.press();
    onDragStart?.();
  }

  function handlePointerUp(): void {
    onDragEnd?.();
    letGo();
  }
</script>

<div
  class="progress-block chapter-progress"
  data-progress
  style={`--f: ${Math.min(1, shownOffset / chDuration)}`}
>
  <div class="pl-track">
    <input
      class="pl-slider cp-slider"
      type="range"
      onkeydown={drawNow}
      aria-label="Chapter position"
      min="0"
      max={chDuration}
      step="500"
      value={shownOffset}
      oninput={handleInput}
      onchange={handleChange}
      onpointerdown={handlePointerDown}
      onpointerup={handlePointerUp}
      onpointercancel={handlePointerUp}
      onblur={letGo}
    />
  </div>
  <div class="pl-labels">
    <span class="pl-label cp-elapsed">{elapsed}</span>
    <span class="pl-label cp-mid">Chapter</span>
    <span class="pl-label">{timeLeft(remaining)}</span>
  </div>
</div>

<style>
  .chapter-progress {
    --track: 4px;
    --rest: rgba(255, 255, 255, 0.2);
    --fill: var(--book-accent);
    --knob: #ffffff;
    --knob-size: 12px;
  }
</style>

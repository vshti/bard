<script lang="ts">
  // Plan 1.3 Task 3: chapter-level scrubber (restyled from the old player-times).
  // 4 px track, white knob, labels: elapsed · Chapter · −remaining.
  // Seeks on change (release); shows dragged value on input without seeking.
  import { controllerState, indexEntries, formatClock, getAppContext } from '../../stores/app';
  import { chapterBounds } from '../../progress';

  interface Props {
    onDragStart?: () => void;
    onDragEnd?: () => void;
  }
  let { onDragStart, onDragEnd }: Props = $props();

  const ctx = getAppContext();
  const st = $derived($controllerState);
  const entry = $derived(st?.bookId ? $indexEntries[st.bookId] : undefined);
  const chapters = $derived(entry?.chapters ?? []);

  const totalMs = $derived(st?.totalMs ?? 0);
  const bookMs = $derived(st?.bookMs ?? 0);
  const chapterIndex = $derived(st?.chapterIndex ?? 0);

  const bounds = $derived(chapterBounds(chapters, chapterIndex, totalMs));
  const chDuration = $derived(Math.max(1, bounds.endMs - bounds.startMs));

  // Drag state: while dragging, show the dragged offset instead of live position.
  let dragOffsetMs = $state<number | null>(null);
  const shownOffset = $derived(dragOffsetMs ?? Math.max(0, bookMs - bounds.startMs));

  const elapsed = $derived(formatClock(shownOffset));
  const remaining = $derived(formatClock(Math.max(0, chDuration - shownOffset)));

  function handleInput(e: Event): void {
    dragOffsetMs = Number((e.currentTarget as HTMLInputElement).value);
  }

  function handleChange(e: Event): void {
    const v = Number((e.currentTarget as HTMLInputElement).value);
    dragOffsetMs = null;
    void ctx?.controller.seekBook(bounds.startMs + v);
  }

  function handlePointerDown(): void {
    onDragStart?.();
  }

  function handlePointerUp(): void {
    onDragEnd?.();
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
      aria-label="Chapter position"
      min="0"
      max={chDuration}
      step="500"
      value={shownOffset}
      oninput={handleInput}
      onchange={handleChange}
      onpointerdown={handlePointerDown}
      onpointerup={handlePointerUp}
    />
  </div>
  <div class="pl-labels">
    <span class="pl-label cp-elapsed">{elapsed}</span>
    <span class="pl-label cp-mid">Chapter</span>
    <span class="pl-label">−{remaining}</span>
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

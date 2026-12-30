<script lang="ts">
  // Plan 1.3 Task 3: book-level progress bar with chapter ticks.
  // Accessible range input, accent knob (--book-accent), labels: elapsed · Book · N% · −left.
  // Seeks on change (release); shows dragged value on input without seeking.
  import { onDestroy } from 'svelte';
  import { sliderHold } from '../../gestures/drag';
  import { indexEntries, getAppContext } from '../../stores/app';
  import { clockText, timeLeft, drawNow, drawnState } from '../../stores/drawnState';
  import { createEndsAt } from '../../stores/endsAt';
  import { bookFraction, chapterTicks, bookMsAt } from '../../progress';

  interface Props {
    /** It shows the place, and changes nothing. */
    locked?: boolean;
    onDragStart?: () => void;
    onDragEnd?: () => void;
  }
  let { locked = false, onDragStart, onDragEnd }: Props = $props();

  const ctx = getAppContext();
  const st = $derived($drawnState);
  const entry = $derived(st?.bookId ? $indexEntries[st.bookId] : undefined);
  const chapters = $derived(entry?.chapters ?? []);

  const totalMs = $derived(st?.totalMs ?? 0);
  const bookMs = $derived(st?.bookMs ?? 0);

  // Drag state: while dragging, show the dragged fraction instead of live position.
  let dragFraction = $state<number | null>(null);
  const shownFraction = $derived(dragFraction ?? bookFraction(bookMs, totalMs));
  const shownBookMs = $derived(Math.round(shownFraction * totalMs));

  const elapsed = $derived($clockText(shownBookMs));
  const percent = $derived(Math.round(shownFraction * 100));
  const left = $derived($clockText(Math.max(0, totalMs - shownBookMs)));

  const ticks = $derived(chapterTicks(chapters, totalMs));

  const endsAt = createEndsAt();
  const ends = $derived($endsAt(Math.max(0, totalMs - shownBookMs)));

  /** Android's Back lets go of the thumb. */
  const hold = sliderHold(() => (dragFraction = null));
  onDestroy(hold.release);

  function handleInput(e: Event): void {
    const slider = e.currentTarget as HTMLInputElement;
    if (locked || hold.cancelled) slider.value = String(shownFraction);
    else dragFraction = Number(slider.value);
  }

  function handleChange(e: Event): void {
    if (locked || hold.cancelled) {
      (e.currentTarget as HTMLInputElement).value = String(shownFraction);
      return;
    }
    const v = Number((e.currentTarget as HTMLInputElement).value);
    dragFraction = null;
    void ctx?.jumps.by(() => ctx.controller.seekBook(bookMsAt(v, totalMs)));
  }

  // A thumb still held gives the bar back to the book.
  $effect(() => {
    if (!locked) return;
    dragFraction = null;
    hold.release();
  });

  /** The thumb is let go. Without a `change` when it is back where it was; else that comes first. */
  function letGo(): void {
    hold.release();
    setTimeout(() => (dragFraction = null));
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

<div class="progress-block book-progress" data-progress style={`--f: ${shownFraction}`}>
  <div class="pl-track">
    <input
      class="pl-slider bp-slider"
      type="range"
      onkeydown={drawNow}
      aria-label="Book position"
      min="0"
      max="1"
      step="0.001"
      value={shownFraction}
      oninput={handleInput}
      onchange={handleChange}
      onpointerdown={handlePointerDown}
      onpointerup={handlePointerUp}
      onpointercancel={handlePointerUp}
      onblur={letGo}
    />
    <div class="bp-ticks" aria-hidden="true">
      {#each ticks as t (t)}
        <span class="bp-tick" style={`--t: ${t}`}></span>
      {/each}
    </div>
  </div>
  <div class="pl-labels">
    <span class="pl-label bp-elapsed">{elapsed}</span>
    <span class="pl-label bp-mid">Book · {percent}%{#if ends}<span class="pl-ends">{` · ends ${ends}`}</span>{/if}</span>
    <span class="pl-label">{timeLeft(left)}</span>
  </div>
</div>

<style>
  /* Mockup .bk: thinner and quieter than the chapter bar, with an accent knob. */
  .book-progress {
    --track: 3px;
    --rest: rgba(255, 255, 255, 0.14);
    --fill: color-mix(in srgb, var(--book-accent) 65%, transparent);
    --knob: var(--book-accent);
    --knob-size: 10px;
  }

  .bp-ticks {
    position: absolute;
    inset: 0;
    pointer-events: none;
  }

  /* Chapter starts are cut out of the bar, at the spot the knob would be. */
  .bp-tick {
    position: absolute;
    top: 50%;
    left: calc(var(--knob-size) / 2 + var(--t) * (100% - var(--knob-size)));
    width: 1px;
    height: 5px;
    background: rgba(6, 15, 16, 0.8);
    transform: translate(-50%, -50%);
  }
</style>

<script lang="ts">
  /**
   * Plan 11: how far the book is, and a way to drag through it. It only says where it is held; what that shows, and
   * that nothing of it is a place in the book, is the reader's part.
   */
  import { onDestroy } from 'svelte';
  import { sliderHold } from '../gestures/drag';

  let {
    at,
    most,
    origin,
    starts,
    page,
    text,
    onSkim,
    onLetGo,
    onCancel,
    onDone,
  }: {
    /** Of the page that shows, in units of the whole book. */
    at: number;
    most: number;
    /** Where the reader came from; null: nowhere else. */
    origin: number | null;
    /** Of the chapters. */
    starts: number[];
    /** What one press of an arrow moves by. */
    page: number;
    /** What a screen reader says of the place. */
    text: string;
    onSkim: (at: number) => void;
    onLetGo: () => void;
    onCancel: () => void;
    /** The keys go to the page again. */
    onDone: () => void;
  } = $props();

  /** So near to where it was picked up it is back there: a finger can't meet one page. */
  const NEAR_PX = 5;
  /** After the last key. */
  const KEYS_REST_MS = 700;
  /** Closer than this the marks would be a line of their own. */
  const LEAST_APART = 1 / 60;

  let slider: HTMLInputElement;
  /** While it is held. */
  let held = $state<number | null>(null);
  let from = 0;
  const value = $derived(Math.min(most, held ?? at));
  const share = (units: number): number => (most > 0 ? Math.min(1, Math.max(0, units / most)) : 0);
  const marks = $derived.by(() => {
    const shares = [...new Set(starts)].filter((u) => u > 0 && u < most).map(share).sort((a, b) => a - b);
    return shares.length < 1 / LEAST_APART ? shares.filter((s, i) => i === 0 || s - shares[i - 1]! >= LEAST_APART / 2) : [];
  });

  let keys: ReturnType<typeof setTimeout> | undefined;
  function drop(): void {
    clearTimeout(keys);
    keys = undefined;
    hold.release();
    held = null;
  }
  function cancel(): void {
    if (held === null) return;
    drop();
    onCancel();
  }
  /** Android's Back. The finger may still be there, and says nothing any more. */
  const hold = sliderHold(() => {
    if (held === null) return;
    held = null;
    onCancel();
  });
  onDestroy(cancel);

  function onInput(): void {
    if (hold.cancelled) return void (slider.value = String(value));
    const wanted = Number(slider.value);
    const near = slider.clientWidth > 0 ? (NEAR_PX / slider.clientWidth) * most : 0;
    if (held === null) from = at;
    held = Math.abs(wanted - from) <= near ? from : wanted;
    onSkim(held);
  }
  function letGo(): void {
    if (held === null) return hold.release();
    drop();
    onLetGo();
  }
  function onUp(): void {
    // The last `input` of a tap can come after this.
    setTimeout(() => {
      if (keys) return;
      letGo();
      onDone();
    });
  }

  function onKey(e: KeyboardEvent): void {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      cancel();
      return onDone();
    }
    if (e.key === 'Enter') return letGo();
    const now = held ?? at;
    const next = starts.find((s) => s > now);
    const before = starts.filter((s) => s < now).at(-1);
    const to = {
      ArrowRight: now + page, ArrowUp: now + page, ArrowLeft: now - page, ArrowDown: now - page,
      PageUp: next ?? most, PageDown: before ?? 0, Home: 0, End: most,
    }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    if (held === null) from = at;
    held = Math.min(most, Math.max(0, to));
    onSkim(held);
    clearTimeout(keys);
    keys = setTimeout(letGo, KEYS_REST_MS);
  }
</script>

<div class="reader-skim" style:--f={share(value)}>
  {#each marks as s (s)}<i style:--s={s}></i>{/each}
  {#if origin !== null}<i class="origin" style:--s={share(origin)}></i>{/if}
  <input
    bind:this={slider}
    class="pl-slider"
    type="range"
    aria-label="Skim through the book"
    aria-valuetext={text}
    min="0"
    max={most}
    step="1"
    {value}
    oninput={onInput}
    onkeydown={onKey}
    onpointerdown={() => hold.press()}
    onpointerup={onUp}
    onpointercancel={cancel}
    onblur={letGo}
  />
</div>

<script lang="ts">
  /**
   * What is being said, right of the cover, with the lines before and after it: it turns as the wheel for the time of an
   * alarm does. A finger or the mouse wheel turns it too, to look back or ahead, and then a tap on a line plays from
   * there. Left alone, it goes back to the voice. The text of an audiobook is what Bard wrote down; an ebook that is
   * narrated has its own, which is fetched some sentences at a time.
   */
  import { onDestroy, onMount, untrack } from 'svelte';
  import { cubicOut } from 'svelte/easing';
  import { Tween } from 'svelte/motion';
  import { UnreadableError } from '../../../app/reading';
  import type { Narration, Sentence } from '../../../core/reading/narration';
  import type { SpokenText } from '../../../core/spoken/text';
  import { bookMsAt } from '../../../core/sync/place';
  import { reducedMotion } from '../../motion';
  import { controllerState, getAppContext } from '../../stores/app';
  import { eInk } from '../../stores/eInk';
  import { WheelRows, type Row, type WheelText } from '../../textWheel';

  let { bookId, text, isHeld, onUse }: {
    bookId: string;
    /** Of an audiobook. Null: a narrated ebook. */
    text: SpokenText | null;
    /** A finger that is held still plays faster, and turns nothing. */
    isHeld: () => boolean;
    /** The press was for the wheel: it is no tap on the player. */
    onUse: () => void;
  } = $props();

  const ctx = getAppContext();
  /** Rows on either side of the middle one. */
  const AROUND = 3;
  const DEGREES = 21;
  const LOOK_EVERY_MS = 200;
  const BACK_AFTER_MS = 5_000;
  const SLOP_PX = 8;
  /** So many sentences of an ebook are fetched at a time, and that long after trouble again. */
  const BEFORE = 12;
  const AFTER = 24;
  const AGAIN_MS = 15_000;
  /** How long a wheel that is let go runs on. */
  const RUN_MS = 220;

  let box = $state<HTMLElement | null>(null);
  let width = $state(0);
  let height = $state(0);
  /** The letters are here only after a while, and each has its own width. */
  let fonts = $state(0);
  onMount(() => {
    void document.fonts?.ready.then(() => !gone && fonts++);
  });

  // ---- the words of an ebook

  let narration = $state.raw<Narration | null>(null);
  let problem = $state('');
  /** Counts what has come. */
  let came = $state(0);
  let words = new Map<number, string>();
  let fetching = false;
  let notBefore = 0;
  let gone = false;
  onDestroy(() => (gone = true));

  async function fetchNow(job: () => Promise<void>): Promise<void> {
    if (fetching || gone || performance.now() < notBefore) return;
    fetching = true;
    try {
      await job();
      problem = '';
    } catch (err) {
      notBefore = performance.now() + AGAIN_MS;
      problem = err instanceof UnreadableError && err.why === 'offline' ? 'The text needs a connection.' : "Bard can't read the text of this book.";
    } finally {
      fetching = false;
    }
    if (!gone) came++;
  }
  function fetchAround(index: number): void {
    const its = narration;
    if (!its) return;
    void fetchNow(async () => {
      const wanted: Sentence[] = [];
      for (let i = index - BEFORE; i < index + AFTER; i++) {
        const s = words.has(i) ? null : its.sentence(i);
        if (s) wanted.push(s);
      }
      const found = await ctx!.reading.wordsOf(bookId, wanted);
      wanted.forEach((s, i) => words.set(s.index, found[i] ?? ''));
    });
  }

  const lines = $derived(text ?? narration);
  const source = $derived.by((): WheelText | null => {
    if (text) return { has: (i) => i >= 0 && i < text.count, words: (i) => text.wordsOf([text.sentence(i)!])[0]! };
    const its = narration;
    return (
      its && {
        has: (i) => its.sentence(i) !== null,
        words: (i) => {
          const known = words.get(i);
          if (known === undefined) fetchAround(i);
          return known ?? null;
        },
      }
    );
  });

  const rows = $derived.by(() => {
    void fonts;
    if (!source || !box || width < 40) return null;
    const style = getComputedStyle(box);
    const pen = document.createElement('canvas').getContext('2d');
    if (pen) pen.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    return new WheelRows(source, (row) => (pen ? pen.measureText(row).width <= width - 2 : row.length <= 30));
  });

  /** The row in the middle; between two while it turns. */
  const at = new Tween(0, { easing: cubicOut });
  /** The one that is read. Null: its words aren't here. */
  let said = $state.raw<Row | null>(null);
  /** This part of the audiobook isn't written down yet. */
  let isAhead = $state(false);
  /** Somebody turned it. */
  let looks = $state(false);

  const turn = (to: number, ms: number): void => void at.set(to, { duration: $eInk || reducedMotion() ? 0 : ms });

  function look(): void {
    if (!ctx) return;
    if (!lines) return void fetchNow(async () => void (narration = await ctx.reading.narrationOf(bookId)));
    if (!rows) return;
    const { partIndex, offsetMs } = ctx.controller.exactly();
    const s = lines.at(partIndex, offsetMs);
    isAhead = !s;
    if (!s) return void (said = null);
    if (looks) return;
    const found = rows.find(s.index, (offsetMs - s.beginMs) / Math.max(1, s.endMs - s.beginMs));
    if (!found) return; // the last lines stay for the moment it takes
    const { at: to, fresh } = found;
    const first = said === null;
    said = rows.row(to);
    if (to !== at.target || fresh) turn(to, fresh || first ? 0 : Math.min(900, 380 + 40 * Math.abs(to - at.current)));
  }

  // Other rows, or another text: it is on no row yet.
  $effect(() => {
    void rows;
    untrack(() => {
      looks = false;
      said = null;
      look();
    });
  });
  $effect(() => {
    void $controllerState;
    void came;
    untrack(look);
  });
  const playing = $derived($controllerState?.playing ?? false);
  $effect(() => {
    if (!playing) return;
    const timer = setInterval(look, LOOK_EVERY_MS);
    return () => clearInterval(timer);
  });

  const shown = $derived.by(() => {
    void came;
    if (!rows || !said) return [];
    const middle = Math.round(at.current);
    return Array.from({ length: 2 * AROUND + 3 }, (_, i) => rows.row(middle - AROUND - 1 + i)).filter((r) => r !== null);
  });

  /** On the rim of a wheel; flat on an e-ink screen. */
  function place(row: Row): string {
    const off = row.at - at.current;
    const far = Math.abs(off);
    const fade = Math.max(0, 1 - far / (AROUND + 0.6));
    if ($eInk) return `transform: translateY(${off * height}px); visibility: ${far > 2 ? 'hidden' : 'visible'}`;
    const angle = (off * DEGREES * Math.PI) / 180;
    const radius = height / ((DEGREES * Math.PI) / 180);
    const bright = (row.index === said?.index ? 1 : 0.75) * fade;
    return `transform: translateY(${(Math.sin(angle) * radius).toFixed(2)}px) translateZ(${((Math.cos(angle) - 1) * radius).toFixed(2)}px) rotateX(${(-off * DEGREES).toFixed(2)}deg); opacity: ${(far < 1 ? 1 - far * (1 - bright) : bright).toFixed(3)}`;
  }

  // ---- turned by hand

  let back: ReturnType<typeof setTimeout> | undefined;
  function returnSoon(): void {
    clearTimeout(back);
    back = setTimeout(() => {
      looks = false;
      look();
    }, BACK_AFTER_MS);
  }
  onDestroy(() => clearTimeout(back));

  /** Not beyond the first and the last line. */
  function within(to: number): number {
    if (!rows) return to;
    let row = Math.round(to);
    const step = row > at.current ? -1 : 1;
    while (!rows.row(row) && Math.abs(row - at.current) > 1) row += step;
    return rows.row(row) ? row : (said?.at ?? row);
  }

  async function playFrom(row: Row): Promise<void> {
    const s = lines?.sentence(row.index);
    clearTimeout(back);
    looks = false;
    if (!s || !ctx || $controllerState?.bookId !== bookId) return;
    const toMs = text ? text.bookMsOf(s) : bookMsAt(s.file, s.beginMs, narration!.parts.parts);
    await ctx.jumps.by(() => ctx.controller.seekBook(toMs));
    if (!$controllerState?.playing) await ctx.controller.playOpened(bookId);
  }

  function turnable(node: HTMLElement): () => void {
    let press: { id: number; y: number; from: number; turns: boolean; samples: Array<{ t: number; y: number }> } | null = null;
    const down = (e: PointerEvent): void => {
      if (!e.isPrimary || (e.pointerType === 'mouse' && e.button !== 0) || !said) return;
      press = { id: e.pointerId, y: e.clientY, from: at.current, turns: false, samples: [] };
    };
    const move = (e: PointerEvent): void => {
      if (e.pointerId !== press?.id || isHeld()) return;
      if (!press.turns) {
        if (Math.abs(e.clientY - press.y) < SLOP_PX) return;
        // From here, or it would leap by what it took to tell a turn from a tap.
        press = { ...press, y: e.clientY, from: at.current, turns: true };
        looks = true;
        clearTimeout(back);
        onUse();
      }
      press.samples = [...press.samples.filter((s) => e.timeStamp - s.t < 100), { t: e.timeStamp, y: e.clientY }];
      const to = press.from - (e.clientY - press.y) / height;
      if (rows?.row(Math.round(to))) turn(to, 0);
    };
    const up = (e: PointerEvent): void => {
      if (e.pointerId !== press?.id) return;
      const { turns, samples } = press;
      press = null;
      if (turns) {
        const first = samples[0];
        const speed = first && e.timeStamp > first.t ? (e.clientY - first.y) / (e.timeStamp - first.t) : 0;
        turn(within(at.current - (speed * RUN_MS) / height), 420);
        returnSoon();
        return;
      }
      if (!looks || isHeld() || e.type === 'pointercancel') return;
      const box = node.getBoundingClientRect();
      const row = [...node.querySelectorAll<HTMLElement>('.wheel-row')].find((el) => {
        const r = el.getBoundingClientRect();
        return e.clientY >= Math.max(box.top, r.top) && e.clientY < Math.min(box.bottom, r.bottom);
      });
      const its = row && rows?.row(Number(row.dataset.at));
      if (!its) return;
      onUse();
      void playFrom(its);
    };
    const scroll = (e: WheelEvent): void => {
      if (!said || e.ctrlKey || !e.deltaY) return;
      e.preventDefault();
      looks = true;
      const by = e.deltaMode === 0 ? e.deltaY / 50 : e.deltaY;
      turn(within(at.target + Math.sign(by) * Math.max(1, Math.min(AROUND, Math.round(Math.abs(by))))), 260);
      returnSoon();
    };
    node.addEventListener('pointerdown', down);
    node.addEventListener('wheel', scroll, { passive: false });
    window.addEventListener('pointermove', move);
    // Before the player hears of it.
    window.addEventListener('pointerup', up, true);
    window.addEventListener('pointercancel', up, true);
    return () => {
      node.removeEventListener('pointerdown', down);
      node.removeEventListener('wheel', scroll);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up, true);
      window.removeEventListener('pointercancel', up, true);
    };
  }
</script>

<div class={['wheel', { looks }]} role="group" aria-label="Text of the book" data-no-drag {@attach turnable}>
  <div class="wheel-rows" bind:this={box} bind:clientWidth={width}>
    <!-- As high as a row, which the style decides. -->
    <span class="wheel-size" aria-hidden="true" bind:clientHeight={height}></span>
    {#each shown as row (row.at)}
      <p class={['wheel-row', { now: row.at === Math.round(at.current), being: row.index === said?.index }]} data-at={row.at} style={place(row)}>{row.text}</p>
    {/each}
    {#if !said && (isAhead || problem)}<p class="wheel-none" role="status">{problem || 'This part of the book isn’t written down yet.'}</p>{/if}
  </div>
  {#if looks}<p class="wheel-note">Tap a line to play from there</p>{/if}
</div>

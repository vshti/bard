<script lang="ts">
  // Plan 6.3, "What did they just say?": the last sentences of a narrated ebook. It goes along with the voice. A tap
  // on one says it again, and the book waits where it is.
  import { onDestroy, tick, untrack } from 'svelte';
  import { readable } from 'svelte/store';
  import type { Narration, Sentence } from '../../../core/reading/narration';
  import { UnreadableError } from '../../../app/reading';
  import { controllerState, getAppContext } from '../../stores/app';

  /** Before the one that is spoken: about half a minute. */
  const BEFORE = 6;

  const ctx = getAppContext();
  const bookId = $derived($controllerState?.bookId ?? null);

  let narration = $state.raw<Narration | null>(null);
  /** From this sentence on, to the last one that was spoken while this is open. */
  let from = $state(0);
  let to = $state(-1);
  let now = $state(-1);
  let words = $state.raw<Record<number, string>>({});
  let problem = $state('');
  /** The one that was tapped can't be played. */
  let mute = $state(false);
  let list = $state<HTMLElement | null>(null);
  /** Not while the listener reads further up. */
  let follows = true;
  let top = 0;

  $effect(() => {
    const id = bookId;
    narration = null;
    words = {};
    problem = '';
    to = -1;
    follows = true;
    if (!ctx || !id) return;
    ctx.reading.narrationOf(id).then((n) => {
      if (id === bookId) narration = n;
    }, failedFor(id));
  });

  const failedFor = (id: string) => (err: unknown): void => {
    if (id !== bookId) return;
    problem = err instanceof UnreadableError && err.why === 'offline' ? 'The text needs a connection.' : "Bard can't read the text of this book.";
  };

  /** Where the voice is. */
  $effect(() => {
    void $controllerState?.bookMs;
    if (!ctx || !narration) return;
    const { partIndex, offsetMs } = ctx.controller.exactly();
    const s = narration.at(partIndex, offsetMs);
    if (!s) return;
    now = s.index;
    untrack(() => {
      if (to < 0 || s.index < from || s.index > to + 1) {
        from = Math.max(0, s.index - BEFORE);
        to = s.index;
      } else to = Math.max(to, s.index);
    });
  });

  const shown = $derived.by((): Sentence[] => {
    if (!narration || to < 0) return [];
    return Array.from({ length: to - from + 1 }, (_, i) => narration!.sentence(from + i)!);
  });

  $effect(() => {
    const id = bookId;
    const missing = shown.filter((s) => words[s.index] === undefined);
    if (!ctx || !id || missing.length === 0) return;
    ctx.reading.wordsOf(id, missing).then((found) => {
      if (id !== bookId) return;
      problem = '';
      words = { ...words, ...Object.fromEntries(missing.map((s, i) => [s.index, found[i]!])) };
    }, failedFor(id));
  });

  const current = (): Element | null => list?.querySelector('[aria-current="true"]') ?? null;
  const hasNow = $derived(words[now] !== undefined);
  const hasWords = $derived(shown.some((s) => words[s.index]));

  // The newest is at the end, where the eye starts.
  $effect(() => {
    void now;
    if (hasNow) void tick().then(() => follows && current()?.scrollIntoView?.({ block: 'nearest' }));
  });

  function onScroll(): void {
    const at = current()?.getBoundingClientRect();
    const box = list?.getBoundingClientRect();
    if (!list || !at || !box) return;
    // Back down at what is spoken, it goes along again.
    const isDown = list.scrollTop > top;
    top = list.scrollTop;
    follows = (isDown || follows) && at.top < box.bottom && at.bottom > box.top;
  }

  /** They come in at the top, and that is where they are looked for. */
  function earlier(): void {
    from = Math.max(0, from - BEFORE);
    follows = false;
    if (list) list.scrollTop = 0;
  }

  const again = ctx?.sayAgain;
  const saying = again?.saying ?? readable(null);
  onDestroy(() => again?.stop());

  function sayAgain(s: Sentence): void {
    mute = false;
    again?.say(s).catch(() => (mute = true));
  }
</script>

<div class="just-said" bind:this={list} onscroll={onScroll}>
  {#if problem}
    <p class="sheet-note" role="status">{problem}</p>
  {:else}
    {#if from > 0 && hasWords}
      <button class="said-earlier" onclick={earlier}>Earlier</button>
    {/if}
    {#each shown as s (s.index)}
      {#if words[s.index]}
        <button class={["said", { saying: s.index === $saying }]} aria-current={s.index === now} onclick={() => sayAgain(s)}>{words[s.index]}</button>
      {/if}
    {/each}
    {#if !hasWords}<p class="sheet-note">Getting the text…</p>{/if}
  {/if}
</div>
{#if !problem && hasWords}
  <p class="sheet-note" role="status">{mute ? "This sentence can't be played right now" : 'Tap a sentence to hear it again. The book waits where it is.'}</p>
{/if}

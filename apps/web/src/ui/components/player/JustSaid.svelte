<script lang="ts">
  // Plan 6.3, "What did they just say?": the last sentences of a narrated ebook, or of an audiobook that is written
  // down. It goes along with the voice. A tap on one says it again, and the book waits where it is. An audiobook has no
  // page, so there it can also be searched, and a line explained.
  import { onDestroy, tick, untrack } from 'svelte';
  import { readable } from 'svelte/store';
  import type { Sentence } from '../../../core/reading/narration';
  import { MOST_FOUND, type Lines } from '../../../core/spoken/text';
  import { UnreadableError } from '../../../app/reading';
  import { explainLine } from '../../spokenActs';
  import { controllerState, formatClock, getAppContext, indexEntries } from '../../stores/app';
  import { playerSheet, sheetAnchor } from '../../stores/layout';

  /** Before the one that is spoken: about half a minute. */
  const BEFORE = 6;

  const ctx = getAppContext();
  const bookId = $derived($controllerState?.bookId ?? null);

  const written = ctx?.spoken?.now ?? readable(null);
  const isNarrated = $derived(!!bookId && !!$indexEntries[bookId]?.ebook);
  /** Of an audiobook. It grows while the book is written down. */
  const text = $derived(!isNarrated && $written?.bookId === bookId ? $written!.text : null);

  let narrated = $state.raw<Lines | null>(null);
  const narration = $derived<Lines | null>(text ?? narrated);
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
    narrated = null;
    chosen = null;
    query = '';
    words = {};
    problem = '';
    to = -1;
    follows = true;
    if (!ctx || !id || !isNarrated) return;
    ctx.reading.narrationOf(id).then((n) => {
      if (id === bookId) narrated = n;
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
    isAhead = !s;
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
    (text ? Promise.resolve(text.wordsOf(missing)) : ctx.reading.wordsOf(id, missing)).then((found) => {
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

  /** What is asked about: the sentence that was tapped last. */
  let chosen = $state.raw<Sentence | null>(null);
  /** The book is written down only up to somewhere before this. */
  let isAhead = $state(false);
  const canExplain = ctx?.explain?.hasKey ?? readable(false);

  function sayAgain(s: Sentence): void {
    mute = false;
    chosen = s;
    // What it can do now is under it, perhaps below the edge.
    void tick().then(() => list?.querySelector('.said-ways')?.scrollIntoView?.({ block: 'nearest' }));
    again?.say(s).catch(() => (mute = true));
  }

  function close(): void {
    playerSheet.set('');
    sheetAnchor.set(null);
  }
  async function playFrom(bookMs: number): Promise<void> {
    again?.stop();
    close();
    await ctx?.jumps.by(() => ctx.controller.seekBook(bookMs));
    if (bookId && !$controllerState?.playing) await ctx?.controller.playOpened(bookId);
  }
  function explain(s: Sentence): void {
    if (!ctx || !bookId || !text) return;
    again?.stop();
    close();
    void explainLine(ctx, bookId, text, s);
  }

  let query = $state('');
  const searches = $derived(query.trim().length > 1);
  const hits = $derived(text && searches ? text.search(query) : []);
</script>

{#if text}
  <input class="said-search" data-waits type="search" aria-label="Search for a spoken line" placeholder="Search for a spoken line" autocomplete="off" spellcheck="false" enterkeyhint="search" bind:value={query} />
{/if}
{#if text && searches}
  <p class="sheet-note" role="status">{hits.length === 0 ? `Nothing found${$written?.whole ? '' : ' in what is written down so far'}. Invented names can be misspelt.` : hits.length >= MOST_FOUND ? `The first ${MOST_FOUND} are shown` : hits.length === 1 ? '1 place' : `${hits.length} places`}</p>
  <div class="just-said">
    {#each hits as hit (`${hit.sentence.index} ${hit.before.length}`)}
      <button class="said" onclick={() => void playFrom(hit.bookMs)}>
        <small class="said-where">{[text.chapters[hit.sentence.place.chapter]?.title, formatClock(hit.bookMs)].filter(Boolean).join(' · ')}</small>
        {hit.before}<b>{hit.match}</b>{hit.after}
      </button>
    {/each}
  </div>
{:else}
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
        {#if text && chosen?.index === s.index}
          <div class="said-ways">
            <button onclick={() => void playFrom(text.bookMsOf(s))}>Play from here</button>
            {#if $canExplain}<button aria-haspopup="dialog" onclick={() => explain(s)}>Explain</button>{/if}
          </div>
        {/if}
      {/if}
    {/each}
    {#if !hasWords}<p class="sheet-note">{text && isAhead ? 'This part of the book isn’t written down yet.' : 'Getting the text…'}</p>{/if}
  {/if}
</div>
{#if !problem && hasWords}
  <p class="sheet-note" role="status">{mute ? "This sentence can't be played right now" : 'Tap a sentence to hear it again. The book waits where it is.'}</p>
{/if}
{/if}

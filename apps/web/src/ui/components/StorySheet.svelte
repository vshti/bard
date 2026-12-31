<script lang="ts">
  /**
   * The story so far: the earlier books of a series, told again before the next one is begun. Only the one that is
   * opened is asked about, as each may cost something. Over whatever offered it, the open ebook too.
   */
  import { onMount, untrack } from 'svelte';
  import { get } from 'svelte/store';
  import type { BookToTell, Explaining } from '../../app/explain';
  import { NotOnDeviceError } from '../../core/reading/ebookFiles';
  import { isEbook } from '../../core/types';
  import { historyStep } from '../historyStep';
  import Icon from '../icons/Icon.svelte';
  import ExplainTalk from '../reader/ExplainTalk.svelte';
  import '../reader/reader.css';
  import { parseRoute } from '../router';
  import { leftOut, type EarlierBook } from '../storySoFar';
  import { getAppContext, indexEntries, library, openAndShow, shownLibrary } from '../stores/app';
  import { earlierBooks } from '../stores/storySoFar';
  import Sheet from './Sheet.svelte';

  let { bookId, onClose }: { bookId: string; onClose: () => void } = $props();

  const ctx = getAppContext()!;
  const book = $derived($library.books[bookId]);
  /** As they were when it opened. */
  const books = get(earlierBooks(untrack(() => bookId)));
  const told = books.filter((b) => b.isDone && b.textId);
  let shown = $state<number | null>(null);
  let explaining = $state.raw<Explaining | null>(null);

  /** An ebook's own text, or what was heard in an audiobook. */
  async function textOf(id: string): Promise<BookToTell> {
    const own = $library.books[id];
    if (!own || isEbook(own)) return ctx.reading.textOf(id);
    const heard = await ctx.spoken.textOf(id);
    // Of half a book it would tell half a story.
    if (!heard?.whole) throw new NotOnDeviceError();
    return ctx.spoken.asBook(id, heard.text);
  }
  function tell(b: EarlierBook | undefined): void {
    shown = b?.index ?? null;
    explaining = b ? ctx.explain!.story(b.textId!, () => textOf(b.textId!)) : null;
  }
  tell(told[0]);
  onMount(() => historyStep('storySheet', onClose));

  const series = $derived(book?.seriesId ? $shownLibrary.series[book.seriesId]?.title : undefined);
  const isUnder = $derived.by(() => {
    const route = parseRoute(location.hash);
    return route.name === 'read' && route.bookId === bookId;
  });
  /** The sheet's step in the browser's history goes first, or it would take away what opens next. */
  function start(): void {
    const next = book!;
    const go = (): void => void openAndShow(next);
    if (history.state?.storySheet) window.addEventListener('popstate', () => setTimeout(go), { once: true });
    else go();
    onClose();
  }
</script>

<Sheet open side title="The story so far" {onClose}>
  <div class="story">
    {#if book}<p class="story-for">{series ? `In ${series}, before` : 'Before'} {book.title}</p>{/if}
    {#each told as b (b.index)}
      <section>
        <h3>
          <button class="story-book" aria-expanded={shown === b.index} onclick={() => tell(shown === b.index ? undefined : b)}>
            <span>{#if !/^(book|volume|vol\b)/i.test(b.title)}<small>Book {b.index}</small>{/if}{b.title}</span>
            <Icon name="chevron-down" size={18} />
          </button>
        </h3>
        {#if shown === b.index}{#key b.index}<ExplainTalk {explaining} kind="story" />{/key}{/if}
      </section>
    {/each}
    {#each leftOut(books) as line (line)}<p class="story-note">{line}</p>{/each}
    {#if book && !isUnder && !$indexEntries[book.id]?.ebook?.locked}
      <button class="primary story-start" onclick={start}><Icon name={isEbook(book) ? 'book' : 'play'} size={18} /> {isEbook(book) ? 'Read' : 'Play'} {book.title}</button>
    {/if}
  </div>
</Sheet>

<style>
  .story {
    --ink: var(--text);
    --ink-dim: var(--text-dim);
    --acc: var(--accent);
    --on-acc: var(--accent-on);
    --page: transparent;
    --line: rgb(255 255 255 / 0.14);
  }

  .story-for,
  .story-note {
    margin: 0 0 12px;
    color: var(--text-dim);
    font-size: 14px;
    line-height: 1.45;
  }

  .story-note {
    margin: 12px 0 0;
  }

  h3 {
    margin: 0;
    font: inherit;
  }

  section {
    border-top: 1px solid var(--line);
  }

  .story-book {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    width: 100%;
    min-height: 60px;
    padding: 8px 0;
    border-radius: 0;
    background: none;
    font-family: var(--serif);
    font-size: 19px;
    font-weight: 500;
    line-height: 1.2;
    text-align: left;
  }

  .story-book[aria-expanded='true'] :global(svg) {
    transform: scaleY(-1);
  }

  .story-book small {
    display: block;
    margin-bottom: 2px;
    color: var(--text-dim);
    font-family: var(--sans);
    font-size: 13px;
    font-weight: 400;
  }

  .story :global(.explain) {
    padding-bottom: 16px;
    outline: none;
  }

  .story :global(.explain .reader-strong) {
    background: var(--accent);
    color: var(--accent-on);
    font-weight: 600;
  }

  .story-start {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    width: 100%;
    margin-top: 18px;
  }

  :global(html.e-ink) .story {
    --line: currentColor;
  }
</style>

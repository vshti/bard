<script lang="ts">
  /** The search inside all books whose text Bard has. What is further on than the listener is stays covered until they ask. */
  import { onMount } from 'svelte';
  import { readable } from 'svelte/store';
  import { MOST_IN_BOOK, type FoundBook, type InsideHit } from '../../app/inside';
  import { isEbook, type Book } from '../../core/types';
  import CoverArt from '../components/CoverArt.svelte';
  import Icon from '../icons/Icon.svelte';
  import { goToPlace, knownUpTo, split, whereText } from '../insideBooks';
  import { isBegun } from '../libraryView';
  import { getAppContext, indexEntries, progressByBook, readingsBefore, shownLibrary, showDetails } from '../stores/app';
  import { goBack } from '../stores/layout';

  /** Of each book at first. */
  const FEW = 3;

  const inside = getAppContext()?.inside;
  const look = inside ?? readable(null);
  const written = getAppContext()?.spoken?.books ?? readable<ReadonlySet<string>>(new Set());

  let field = $state<HTMLInputElement | null>(null);
  onMount(() => {
    if (!$look?.query) field?.focus({ preventScroll: true });
    return () => inside?.leave();
  });

  /** The books of which all places show, and those of which the ones further on do. */
  let all = $state<string[]>([]);
  let uncovered = $state<string[]>([]);
  let failed = $state(false);
  function type(query: string): void {
    all = uncovered = [];
    failed = false;
    inside?.type(query);
  }

  const groups = $derived(
    ($look?.found ?? []).flatMap((found: FoundBook) => {
      const book = $shownLibrary.books[found.bookId];
      if (!book) return [];
      const record = $progressByBook[book.id];
      const parts = split(found, knownUpTo(book, $indexEntries[book.id], record, !!$readingsBefore.books[book.id]?.past?.length));
      const hits = uncovered.includes(book.id) ? found.hits : parts.known;
      return [{ book, count: found.hits.length, hits, shown: all.includes(book.id) ? hits : hits.slice(0, FEW), ahead: hits === found.hits ? 0 : parts.ahead.length, isNew: !isBegun(record) }];
    }),
  );
  const places = (n: number): string => (n >= MOST_IN_BOOK ? `The first ${MOST_IN_BOOK} places` : n === 1 ? '1 place' : `${n} places`);
  const books = (n: number): string => `${n} ${n === 1 ? 'book' : 'books'}`;
  const note = $derived.by(() => {
    if (!$look || $look.is === 'short') return '';
    if ($look.is === 'searching') return 'Searching…';
    if (groups.length === 0) return $look.searched ? `Nothing found in ${$look.searched === 1 ? 'the book that was' : `the ${$look.searched} books that were`} searched` : '';
    const n = groups.reduce((sum, g) => sum + g.count, 0);
    return `${n === 1 ? '1 place' : `${n} places`} in ${books(groups.length)}`;
  });
  const unwritten = $derived(Object.values($shownLibrary.books).filter((b) => !isEbook(b) && !$written.has(b.id)).length);

  async function choose(book: Book, hit: InsideHit): Promise<void> {
    failed = false;
    await goToPlace(book, hit).catch(() => (failed = true));
  }
</script>

<main class="inside">
  <button class="back" onclick={() => goBack('#/library')}><Icon name="chevron-left" size={16} /> Back</button>
  <h1>Inside your books</h1>
  <input
    class="search"
    type="search"
    aria-label="Search inside your books"
    placeholder="A name, a place or a line"
    autocomplete="off"
    autocapitalize="off"
    spellcheck="false"
    enterkeyhint="search"
    bind:this={field}
    value={$look?.query ?? ''}
    oninput={(e) => type(e.currentTarget.value)}
    onkeydown={(e) => {
      if (e.key === 'Enter') e.currentTarget.blur();
    }}
  />
  <p class="dim" role="status">{note}</p>
  {#if failed}<p class="notice error" role="alert">Bard couldn't store that on this device. Try again.</p>{/if}

  {#each groups as { book, count, hits, shown, ahead, isNew } (book.id)}
    <section aria-label={book.title}>
      <button class="about" aria-label={`Details of ${book.title}`} onclick={() => showDetails(book.id)}>
        <CoverArt bookId={book.id} title={book.title} ebook={isEbook(book)} class="row-cover" />
        <span class="row-text">{book.title}<small>{[$indexEntries[book.id]?.meta.author, places(count)].filter(Boolean).join(' · ')}</small></span>
      </button>
      {#if shown.length > 0}
        <ul>
          {#each shown as hit, i (i)}
            <li>
              <button class="place" onclick={() => void choose(book, hit)}>
                <small>{whereText(hit)}</small>
                {hit.before}<b>{hit.match}</b>{hit.after}
              </button>
            </li>
          {/each}
        </ul>
      {/if}
      {#if hits.length > shown.length}<button class="more" onclick={() => (all = [...all, book.id])}>Show all {hits.length}</button>{/if}
      {#if ahead > 0}
        <button class="more" onclick={() => (uncovered = [...uncovered, book.id])}>
          <Icon name="eye" size={18} /> {isNew ? `Show ${places(ahead).toLowerCase()} in a book you haven't started` : `Show ${places(ahead).toLowerCase()} further on than you are`}
        </button>
      {/if}
    </section>
  {/each}

  {#if $look?.getting}
    <p class="rest" role="status">Getting the text of book {$look.getting.done + 1} of {$look.getting.of}. You can go on using Bard. <button onclick={() => inside?.stopGetting()}>Stop</button></p>
  {:else if $look?.is === 'done' && $look.notHere.length > 0}
    <div class="rest">
      <p>{$look.failed ? `The text of ${books($look.notHere.length)} couldn't be read. Are you online?` : `The text of ${books($look.notHere.length)} isn't on this device yet, so ${$look.notHere.length === 1 ? 'it was' : 'they were'} left out.`}</p>
      <button onclick={() => void inside?.getRest()}>{$look.failed ? 'Try again' : 'Get it and search there too'}</button>
      {#if !$look.failed}<small>Bard reads it from Google Drive once. That can take a few minutes for many books.</small>{/if}
    </div>
  {/if}
  {#if unwritten > 0 && $look?.is !== 'searching'}
    <p class="dim foot">{unwritten === 1 ? '1 audiobook has' : `${unwritten} audiobooks have`} no text yet. Bard for Windows can write it down.</p>
  {/if}
</main>

<style>
  .inside {
    max-width: 760px;
  }
  h1 {
    margin: 0 0 12px;
  }
  .search {
    width: 100%;
  }
  .dim {
    margin: 10px 0 16px;
    min-height: 1.5em;
    color: var(--text-dim);
    font-size: 15px;
    line-height: 1.5;
  }
  section {
    margin-bottom: 28px;
  }
  .about {
    display: flex;
    align-items: center;
    gap: 12px;
    width: 100%;
    min-height: 56px;
    padding: 4px 8px;
    border-radius: 12px;
    background: none;
    text-align: start;
  }
  .about small {
    display: block;
    margin-top: 2px;
    color: var(--text-dim);
    font-size: 14px;
  }
  ul {
    margin: 4px 0 0;
    padding: 0;
    list-style: none;
  }
  .place {
    display: block;
    width: 100%;
    min-height: 44px;
    padding: 8px;
    border-radius: 12px;
    background: none;
    color: var(--text-dim);
    font-size: 16px;
    line-height: 1.5;
    text-align: start;
    overflow-wrap: anywhere;
  }
  .place b {
    color: var(--accent);
  }
  .place small {
    display: block;
    font-size: 13px;
  }
  @media (hover: hover) {
    .place:hover,
    .about:hover {
      background: var(--glass-strong);
    }
  }
  .more {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    min-height: 44px;
    margin: 6px 8px 0 0;
    text-align: start;
  }
  .rest {
    margin: 0 0 20px;
    padding: 16px;
    border-radius: 16px;
    background: var(--glass);
    line-height: 1.5;
  }
  .rest p {
    margin: 0 0 12px;
  }
  .rest button {
    min-height: 44px;
  }
  .rest small {
    display: block;
    margin-top: 10px;
    color: var(--text-dim);
  }
</style>

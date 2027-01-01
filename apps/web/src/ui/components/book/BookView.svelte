<script lang="ts">
  /**
   * All that Bard knows of a book, led by its picture. A page of its own, and a sheet over the player and an open ebook
   * (`DetailsSheet`), which say what its buttons lead to.
   */
  import { readable } from 'svelte/store';
  import type { Link } from '../../../app/hardcover';
  import { plainText } from '../../../core/hardcover/details';
  import { isEbook, type Book } from '../../../core/types';
  import { bookBackdrop } from '../../bookBackdrop.svelte';
  import { fileFacts, pathIn, placeText, relatedBooks, saidOf } from '../../bookFacts';
  import { ownShape } from '../../coverLook';
  import { finishText } from '../../finishDay';
  import { statusName } from '../../hardcoverText';
  import Icon from '../../icons/Icon.svelte';
  import { isBegun, progressOf } from '../../libraryView';
  import { againName, pastText } from '../../readAgain';
  import { similarBooks, type SimilarBook } from '../../similarBooks';
  import { countedProgress, coverLooks, getAppContext, hiddenBooks, indexEntries, progressByBook, readingsBefore, shownLibrary, triedBooks } from '../../stores/app';
  import { statistics } from '../../stores/statistics';
  import { hasStory } from '../../stores/storySoFar';
  import CoverArt from '../CoverArt.svelte';
  import BookDetails from '../hardcover/BookDetails.svelte';
  import HardcoverMark from '../hardcover/HardcoverMark.svelte';
  import BookActs from './BookActs.svelte';
  import BookReading from './BookReading.svelte';
  import type { MenuKind } from './BookViewMenu.svelte';

  let {
    book,
    isPage = false,
    isUnder = false,
    onStart,
    onSeries,
    onShow,
    onStats,
    onStatus,
    onMenu,
    onStory,
  }: {
    book: Book;
    isPage?: boolean;
    /** It lies open under this, which has its own Read and Listen. */
    isUnder?: boolean;
    onStart: (as?: 'read' | 'listen') => void;
    onSeries: (seriesId: string) => void;
    onShow: (bookId: string) => void;
    onStats: () => void;
    onStatus: () => void;
    onMenu: (kind: MenuKind, from: HTMLElement) => void;
    onStory: () => void;
  } = $props();

  const back = bookBackdrop(() => (isPage ? book.id : undefined));

  const entry = $derived($indexEntries[book.id]);
  const ebook = $derived(isEbook(book));
  const isLocked = $derived(!!entry?.ebook?.locked);
  const isNarrated = $derived(ebook && !!entry?.ebook?.narrated);
  const record = $derived($progressByBook[book.id]);
  const isHidden = $derived($hiddenBooks.has(book.id));
  /** Its place is kept, and it doesn't count as started. */
  const isTried = $derived($triedBooks.has(book.id) && !record?.finished);
  /** 0 to 1; null unless it is under way. */
  const part = $derived.by(() => {
    if (!record || record.finished || record.bookPositionMs <= 0) return null;
    const { ms, totalMs } = progressOf(entry, record);
    return totalMs > 0 ? Math.min(1, Math.max(0, ms / totalMs)) : null;
  });
  const finishedAt = $derived($statistics?.lists.finished.filter((f) => f.book === book.id).at(-1)?.at);
  const place = $derived(placeText(book, entry, record, finishedAt));
  const finish = $derived(finishText($statistics, book, entry, $countedProgress[book.id]));
  const before = $derived(pastText($readingsBefore.books[book.id]?.past));
  const story = $derived(hasStory(book.id));
  const series = $derived(book.seriesId ? $shownLibrary.series[book.seriesId] : undefined);
  const related = $derived(relatedBooks({ library: $shownLibrary, index: $indexEntries }, book));

  // ---- what Hardcover says
  const hardcover = getAppContext()?.hardcover;
  const links = hardcover?.links ?? readable<Record<string, Link>>({});
  const there = $derived(hardcover?.stateOf($links[book.id], $countedProgress[book.id]));
  const said = $derived(saidOf(entry, there?.details));
  /** Its series and narrator stand under the title. */
  const details = $derived.by(() => {
    const own = {
      description: plainText(said.description) || undefined,
      genres: said.genres.length > 0 ? said.genres : undefined,
      moods: said.moods.length > 0 ? said.moods : undefined,
      year: said.year ?? undefined,
    };
    if (there?.details) return { ...there.details, ...own, narrators: undefined, series: series ? undefined : there.details.series };
    return Object.values(own).some((v) => v !== undefined) ? own : null;
  });
  const similar = $derived(
    similarBooks({ library: $shownLibrary, index: $indexEntries }, book, (bookId) => saidOf($indexEntries[bookId], hardcover?.stateOf($links[bookId], undefined).details), (bookId) => $progressByBook[bookId]?.finished ?? false),
  );
  const isMatched = $derived(!!there?.match);
  const id = $derived(book.id);
  $effect(() => {
    if (isMatched) void hardcover?.learn(id).catch(() => {}); // what is known of it shows
  });

  // ---- where it is in Drive
  let path = $state('');
  $effect(() => {
    const asked = id;
    path = '';
    void findPath(asked).then((found) => void (id === asked && (path = found)));
  });
  async function findPath(bookId: string): Promise<string> {
    const ctx = getAppContext();
    if (!ctx) return '';
    try {
      const { trees, old } = await ctx.scanner.cached(ctx.getRootIds());
      const isOld = (treeId: string): boolean => old.includes(treeId);
      // Of a folder that is gone, only where nothing else has the book.
      for (const tree of [...trees.filter((t) => !isOld(t.id)), ...trees.filter((t) => isOld(t.id))]) {
        const names = pathIn(tree, bookId);
        if (names) return names.join(' / ');
      }
    } catch {
      // It is left out then.
    }
    return '';
  }

  let failed = $state(false);
  let isAgain = $state(false);
  $effect(() => {
    void id;
    failed = false;
  });
  /** From the start once more. The bar that follows has an Undo. */
  async function again(as?: 'read' | 'listen'): Promise<void> {
    if (isAgain) return;
    isAgain = true;
    failed = false;
    try {
      await getAppContext()?.services.readAgain(book.id);
      onStart(as);
    } catch {
      failed = true;
    } finally {
      isAgain = false;
    }
  }
  /** Opens it without counting it as started, or counts it from where it is. */
  async function setTried(on: boolean): Promise<void> {
    failed = false;
    try {
      await getAppContext()?.services.setTried(book.id, on);
      if (on) onStart();
    } catch {
      failed = true;
    }
  }
  /** One brought back can be played at once. */
  async function bringBack(): Promise<void> {
    failed = false;
    try {
      await getAppContext()?.services.setHidden([book.id], false);
    } catch {
      failed = true;
    }
  }
</script>

{#snippet row(name: string, books: Array<Pick<SimilarBook, 'book'> & Partial<SimilarBook>>)}
  {#if books.length > 0}
    <section class="details-part" aria-label={name}>
      <h3>{name}</h3>
      <div class="shelf-row">
        {#each books as { book: b, shared } (b.id)}
          <button class="tile" style:--shape={ownShape($coverLooks[b.id], isEbook(b)).toFixed(4)} onclick={() => onShow(b.id)} aria-label={`Details of ${b.title}${shared ? `, ${shared.join(', ')}` : ''}`}>
            <CoverArt bookId={b.id} title={b.title} ebook={isEbook(b)} class="cover" />
            <span class="tile-title">{b.title}</span>
            {#if shared}<span class="tile-shared">{#each shared as word (word)}<span>{word}</span>{/each}</span>{/if}
          </button>
        {/each}
      </div>
    </section>
  {/if}
{/snippet}

<article class={['book-view', isPage && 'as-page']} aria-label={book.title}>
  <div class={['book-top', back.picture && 'pictured']} style:--shade={back.picture?.shade}>
    {#if back.picture}
      <span class="book-glow book-picture" aria-hidden="true" style:background-image={`url("${back.picture.url}")`}></span>
    {:else if back.glow}
      <span class="book-glow" aria-hidden="true" style:--glow-1={back.glow[0]} style:--glow-2={back.glow[1] ?? back.glow[0]} style:--glow-3={back.glow[2] ?? back.glow[0]}></span>
    {/if}
    <CoverArt bookId={book.id} title={book.title} {ebook} class="book-cover" />
    <div class="book-names">
      <svelte:element this={isPage ? 'h1' : 'h2'} class="book-title" tabindex="-1">{book.title}</svelte:element>
      {#if entry?.meta.author}<p>{entry.meta.author}</p>{/if}
      {#if said.narrator}<p>Read by {said.narrator}</p>{/if}
      {#if series}
        <button class="link" onclick={() => onSeries(series.id)}>{series.title}{book.seriesIndex !== null ? `, book\u00a0${book.seriesIndex}` : ''}</button>
      {/if}
    </div>

    <div class="book-main">
      <div class="book-start">
        {#if isHidden}
          <button class="primary" onclick={() => void bringBack()}><Icon name="eye" size={18} /> Bring back to Bard</button>
        {:else if isLocked || isUnder}
          <!-- Its status says why it can't be opened; or it is open. -->
        {:else if record?.finished}
          {#if isNarrated}
            <button class="primary" disabled={isAgain} onclick={() => void again('read')}><Icon name="book" size={18} /> Read again</button>
            <button class="primary" disabled={isAgain} onclick={() => void again('listen')}><Icon name="headphones" size={18} /> Listen again</button>
          {:else}
            <button class="primary" disabled={isAgain} onclick={() => void again()}><Icon name={ebook ? 'book' : 'play'} size={18} /> {againName(book, false)}</button>
          {/if}
          <button class="book-open" onclick={() => onStart()}>Open at the end</button>
        {:else if isNarrated}
          <button class="primary" onclick={() => onStart('read')}><Icon name="book" size={18} /> Read</button>
          <button class="primary" onclick={() => onStart('listen')}><Icon name="headphones" size={18} /> Listen</button>
        {:else}
          <button class="primary" onclick={() => onStart()}><Icon name={ebook ? 'book' : 'play'} size={18} /> {ebook ? 'Read' : part === null ? 'Play' : place.left ? `Resume, ${place.left}` : 'Resume'}</button>
        {/if}
        {#if isHidden || isLocked}
          <!-- First it has to be there. -->
        {:else if isTried}
          <button class="book-try" onclick={() => void setTried(false)}>Count as started</button>
        {:else if !isUnder && !isBegun(record)}
          <button class="book-try" onclick={() => void setTried(true)}>Try without starting</button>
        {/if}
      </div>
      {#if part !== null}
        <div class="hero-line book-line" role="img" aria-label={`${Math.floor(part * 100)}% done`}><span style:width={`${(part * 100).toFixed(1)}%`}></span></div>
      {/if}
      {#if isTried}<p class="book-place">You're only trying this book. It doesn't count as started.</p>{/if}
      {#if place.text}<p class="book-place">{isUnder && place.left ? `${place.left}, ${place.text}` : place.text}</p>{/if}
      {#if finish}<p class="book-place">{finish} at your usual pace</p>{/if}
      {#if before}<p class="book-place">{before}</p>{/if}
      {#if $story && !isHidden && !isLocked}<button class="book-story" aria-haspopup="dialog" onclick={onStory}><Icon name="list" size={18} /> The story so far</button>{/if}
      <HardcoverMark bookId={book.id} words class="book-sync" />
      <BookActs {book} status={there?.shelf ? statusName(there.shelf.status) : ''} {onStatus} onDownloads={(from) => onMenu('download', from)}>
        <button class="book-more" aria-label={`Actions for ${book.title}`} aria-haspopup="dialog" onclick={(e) => onMenu('more', e.currentTarget)}><Icon name="more" size={22} /><span>More</span></button>
      </BookActs>
      {#if failed}<p class="notice error" role="alert">Bard couldn't store that on this device. Try again.</p>{/if}
    </div>
  </div>

  <div class="book-body">
    <div class="book-about">
      {#if details}
        {#key book.id}<div data-no-drag><BookDetails {details} /></div>{/key}
      {/if}
    </div>
    <div class="book-side">
      <BookReading {book} onAll={onStats} />
    </div>
    <div class="book-rows">
      {@render row('In this series', related.series.map((b) => ({ book: b })))}
      {#if similar}{@render row(similar.by === 'moods' ? 'Similar in mood' : 'Similar genres', similar.books)}{/if}
      {@render row(`More by ${entry?.meta.author ?? ''}`, related.author.map((b) => ({ book: b })))}
    </div>
    <section class="details-part" aria-label="About the files">
      <h3>About the files</h3>
      <dl class="details-files" data-no-drag>
        {#each fileFacts(book, entry, path) as [name, value] (name)}<dt>{name}</dt><dd>{value}</dd>{/each}
      </dl>
    </section>
  </div>
</article>

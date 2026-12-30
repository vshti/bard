<script lang="ts">
  /**
   * Plan 7: all that Bard knows of a book, once at the app root like the edit sheet. On a phone from below, on a wide
   * window at the side. Like a page it takes a step of the browser's history, so that Back closes it.
   */
  import { onMount, tick } from 'svelte';
  import { readable } from 'svelte/store';
  import type { Link } from '../../app/hardcover';
  import { plainText } from '../../core/hardcover/details';
  import { isEbook, type Book } from '../../core/types';
  import { ownShape } from '../coverLook';
  import { fileFacts, lengthText, pathIn, relatedBooks, saidOf } from '../bookFacts';
  import { statusName } from '../hardcoverText';
  import { dropLeftStep, historyStep } from '../historyStep';
  import { bookStatusText, isBegun, progressOf } from '../libraryView';
  import { returnFocus } from '../returnFocus';
  import { parseRoute } from '../router';
  import { controllerState, coverLooks, detailsOf, editingBookId, getAppContext, hiddenBooks, indexEntries, library, shownLibrary, openAndShow, progressByBook, statusOf } from '../stores/app';
  import { similarBooks, type SimilarBook } from '../similarBooks';
  import { statistics, statsPage } from '../stores/statistics';
  import { bookStats, marksOf } from '../bookStats';
  import { openLayer } from '../openLayers';
  import type { Narration } from '../../core/reading/narration';
  import Icon from '../icons/Icon.svelte';
  import CoverArt from './CoverArt.svelte';
  import BookDetails from './hardcover/BookDetails.svelte';
  import HardcoverMark from './hardcover/HardcoverMark.svelte';
  import Sheet from './Sheet.svelte';
  import BookStatsPage from './stats/BookStatsPage.svelte';
  import BookStatsShort from './stats/BookStatsShort.svelte';

  /** The books that were left for another one here, the last at the end. */
  let trail = $state<string[]>([]);
  let body = $state<HTMLElement | null>(null);

  const id = $derived($detailsOf);
  const book = $derived(id === null ? undefined : $library.books[id]);
  const open = $derived(book !== undefined);
  const entry = $derived(book && $indexEntries[book.id]);
  const ebook = $derived(!!book && isEbook(book));
  const locked = $derived(!!entry?.ebook?.locked);
  const record = $derived(book && $progressByBook[book.id]);
  const part = $derived.by(() => {
    if (!record || record.finished || record.bookPositionMs <= 0) return null;
    const { ms, totalMs } = progressOf(entry, record);
    return totalMs > 0 ? Math.min(1, Math.max(0, ms / totalMs)) : null;
  });
  const series = $derived(book?.seriesId ? $shownLibrary.series[book.seriesId] : undefined);
  const related = $derived(book ? relatedBooks({ library: $shownLibrary, index: $indexEntries }, book) : { series: [], author: [] });
  const facts = $derived.by(() => {
    const status = book ? bookStatusText({ index: $indexEntries, progress: $progressByBook }, book) : '';
    const length = lengthText(entry);
    if (!length) return status;
    return status.endsWith(' left') ? `${status} of ${length}` : `${status} · ${length}`;
  });

  // ---- what Hardcover says
  const hardcover = getAppContext()?.hardcover;
  const links = hardcover?.links ?? readable<Record<string, Link>>({});
  const there = $derived(hardcover && book ? hardcover.stateOf($links[book.id], record) : undefined);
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
    book
      ? similarBooks({ library: $shownLibrary, index: $indexEntries }, book, (bookId) => saidOf($indexEntries[bookId], hardcover?.stateOf($links[bookId], undefined).details), (bookId) => $progressByBook[bookId]?.finished ?? false)
      : null,
  );
  const isMatched = $derived(!!there?.match);
  $effect(() => {
    if (id !== null && isMatched) void hardcover?.learn(id).catch(() => {}); // what is known of it shows
  });

  // ---- what was counted of it
  const counted = $derived(open && book && $statistics ? bookStats($statistics, book, entry, record) : null);
  const onStats = $derived(open && $statsPage !== null && counted !== null);
  const isInner = $derived(onStats && !!$statsPage?.isInner);
  let narration = $state.raw<{ id: string; is: Narration } | null>(null);
  // The names of its chapters. Only the full page asks for them where they aren't at hand, as that can take a while.
  $effect(() => {
    if (!book || !ebook || !counted?.share) return;
    const { id } = book;
    const reading = getAppContext()?.reading;
    const here = reading?.heard(id);
    if (here) narration = { id, is: here };
    else if (onStats && narration?.id !== id) void reading?.narrationOf(id).then((is) => (narration = { id, is }), () => {});
  });
  const marks = $derived(marksOf(entry, narration && narration.id === id ? narration.is : undefined));

  let top = 0;
  async function showStats(isOn: boolean): Promise<void> {
    const sheet = body?.closest('.sheet');
    if (isOn) top = sheet?.scrollTop ?? 0;
    statsPage.set(isOn ? { isInner: true } : null);
    await tick();
    if (sheet) sheet.scrollTop = isOn ? 0 : top;
    body?.querySelector<HTMLElement>('h2, .stat-all')?.focus({ preventScroll: true });
  }
  const toDetails = (): void => void showStats(false);
  $effect(() => (isInner ? openLayer(toDetails) : undefined)); // Android's Back

  // ---- where it is in Drive
  let path = $state('');
  $effect(() => {
    const asked = id;
    path = '';
    if (asked !== null) void findPath(asked).then((found) => void (id === asked && (path = found)));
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

  // ---- open and closed
  function close(): void {
    detailsOf.set(null);
    statsPage.set(null);
    void returnFocus();
  }
  /** Back in the browser. From the statistics it leads to the details, which are the step before. */
  function stepBack(e?: Event): void {
    if (e?.type !== 'popstate' || !isInner) return close();
    history.pushState({ detailsSheet: true }, '');
    toDetails();
  }
  $effect(() => {
    if ($detailsOf !== null && !open) close();
    if ($detailsOf === null) trail = [];
  });
  onMount(() => {
    if ($detailsOf === null) dropLeftStep('detailsSheet');
  });
  $effect(() => (open ? historyStep('detailsSheet', stepBack) : undefined));

  /** The sheet's step in the browser's history goes first, or it would take away what opens next. */
  function leave(then: () => void): void {
    if (history.state?.detailsSheet) window.addEventListener('popstate', () => setTimeout(then), { once: true });
    else then();
    close();
  }

  async function show(bookId: string, back = false): Promise<void> {
    if (!back && id !== null) trail.push(id);
    detailsOf.set(bookId);
    await tick();
    const sheet = body?.closest('.sheet');
    if (sheet) sheet.scrollTop = 0;
    body?.querySelector<HTMLElement>('h2')?.focus({ preventScroll: true });
  }
  const goBack = (): void => void show(trail.pop()!, true);
  // They get what they need now: once the sheet is closed, it has no book.
  const toSeries = (seriesId: string): void => leave(() => (location.hash = `#/series/${seriesId}`));
  const toStatus = (bookId: string): void => leave(() => statusOf.set({ bookId }));
  const toEdit = (bookId: string): void => leave(() => editingBookId.set(bookId));
  function start(shown: Book, as?: 'read' | 'listen'): void {
    leave(() => {
      // What is said while a book gets ready, or can't be played, stands on the page under the reader.
      const isRead = isEbook(shown) && as !== 'listen';
      if (!isRead && parseRoute(location.hash).name === 'read') location.hash = '#/';
      void openAndShow(shown, as ? { as } : {});
    });
  }
  let resetError = $state('');
  let resetting = $state(false);
  /** The sheet stays until it is done, and then makes way for the bar with Undo. */
  async function reset(bookId: string): Promise<void> {
    if (resetting) return;
    resetting = true;
    resetError = '';
    try {
      await getAppContext()?.services.resetProgress(bookId);
      if (id === bookId) close();
    } catch {
      resetError = "Couldn't reset this book. Try again.";
    } finally {
      resetting = false;
    }
  }
  /** Its page has the place then, and would store it again. */
  const isRead = $derived.by(() => {
    const route = parseRoute(location.hash);
    return id !== null && route.name === 'read' && route.bookId === id;
  });
  const isHidden = $derived(id !== null && $hiddenBooks.has(id));
  let failed = $state(false);
  $effect(() => {
    void id;
    failed = false;
    resetError = '';
  });
  /** A hidden book's sheet closes, for the page to show Undo. One brought back stays open: it can be played now. */
  async function setHidden(bookId: string, hidden: boolean): Promise<void> {
    failed = false;
    try {
      await getAppContext()?.services.setHidden([bookId], hidden);
      if (hidden) close();
    } catch {
      failed = true;
    }
  }
  /** It lies open under this sheet, which has its own Read and Listen. */
  const isUnder = $derived.by(() => {
    if (id === null) return false;
    const route = parseRoute(location.hash);
    return route.name === 'read' ? route.bookId === id : route.name === 'player' && $controllerState?.bookId === id;
  });
</script>

{#snippet row(name: string, books: Array<Pick<SimilarBook, 'book'> & Partial<SimilarBook>>)}
  {#if books.length > 0}
    <section class="details-part" aria-label={name}>
      <h3>{name}</h3>
      <div class="shelf-row">
        {#each books as { book: b, shared } (b.id)}
          <button class="tile" style:--shape={ownShape($coverLooks[b.id], isEbook(b)).toFixed(4)} onclick={() => void show(b.id)} aria-label={`Details of ${b.title}${shared ? `, ${shared.join(', ')}` : ''}`}>
            <CoverArt bookId={b.id} title={b.title} ebook={isEbook(b)} class="cover" />
            <span class="tile-title">{b.title}</span>
            {#if shared}<span class="tile-shared">{#each shared as word (word)}<span>{word}</span>{/each}</span>{/if}
          </button>
        {/each}
      </div>
    </section>
  {/if}
{/snippet}

<Sheet {open} side title={onStats ? 'Your reading' : 'Details'} onClose={close}>
  {#if book && counted && onStats}
    <div class="details" bind:this={body}>
      <button class="details-back" onclick={() => void showStats(false)}><Icon name="chevron-left" size={16} /> Details</button>
      <BookStatsPage {book} stats={counted} {marks} onDeleted={() => (isInner ? toDetails() : close())} />
    </div>
  {:else if book}
    <div class="details" bind:this={body}>
      {#if trail.length > 0}
        <button class="details-back" onclick={goBack} aria-label={`Back to ${$library.books[trail.at(-1)!]?.title ?? 'the last book'}`}><Icon name="chevron-left" size={16} /> {$library.books[trail.at(-1)!]?.title ?? 'Back'}</button>
      {/if}
      <div class="details-top">
        <CoverArt bookId={book.id} title={book.title} {ebook} class="details-cover" />
        <div class="details-names">
          <h2 tabindex="-1">{book.title}</h2>
          {#if entry?.meta.author}<p>{entry.meta.author}</p>{/if}
          {#if said.narrator}<p>Read by {said.narrator}</p>{/if}
          {#if series}
            <button class="link" onclick={() => toSeries(series.id)}>{series.title}{book.seriesIndex !== null ? `, book ${book.seriesIndex}` : ''}</button>
          {/if}
        </div>
      </div>

      <p class="details-facts">{facts}</p>
      {#if part !== null}
        <div class="hero-line details-line" role="img" aria-label={`${Math.floor(part * 100)}% done`}><span style:width={`${(part * 100).toFixed(1)}%`}></span></div>
      {/if}

      <HardcoverMark bookId={book.id} words class="details-sync" />

      <div class="details-acts">
        {#if isHidden}
          <button class="primary" onclick={() => void setHidden(book.id, false)}><Icon name="eye" size={16} /> Bring back to Bard</button>
        {:else if locked || isUnder}
          <!-- Its status says why it can't be opened; or it is open. -->
        {:else if ebook && entry?.ebook?.narrated}
          <button class="primary" onclick={() => start(book, 'read')}><Icon name="book" size={16} /> Read</button>
          <button class="primary" onclick={() => start(book, 'listen')}><Icon name="headphones" size={16} /> Listen</button>
        {:else}
          <button class="primary" onclick={() => start(book)}><Icon name={ebook ? 'book' : 'play'} size={16} /> {ebook ? 'Read' : part !== null ? 'Resume' : 'Play'}</button>
        {/if}
        {#if hardcover}
          <button onclick={() => toStatus(book.id)}><Icon name="bookmark" size={16} /> {there?.shelf ? `Status: ${statusName(there.shelf.status)}` : 'Reading status'}</button>
        {/if}
        <button onclick={() => toEdit(book.id)}><Icon name="edit" size={16} /> Edit</button>
        {#if isBegun(record) && !isRead}
          <button disabled={resetting} onclick={() => void reset(book.id)}><Icon name="refresh" size={16} /> {resetting ? 'Resetting…' : 'Reset progress'}</button>
        {/if}
        {#if !isHidden && !isUnder}
          <button onclick={() => void setHidden(book.id, true)}><Icon name="eye-off" size={16} /> Hide</button>
        {/if}
      </div>

      {#if resetError}<p class="notice error" role="alert">{resetError}</p>{/if}
      {#if failed}<p class="notice error" role="alert">Bard couldn't store that on this device. Try again.</p>{/if}

      {#if counted}<BookStatsShort stats={counted} {marks} onAll={() => void showStats(true)} />{/if}

      {#if details}
        {#key book.id}<div data-no-drag><BookDetails {details} /></div>{/key}
      {/if}

      {#if similar}{@render row(similar.by === 'moods' ? 'Similar in mood' : 'Similar genres', similar.books)}{/if}
      {@render row(`More in ${series?.title ?? 'its series'}`, related.series.map((b) => ({ book: b })))}
      {@render row(`More by ${entry?.meta.author ?? ''}`, related.author.map((b) => ({ book: b })))}

      <section class="details-part" aria-label="About the files">
        <h3>About the files</h3>
        <dl class="details-files" data-no-drag>
          {#each fileFacts(book, entry, path) as [name, value] (name)}<dt>{name}</dt><dd>{value}</dd>{/each}
        </dl>
      </section>
    </div>
  {/if}
</Sheet>

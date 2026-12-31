<script lang="ts">
  import type { Book, Library, Series } from '../stores/app';
  import {
    downloadedIds,
    getAppContext,
    shownLibrary,
    openAndShow,
    progressByBook,
  } from '../stores/app';
  import SeriesTile from './SeriesTile.svelte';
  import PlayerMenu from './PlayerMenu.svelte';
  import BookMenu from './BookMenu.svelte';
  import BookTile from './BookTile.svelte';
  import { isSelecting, select, selection, toggleSelected } from '../stores/selection';
  import { allSeriesBooks, seriesCountText, seriesSummary } from '../libraryView';
  import { playerLayer } from '../playerLayer';

  // A responsive grid of cover tiles (mockup §2). In the grouped "all" view a
  // series collapses into a single stacked tile (A8); filtered views stay flat.
  // Plan 1.2 Task 10: `seriesIds` renders those series as tiles (the Series
  // chip and the series index).
  // Plan 4.1 Task 6: `shape` is the covers', tall where all books are ebooks; else each has its own.
  let {
    books = [],
    grouped = false,
    seriesIds = undefined,
    shape = 'own',
    rows = false,
    notes = undefined,
    row = $bindable(null),
    onScroll = undefined,
  }: {
    books?: Book[];
    grouped?: boolean;
    seriesIds?: string[];
    shape?: 'own' | 'tall';
    /** Series below one another, each with where the listener is in it. */
    rows?: boolean;
    /** Plan 7: one row that scrolls sideways, with these below the titles by the book's id. */
    notes?: Record<string, string | undefined>;
    row?: HTMLElement | null;
    onScroll?: () => void;
  } = $props();

  /** Of square covers, on a very wide window. */
  const MOST_IN_A_ROW = 20;

  // The ⋮ or a right click opens the book's or series' menu; a long press (600 ms) begins choosing several.
  let menuBook = $state<Book | null>(null);
  let menuSeries = $state<Series | null>(null);
  let anchorEl = $state<HTMLElement | null>(null);
  let suppressClick = false;
  let pressTimer: ReturnType<typeof setTimeout> | null = null;

  type Tile =
    | { kind: 'series'; key: string; id: string; title: string; countText: string; coverBookId: string | undefined }
    | { kind: 'book'; key: string; book: Book };

  function flatTiles(list: Book[]): Tile[] {
    return list.map((book) => ({ kind: 'book', key: book.id, book }));
  }

  // NOTE: the derived value below must reference `grouped`, `books`
  // and `$shownLibrary` directly — Svelte only tracks identifiers inside the
  // expression, not what a helper function reads.
  // Plan 1.2 Task 10 (owner report): a series tile counts every book beneath
  // it, at any depth, and takes the first one's cover.
  function seriesTile(lib: Library, id: string): Tile | undefined {
    const series = lib.series[id];
    if (!series) return undefined;
    const summary = seriesSummary(lib, id);
    return {
      kind: 'series',
      key: `series:${id}`,
      id,
      title: series.title,
      countText: seriesCountText(summary),
      coverBookId: summary.coverBookId,
    };
  }

  function groupTiles(lib: Library): Tile[] {
    const out: Tile[] = [];
    for (const item of lib.top) {
      if (item.type === 'book') {
        const book = lib.books[item.id];
        if (book) out.push({ kind: 'book', key: book.id, book });
      } else {
        const t = seriesTile(lib, item.id);
        if (t) out.push(t);
      }
    }
    return out;
  }

  function seriesTiles(lib: Library, ids: string[]): Tile[] {
    return ids.map((id) => seriesTile(lib, id)).filter((t): t is Tile => t !== undefined);
  }

  const tiles = $derived(
    seriesIds ? seriesTiles($shownLibrary, seriesIds) : grouped ? groupTiles($shownLibrary) : flatTiles(books),
  );

  function openBook(book: Book): Promise<void> {
    return openAndShow(book);
  }

  function pressStart(book: Book): void {
    suppressClick = false;
    pressTimer = setTimeout(() => {
      suppressClick = true;
      select([book.id]);
    }, 600);
  }

  function pressEnd(): void {
    if (pressTimer !== null) {
      clearTimeout(pressTimer);
      pressTimer = null;
    }
  }

  function tileClick(book: Book): void {
    if (suppressClick) {
      suppressClick = false;
      return;
    }
    if (isSelecting()) toggleSelected([book.id]);
    else void openBook(book);
  }

  /** `byTouch`: a long press, of which a phone may tell before the timer does. */
  function bookMenu(book: Book, el?: HTMLElement, byTouch = false): void {
    pressEnd();
    if (byTouch) {
      suppressClick = true;
      return select([book.id]);
    }
    if (isSelecting()) return;
    menuBook = book;
    anchorEl = el ?? null;
  }

  const idsIn = (id: string): string[] => allSeriesBooks($shownLibrary, id).map((b) => b.id);

  function seriesMenu(id: string, el?: HTMLElement): void {
    if (isSelecting()) return;
    const s = $shownLibrary.series[id];
    if (s) {
      menuSeries = s;
      anchorEl = el ?? null;
    }
  }

  function closeMenu(): void {
    menuBook = null;
    menuSeries = null;
    anchorEl = null;
  }

  // Plan 1.7 Task 2: the grid stays under the player; its menu, or a press about to open one, does not.
  const { phase } = playerLayer;
  $effect(() => {
    if ($phase === 'closed') return;
    pressEnd();
    closeMenu();
  });

  const menuSeriesObj = $derived(menuSeries ? $shownLibrary.series[menuSeries.id] : undefined);
</script>

<div class={rows ? 'series-lines' : notes ? 'shelf-row' : ['grid', shape === 'tall' && 'grid-tall']} bind:this={row} onscroll={onScroll}>
  {#each tiles as tile (tile.key)}
    {#if tile.kind === 'series'}
      <SeriesTile
        id={tile.id}
        title={tile.title}
        countText={tile.countText}
        coverBookId={tile.coverBookId}
        {rows}
        onMenu={(id, el) => seriesMenu(id, el)}
        chosen={$selection && idsIn(tile.id).every((id) => $selection.has(id))}
        onHold={(id) => select(idsIn(id))}
        onChoose={(id) => toggleSelected(idsIn(id))}
      />
    {:else}
      <BookTile
        book={tile.book}
        {shape}
        note={notes?.[tile.book.id]}
        onOpen={tileClick}
        onMenu={bookMenu}
        chosen={$selection && $selection.has(tile.book.id)}
        onPressStart={pressStart}
        onPressEnd={pressEnd}
      />
    {/if}
  {/each}
  {#if shape === 'own' && !notes && !rows}
    {#each { length: MOST_IN_A_ROW } as _}<span class="grid-rest" aria-hidden="true"></span>{/each}
  {/if}
</div>

<PlayerMenu
  open={menuBook !== null || menuSeriesObj !== undefined}
  anchor={anchorEl}
  title={menuBook?.title ?? menuSeriesObj?.title ?? ''}
  onClose={closeMenu}
>
  {#if menuBook}
    <BookMenu
      book={menuBook}
      series={menuBook.seriesId ? $shownLibrary.series[menuBook.seriesId] : undefined}
      downloaded={$downloadedIds.has(menuBook.id)}
      finished={$progressByBook[menuBook.id]?.finished ?? false}
      onClose={closeMenu}
    />
  {:else if menuSeriesObj}
    <BookMenu series={menuSeriesObj} onClose={closeMenu} />
  {/if}
</PlayerMenu>
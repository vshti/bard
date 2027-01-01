<script lang="ts">
  // Task 16: the per-book / per-series context menu (plan Task 16, Step 1).
  // Reached by long-press or right-click on a tile (CoverGrid) or the ⋮
  // button on the Player screen. Split/Merge rewrite `overrides.json` and
  // rebuild the library from the cached Drive tree — no network needed.
  // Plan 4.1 Task 6: an ebook's has only what goes for one.
  import { onMount, tick } from 'svelte';
  import { readable } from 'svelte/store';
  import {
    controllerState,
    deleteOf,
    downloadStates,
    downloadedIds,
    editingBookId,
    formatBytes,
    getAppContext,
    indexEntries,
    library,
    shownLibrary,
    openAndShow,
    showDetails,
    pairedBooks,
    pairingOf,
    platformHas,
    countedProgress,
    progressByBook,
    triedBooks,
    spokenOf,
    statusOf,
    upNextBooks,
    type Book,
    type Series,
  } from '../stores/app';
  import { soundBytesOf } from '../../core/pairing/pairs';
  import { isEbook } from '../../core/types';
  import { allSeriesBooks, isBegun } from '../libraryView';
  import { againName } from '../readAgain';
  import { select } from '../stores/selection';
  import { eInk } from '../stores/eInk';
  import { controlsMode } from '../stores/playerPrefs';
  import Icon from '../icons/Icon.svelte';
  import HardcoverMark from './hardcover/HardcoverMark.svelte';

  let {
    book = undefined,
    series = undefined,
    downloaded = false,
    finished = false,
    /** Plan 1.3 Task 7: open from the player — add the controls-mode rows. */
    playerControls = false,
    /** From the player: chooses what is behind it. */
    onBackground = undefined,
    /** From the player: how large it is without its controls. */
    onSize = undefined,
    /** From the player: sets how long the opening and the credits are. */
    onEdges = undefined,
    /** Of a book's own page, which has the most used ones in sight: the rest of them, or its downloads. */
    only = undefined,
    canReset = true,
    canHide = true,
    canDelete = true,
    /** Closes what this is in and then does it, where that takes more than closing. */
    onLeave = undefined,
    onClose = undefined,
  }: {
    book?: Book;
    series?: Series;
    downloaded?: boolean;
    finished?: boolean;
    playerControls?: boolean;
    onBackground?: () => void;
    onSize?: () => void;
    onEdges?: () => void;
    only?: 'more' | 'download';
    canReset?: boolean;
    canHide?: boolean;
    canDelete?: boolean;
    onLeave?: (then: () => void) => void;
    onClose?: () => void;
  } = $props();

  const done = (): void => onClose?.();

  /** Of an ebook, until Drive has said it: null. */
  let textBytes = $state<number | null>(null);

  const splitApplies = $derived(book !== undefined && book.kind === 'folder' && book.parts.length > 1);
  // Plan 1.6 Task 3: an edit may show a book in a series whose folder it isn't in, or that has none.
  const mergeApplies = $derived(
    $library && series !== undefined && (getAppContext()?.services.canMerge(series.id, book?.id) ?? false),
  );

  onMount(async () => {
    const ctx = getAppContext();
    if (!ctx || book === undefined) return;
    if (isEbook(book) && !downloaded && $platformHas.downloads) textBytes = (await ctx.reading?.sizeOf(book.id).catch(() => null)) ?? null;
  });

  /**
   * Plan 1.2 Task 12 (H3): start and close at once; progress and failure
   * show on the tile, here ("Download failed · Retry") and on Downloads,
   * from the download status — the rejection itself has nothing to add.
   */
  function doDownload(narration?: boolean): void {
    const ctx = getAppContext();
    if (!ctx || book === undefined) return;
    void (narration === undefined ? ctx.downloads.download(book) : ctx.downloads.download(book, { narration })).catch(() => {});
    done();
  }

  const bookBytes = $derived(book ? book.parts.reduce((n, p) => n + p.size, 0) : 0);
  const narrated = $derived(!!book && !!$indexEntries[book.id]?.ebook?.narrated);
  const isPaired = $derived(!!book && $pairedBooks.has(book.id));
  /** Also those that still wait for something. */
  const pairs = getAppContext()?.pairing?.pairs ?? readable<Record<string, { audioId: string }>>({});
  const isPutTogether = $derived(!!book && (book.id in $pairs || Object.values($pairs).some((p) => p.audioId === book.id)));
  const dlState = $derived(book ? $downloadStates[book.id] : undefined);

  async function doRemoveDownload(): Promise<void> {
    const ctx = getAppContext();
    if (!ctx || book === undefined) return;
    await ctx.downloads.remove(book.id);
    done();
  }

  async function toggleFinished(): Promise<void> {
    const ctx = getAppContext();
    if (!ctx || book === undefined) return;
    // Plan 1.2 Task 4 (I2): one path; it never takes a position from the view.
    await ctx.services.markFinished(book.id, !finished);
    done();
  }

  let resetting = $state(false);
  let resetError = $state('');
  /** The same, but its first time is kept, and it opens. */
  async function again(): Promise<void> {
    const ctx = getAppContext();
    if (!ctx || book === undefined || resetting) return;
    const shown = book;
    resetting = true;
    resetError = '';
    try {
      await ctx.services.readAgain(shown.id);
      await leave(() => void openAndShow(shown));
    } catch {
      resetError = "Couldn't start this book again. Try again.";
    } finally {
      resetting = false;
    }
  }
  /** Without a question first: the bar that follows has an Undo. */
  async function reset(): Promise<void> {
    const ctx = getAppContext();
    if (!ctx || book === undefined || resetting) return;
    resetting = true;
    resetError = '';
    try {
      await ctx.services.resetProgress(book.id);
      onClose?.();
    } catch {
      resetError = "Couldn't reset this book. Try again.";
    } finally {
      resetting = false;
    }
  }

  /** Plan 4.3. The menu goes first, as in `edit`. */
  async function open(as: 'read' | 'listen'): Promise<void> {
    if (!book) return;
    const shown = book;
    onClose?.();
    await tick();
    return openAndShow(shown, { as });
  }

  /** Plan 1.6 Task 4. The menu goes first: it gives focus back to its opener, where the sheet returns it later. */
  async function leave(then: () => void): Promise<void> {
    if (onLeave) return onLeave(then);
    onClose?.();
    await tick();
    then();
  }
  const edit = (id: string): Promise<void> => leave(() => editingBookId.set(id));

  const details = (id: string): Promise<void> => leave(() => showDetails(id));
  /** Read before the menu goes, and its book with it. */
  const selectThese = (ids: string[]): Promise<void> => leave(() => select(ids));
  const askToDelete = (id: string): Promise<void> => leave(() => deleteOf.set(id));
  const showStatus = (id: string): Promise<void> => leave(() => statusOf.set({ bookId: id }));

  /** The apps write it down; the others ask the one for Windows for it. */
  const showText = (id: string): Promise<void> => leave(() => spokenOf.set(id));

  const pairIt = (id: string): Promise<void> => leave(() => pairingOf.set(id));

  let tryFailed = $state(false);
  /** Without counting as started, and for one that is tried already: it counts from now on. */
  async function setTried(on: boolean): Promise<void> {
    if (!book) return;
    const shown = book;
    tryFailed = false;
    try {
      await getAppContext()?.services.setTried(shown.id, on);
      if (on) await leave(() => void openAndShow(shown));
      else done();
    } catch {
      tryFailed = true;
    }
  }

  let upNextFailed = $state(false);
  /** One that can't be stored leaves the menu open, to say so. */
  async function setUpNext(ids: string[], on: boolean): Promise<void> {
    upNextFailed = false;
    try {
      await getAppContext()?.services.setUpNext(ids, on);
      done();
    } catch {
      upNextFailed = true;
    }
  }
  /** Of a series: what isn't begun, finished or on the list yet, in its order. */
  const seriesToAdd = $derived(
    series && !book
      ? allSeriesBooks($shownLibrary, series.id)
          .map((b) => b.id)
          .filter((id) => !isBegun($countedProgress[id]) && !$indexEntries[id]?.ebook?.locked && !$upNextBooks.some((b) => b.id === id))
      : [],
  );

  let hideFailed = $state(false);
  /** One that can't be stored leaves the menu open, to say so. */
  async function hide(ids: string[]): Promise<void> {
    hideFailed = false;
    try {
      await getAppContext()?.services.setHidden(ids, true);
      onClose?.();
    } catch {
      hideFailed = true;
    }
  }

  // Plan 1.1 Task 9: saveOverrides rethrows when Drive can't be read; say so
  // and change nothing rather than rebuilding from a guess.
  let overrideError = $state('');

  async function applyOverride(kind: 'split' | 'merge', id: string): Promise<void> {
    const ctx = getAppContext();
    if (!ctx) return;
    overrideError = '';
    try {
      await ctx.services.saveOverrides((o) => {
        if (!o[kind].includes(id)) o[kind].push(id);
      });
    } catch {
      overrideError = "Couldn't reach Google Drive. Try again when you're online.";
      return;
    }
    await ctx.loadCachedLibrary();
    onClose?.();
  }

  async function doSplit(): Promise<void> {
    if (book === undefined || !splitApplies) return;
    await applyOverride('split', book.id);
  }

  async function doMerge(): Promise<void> {
    if (series === undefined || !mergeApplies) return;
    await applyOverride('merge', series.id);
  }

  const MODES = [
    ['auto', 'Auto-hide'],
    ['pin', 'Always show'],
    ['hide', 'Hidden'],
  ] as const;

  // ---- derived detail lines -------------------------------------------------
  const seriesCountText = $derived(
    series ? `${series.bookIds.length} ${series.bookIds.length === 1 ? 'book' : 'books'}` : '',
  );
</script>

{#snippet finishItem()}
  {#if only}
    <!-- In sight there. -->
  {:else if finished}
    <button class="bm-item" onclick={() => void toggleFinished()}><span class="bm-icon"><Icon name="check-off" size={18} /></span>Mark unfinished</button>
  {:else}
    <button class="bm-item" onclick={() => void toggleFinished()}><span class="bm-icon"><Icon name="check" size={18} /></span>Mark finished</button>
  {/if}
  {#if book && canReset && !only && $progressByBook[book.id]?.finished}
    <button class="bm-item" disabled={resetting} onclick={() => void again()}><span class="bm-icon"><Icon name="refresh" size={18} /></span>{againName(book, narrated)}</button>
  {/if}
  {#if book && canReset && isBegun($progressByBook[book.id])}
    <button class="bm-item" disabled={resetting} onclick={() => void reset()}><span class="bm-icon"><Icon name="undo" size={18} /></span>{resetting ? 'Resetting…' : 'Reset progress'}</button>
    {#if resetError}<p class="notice error" role="alert">{resetError}</p>{/if}
  {/if}
{/snippet}

{#snippet tryItem()}
  {#if book && $triedBooks.has(book.id) && !finished}
    <button class="bm-item" onclick={() => void setTried(false)}><span class="bm-icon"><Icon name="play" size={18} /></span>Count as started</button>
  {:else if book && !playerControls && canReset && !isBegun($progressByBook[book.id])}
    <button class="bm-item" onclick={() => void setTried(true)}><span class="bm-icon"><Icon name="eye" size={18} /></span>Try without starting</button>
  {/if}
  {#if tryFailed}<p class="notice error" role="alert">Bard couldn't store that on this device. Try again.</p>{/if}
{/snippet}

{#snippet upNextItem()}
  {#if series && !book}
    {#if seriesToAdd.length > 0}
      <button class="bm-item" onclick={() => void setUpNext(seriesToAdd, true)}><span class="bm-icon"><Icon name="up-next" size={18} /></span>Add {seriesToAdd.length === 1 ? 'one book' : `${seriesToAdd.length} books`} to Up next</button>
    {/if}
  {:else if book && $upNextBooks.some((b) => b.id === book.id)}
    <button class="bm-item" onclick={() => void setUpNext([book.id], false)}><span class="bm-icon"><Icon name="up-next-off" size={18} /></span>Remove from Up next</button>
  {:else if book}
    <button class="bm-item" onclick={() => void setUpNext([book.id], true)}><span class="bm-icon"><Icon name="up-next" size={18} /></span>Add to Up next</button>
  {/if}
  {#if upNextFailed}<p class="notice error" role="alert">Bard couldn't store that on this device. Try again.</p>{/if}
{/snippet}

{#snippet audioDownloadItems()}
  {#if !$platformHas.downloads}
    <!-- Plan 3.1: nothing can be kept here. -->
  {:else if downloaded}
    <button class="bm-item" onclick={() => void doRemoveDownload()}><span class="bm-icon"><Icon name="trash" size={18} /></span>Remove download</button>
  {:else if dlState?.state === 'error'}
    <button class="bm-item" onclick={() => doDownload()}><span class="bm-icon" aria-hidden="true">!</span>Download failed · Retry</button>
  {:else if dlState?.state === 'downloading'}
    <button class="bm-item" disabled><span class="bm-icon"><Icon name="download" size={18} /></span>Downloading…</button>
  {:else}
    <button class="bm-item" onclick={() => doDownload()}><span class="bm-icon"><Icon name="download" size={18} /></span>Download ({formatBytes(bookBytes)})</button>
  {/if}
{/snippet}

{#snippet downloadItems()}
  {#if !$platformHas.downloads}
    <!-- Plan 3.1: nothing can be kept here. -->
  {:else if dlState?.state === 'error'}
    <button class="bm-item" onclick={() => doDownload()}><span class="bm-icon" aria-hidden="true">!</span>Download failed · Retry</button>
  {:else if dlState?.state === 'downloading'}
    <button class="bm-item" disabled><span class="bm-icon"><Icon name="download" size={18} /></span>Downloading…</button>
  {:else}
    {#if !downloaded}
      <button class="bm-item" onclick={() => doDownload(false)}>
        <span class="bm-icon"><Icon name="download" size={18} /></span>Download{narrated ? ' text only' : ''}{textBytes === null ? '' : ` (${formatBytes(textBytes)})`}
      </button>
    {/if}
    {#if narrated && ($platformHas.ebookSound || isPaired) && (!downloaded || (dlState?.state === 'done' && dlState.textOnly))}
      <button class="bm-item" onclick={() => doDownload(true)}>
        <span class="bm-icon"><Icon name="download" size={18} /></span>Download {downloaded ? 'narration' : 'text and narration'} ({formatBytes((book ? soundBytesOf(book, $library, $pairedBooks) : 0) + (textBytes ?? 0))})
      </button>
    {/if}
    {#if downloaded}
      <button class="bm-item" onclick={() => void doRemoveDownload()}><span class="bm-icon"><Icon name="trash" size={18} /></span>Remove download</button>
    {/if}
  {/if}
{/snippet}

{#snippet editItem(id: string)}
  {#if !only}<button class="bm-item" onclick={() => void details(id)}><span class="bm-icon"><Icon name="info" size={18} /></span>Details</button>{/if}
  {#if !only && getAppContext()?.hardcover}
    <button class="bm-item" onclick={() => void showStatus(id)}><span class="bm-icon"><Icon name="status" size={18} /></span>Reading status <HardcoverMark bookId={id} words class="bm-mark" /></button>
  {/if}
  <button class="bm-item" onclick={() => void edit(id)}><span class="bm-icon"><Icon name="edit" size={18} /></span>Edit book</button>
{/snippet}

{#snippet textItem(id: string)}
  {#if getAppContext()?.spoken}
    <button class="bm-item" onclick={() => void showText(id)}><span class="bm-icon"><Icon name="said" size={18} /></span>Text of this audiobook</button>
  {/if}
{/snippet}

{#snippet pairItem(id: string)}
  <!-- One with a voice inside needs no other. -->
  {#if getAppContext()?.pairing && (isPaired || (!narrated && !$indexEntries[id]?.ebook?.locked))}
    <button class="bm-item" onclick={() => void pairIt(id)}><span class="bm-icon"><Icon name="merge" size={18} /></span>{isPutTogether ? 'Ebook and audiobook' : (book && isEbook(book)) ? 'Pair with an audiobook' : 'Pair with an ebook'}</button>
  {/if}
{/snippet}

{#snippet hideItem(ids: string[], what: string)}
  <!-- Not over the player of the book. -->
  {#if !playerControls && canHide}
    <button class="bm-item" onclick={() => void hide(ids)}><span class="bm-icon"><Icon name="eye-off" size={18} /></span>{what}</button>
    {#if hideFailed}<p class="notice error" role="alert">Bard couldn't store that on this device. Try again.</p>{/if}
  {/if}
{/snippet}

{#snippet deleteItem(id: string)}
  {#if !playerControls && canDelete && getAppContext()?.removing}
    <button class="bm-item" onclick={() => void askToDelete(id)}><span class="bm-icon"><Icon name="trash" size={18} /></span>Delete from Google Drive</button>
  {/if}
{/snippet}

{#snippet selectItem(ids: string[])}
  <!-- A long press on a tile does the same. -->
  {#if !playerControls && !only}
    <button class="bm-item" onclick={() => void selectThese(ids)}><span class="bm-icon"><Icon name="list" size={18} /></span>Select</button>
  {/if}
{/snippet}

{#snippet playerItems()}
  {#if playerControls && (!$eInk || onEdges)}
    <!-- First: in the player it is mostly this that is looked for. -->
    <h3 class="bm-sub">Player</h3>
    {#if onBackground}
      <button class="bm-item" onclick={onBackground}><span class="bm-icon"><Icon name="picture" size={18} /></span>Player background</button>
    {/if}
    {#if onSize}
      <button class="bm-item" onclick={onSize}><span class="bm-icon"><Icon name="grow" size={18} /></span>Size without controls</button>
    {/if}
    {#if onEdges}
      <button class="bm-item" onclick={onEdges}><span class="bm-icon"><Icon name="next" size={18} /></span>Skip opening and credits</button>
    {/if}
    <!-- Plan 1.3 Task 7: selecting keeps the menu open so the user can
         watch the controls change behind it. -->
    {#if !$eInk}<fieldset class="bm-modes">
      <legend>Player controls</legend>
      <div>
        {#each MODES as [value, name] (value)}
          <label><input type="radio" name="controls-mode" {value} checked={$controlsMode === value} onchange={() => controlsMode.set(value)} />{name}</label>
        {/each}
      </div>
    </fieldset>{/if}
    <h3 class="bm-sub bm-next">Book</h3>
  {/if}
{/snippet}

{#snippet applyItems()}
  {#if splitApplies}
    <button class="bm-item" onclick={() => void doSplit()}><span class="bm-icon"><Icon name="split" size={18} /></span>Split into separate books</button>
  {/if}
  {#if mergeApplies}
    <button class="bm-item" onclick={() => void doMerge()}><span class="bm-icon"><Icon name="merge" size={18} /></span>Merge into one book</button>
  {/if}
  {#if overrideError}
    <p class="notice error" role="alert">{overrideError}</p>
  {/if}
{/snippet}

<nav class="book-menu" aria-label={book ? `Actions for ${book.title}` : `Actions for ${series?.title ?? 'series'}`}>
  <!-- Plan 1.2 Task 13 (L5): the sheet's header carries the title; actions get icons. -->
  {@render playerItems()}
  {#if book && only === 'download'}
    {#if isEbook(book)}{@render downloadItems()}{:else}{@render audioDownloadItems()}{/if}
  {:else if book && isEbook(book)}
    {#if !$indexEntries[book.id]?.ebook?.locked}
      {#if $indexEntries[book.id]?.ebook?.narrated && !playerControls && !only}
        <button class="bm-item" onclick={() => open('read')}><span class="bm-icon"><Icon name="book" size={18} /></span>Read</button>
        <button class="bm-item" onclick={() => open('listen')}><span class="bm-icon"><Icon name="headphones" size={18} /></span>Listen</button>
      {/if}
      {#if !only}{@render tryItem()}{@render downloadItems()}{/if}
      {@render upNextItem()}
      {@render finishItem()}
      {@render pairItem(book.id)}
    {/if}
    {@render editItem(book.id)}
    {@render selectItem([book.id])}
    {@render hideItem([book.id], 'Hide from Bard')}
    {@render deleteItem(book.id)}
  {:else}
    {#if book}
      {#if !only}{@render tryItem()}{@render audioDownloadItems()}{/if}
      {@render upNextItem()}
      {@render finishItem()}
      {@render textItem(book.id)}
      {@render pairItem(book.id)}
      {@render editItem(book.id)}
      {@render selectItem([book.id])}
      {@render hideItem([book.id], 'Hide from Bard')}
      {@render deleteItem(book.id)}
    {/if}
    {#if series && !book}
      <p class="bm-sub">{seriesCountText}</p>
      {@render upNextItem()}
      {@render selectItem(allSeriesBooks($shownLibrary, series.id).map((b) => b.id))}
      {@render hideItem(allSeriesBooks($shownLibrary, series.id).map((b) => b.id), 'Hide series from Bard')}
    {/if}
    {@render applyItems()}
  {/if}
</nav>

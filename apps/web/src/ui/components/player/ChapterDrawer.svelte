<script lang="ts">
  // Plan 1.4 Task 4: the desktop player's chapter drawer. It slides in over
  // the scene from the right and moves nothing under it. The player opens it
  // through `playerSheet === 'chapters'`, so the "a menu is open" hold keeps
  // the controls up. Picking a chapter leaves it open.
  // Plan 1.7 Task 4: dragged to the right it closes, by the same `onClose`.
  import { tick, untrack } from 'svelte';
  import { get } from 'svelte/store';
  import {
    controllerState,
    coverUrls,
    indexEntries,
    library,
    openAndShow,
    placeholderGradient,
    type Book,
  } from '../../stores/app';
  import { orderedSeriesBooks } from '../../libraryView';
  import { sheetAnchor } from '../../stores/layout';
  import { holdBackKey, panelDrag } from '../../gestures/panelDrag';
  import { openLayer } from '../../openLayers';
  import BookmarkList from './BookmarkList.svelte';
  import ChapterList from './ChapterList.svelte';
  import Icon from '../../icons/Icon.svelte';

  let { open, onClose }: { open: boolean; onClose: () => void } = $props();

  let tab = $state<'chapters' | 'bookmarks'>('chapters');
  let scroller = $state<HTMLElement | null>(null);

  const drag = panelDrag('right', () => onClose);
  /** Every other way to close it. */
  function close(): void {
    if (!drag.closing()) onClose();
  }

  $effect(() => (open ? openLayer(close) : undefined));

  // Primitives, so a playback tick re-runs none of the effects below.
  const bookId = $derived($controllerState?.bookId);
  const chapterIndex = $derived($controllerState?.chapterIndex ?? 0);
  const chapterCount = $derived(bookId ? ($indexEntries[bookId]?.chapters.length ?? 0) : 0);

  const upNext = $derived((() => {
    const book = bookId ? $library.books[bookId] : undefined;
    const series = book?.seriesId ? $library.series[book.seriesId] : undefined;
    if (!book || !series) return undefined;
    const ordered = orderedSeriesBooks($library, series.id);
    const idx = ordered.findIndex((b) => b.id === book.id);
    const next = idx >= 0 ? ordered[idx + 1] : undefined;
    return next && { book: next, number: idx + 2 };
  })());
  const upNextCover = $derived(upNext ? ($coverUrls[upNext.book.id] as string | undefined) : undefined);

  function currentRow(): HTMLElement | null {
    return scroller?.querySelector<HTMLElement>('[aria-current="true"]') ?? null;
  }

  /** Scrolls the list alone: `scrollIntoView` could move the page as well. */
  function reveal(centre: boolean): void {
    const row = currentRow();
    if (!row || !scroller) return;
    const box = scroller.getBoundingClientRect();
    const r = row.getBoundingClientRect();
    if (centre) scroller.scrollTop += r.top + r.height / 2 - (box.top + box.height / 2);
    else if (r.top < box.top) scroller.scrollTop += r.top - box.top;
    else if (r.bottom > box.bottom) scroller.scrollTop += r.bottom - box.bottom;
  }

  // Opens at the current chapter: again for a new book, a late chapter list,
  // or a return from Bookmarks.
  $effect(() => {
    void bookId;
    void chapterCount;
    if (open && tab === 'chapters') void tick().then(() => reveal(true));
  });

  // Then only follows it when the book moves on to a chapter out of view.
  $effect(() => {
    void chapterIndex;
    if (untrack(() => open && tab === 'chapters')) void tick().then(() => reveal(false));
  });

  // Focus moves in, and back to the opener on close. The anchor is asked
  // first: Safari doesn't focus a button that is clicked.
  $effect(() => {
    if (!open) return;
    tab = 'chapters';
    const active = document.activeElement;
    const opener = get(sheetAnchor) ?? (active instanceof HTMLElement ? active : null);
    void tick().then(() => (currentRow() ?? scroller)?.focus({ preventScroll: true }));
    return () => {
      if (opener && document.contains(opener)) opener.focus();
    };
  });

  function openNext(book: Book): void {
    onClose();
    void openAndShow(book);
  }

  function onKeydown(e: KeyboardEvent): void {
    if (!open) return;
    if (drag.closing()) holdBackKey(e);
    else if (e.key === 'Escape') close();
  }
</script>

<svelte:window onkeydown={onKeydown} />

{#if open}
  <div class="drawer-backdrop" onclick={close} aria-hidden="true"></div>
  <div class="drawer" role="dialog" aria-label="Chapters and bookmarks" {@attach drag.panel}>
    <header class="drawer-head">
      <div class="sheet-tabs" role="tablist" aria-label="Chapter list and bookmarks">
        <button role="tab" aria-selected={tab === 'chapters'} onclick={() => (tab = 'chapters')}>Chapters</button>
        <button role="tab" aria-selected={tab === 'bookmarks'} onclick={() => (tab = 'bookmarks')}>Bookmarks</button>
      </div>
      <button class="sheet-close" aria-label="Close" onclick={close}><Icon name="close" size={18} /></button>
    </header>
    <div class="drawer-scroll" role="tabpanel" aria-label={tab === 'chapters' ? 'Chapters' : 'Bookmarks'} tabindex="-1" bind:this={scroller}>
      {#if tab === 'chapters'}
        <ChapterList />
      {:else}
        <BookmarkList />
      {/if}
    </div>
    {#if upNext}
      <section class="drawer-next">
        <h2>Up next</h2>
        <button onclick={() => openNext(upNext.book)}>
          <span
            class="drawer-cover"
            style={upNextCover ? `background-image: url("${upNextCover}")` : `background: ${placeholderGradient(upNext.book.id)}`}
          ></span>
          <span class="drawer-next-text">
            <span class="drawer-next-title">{upNext.book.title}</span>
            <span class="drawer-next-sub">Book {upNext.number}</span>
          </span>
        </button>
      </section>
    {/if}
  </div>
{/if}

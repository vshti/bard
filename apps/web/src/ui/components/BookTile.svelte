<script lang="ts">
  import type { Book } from '../stores/app';
  import {
    downloadStates,
    downloadedIds,
    indexEntries,
    placeMs,
    platformHas,
    progressByBook,
  } from '../stores/app';
  import { isEbook } from '../../core/types';
  import { bookStatusText, bookTotalMs } from '../libraryView';
  import Icon from '../icons/Icon.svelte';
  import CoverArt from './CoverArt.svelte';

  // One book tile: cover (or title placeholder), progress ring, download
  // status. Split out of CoverGrid so the grid loop needs no deprecated
  // `{@const}` and the derived per-book values live with the tile.
  // Plan 4.1 Task 6: an ebook's says what it is, and nothing of listening; where it can be read, also how far.
  let {
    book,
    shape = 'square',
    onOpen,
    onMenu,
    onPressStart,
    onPressEnd,
  }: {
    book: Book;
    shape?: 'square' | 'tall';
    onOpen: (book: Book) => void;
    onMenu: (book: Book, el?: HTMLElement) => void;
    onPressStart: (book: Book) => void;
    onPressEnd: () => void;
  } = $props();

  let tileEl = $state<HTMLElement | null>(null);

  const ebook = $derived(isEbook(book));
  const rec = $derived(ebook && !$platformHas.reader ? undefined : $progressByBook[book.id]);
  const totalMs = $derived(bookTotalMs({ index: $indexEntries }, book.id));
  const pct = $derived(rec && totalMs > 0 ? Math.min(1, Math.max(0, placeMs(rec, $indexEntries[book.id]?.parts) / totalMs)) : 0);
  const caption = $derived(bookStatusText({ index: $indexEntries, progress: $progressByBook, reader: $platformHas.reader }, book));
  const downloaded = $derived($downloadedIds.has(book.id));
  const dl = $derived($downloadStates[book.id]);

  // Plan 1.2 Task 10 (H2): ✓ finished first, then ⬇ downloaded, ☁ otherwise;
  // a download in progress shows its percentage, a failed one shows !.
  const badge = $derived.by(() => {
    if (rec?.finished) return { icon: 'check' as const, cls: 'finished' };
    if (ebook) return null;
    if (!$platformHas.downloads) return null; // every book is streamed: that says nothing
    if (downloaded) return { icon: 'download' as const, cls: 'downloaded' };
    if (dl?.state === 'downloading') {
      const p = dl.bytesTotal > 0 ? Math.floor((dl.bytesDone / dl.bytesTotal) * 100) : 0;
      return { text: `${p}%`, cls: 'downloading', pct: p };
    }
    if (dl?.state === 'error') return { text: '!', cls: 'error' };
    return { icon: 'cloud' as const, cls: 'cloud' };
  });
</script>

<button
  class="tile"
  bind:this={tileEl}
  onclick={() => onOpen(book)}
  oncontextmenu={(e) => {
    e.preventDefault();
    onMenu(book, tileEl ?? undefined);
  }}
  onmousedown={() => onPressStart(book)}
  onmouseup={onPressEnd}
  onmouseleave={onPressEnd}
  ontouchstart={() => onPressStart(book)}
  ontouchend={onPressEnd}
  ontouchmove={onPressEnd}
  aria-label={`${book.title}, ${caption}${ebook || !$platformHas.downloads ? '' : downloaded ? ', downloaded' : ', streaming'}`}
>
  <CoverArt bookId={book.id} title={book.title} {shape} class="cover">
    {#if ebook}
      <span class="ebook-kind" aria-hidden="true">
        <Icon name="book" size={15} />
        {#if $indexEntries[book.id]?.ebook?.narrated}<Icon name="headphones" size={15} />{/if}
      </span>
    {/if}
    {#if rec && totalMs > 0 && !rec.finished}
      <svg class="ring" viewBox="0 0 44 44" aria-hidden="true">
        <circle class="ring-bg" cx="22" cy="22" r="19"></circle>
        <circle
          class="ring-fg"
          cx="22" cy="22" r="19"
          style="stroke-dasharray: {(pct * 119.38).toFixed(1)} 119.38"></circle>
      </svg>
    {/if}
    {#if badge}
      <span
        class={['status', `status-${badge.cls}`]}
        style={badge.pct !== undefined ? `--dl: ${badge.pct * 3.6}deg` : undefined}
        aria-hidden="true">{#if badge.icon}<Icon name={badge.icon} size={15} />{:else}{badge.text}{/if}</span>
    {/if}
  </CoverArt>
  <span class="tile-title">{book.title}</span>
  <span class="tile-sub">{caption}</span>
</button>

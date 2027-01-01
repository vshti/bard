<script lang="ts">
  import type { Book } from '../stores/app';
  import {
    coverLooks,
    downloadStates,
    downloadedIds,
    indexEntries,
    platformHas,
    countedProgress,
  } from '../stores/app';
  import { isEbook } from '../../core/types';
  import { ownShape } from '../coverLook';
  import { bookStatusText, isBegun, progressOf } from '../libraryView';
  import Icon from '../icons/Icon.svelte';
  import { growFrom } from '../playerLayer';
  import CoverArt from './CoverArt.svelte';
  import HardcoverMark from './hardcover/HardcoverMark.svelte';
  import { syncSigns } from '../stores/syncSigns';

  // One book tile: cover (or title placeholder), progress line, download
  // status. Split out of CoverGrid so the grid loop needs no deprecated
  // `{@const}` and the derived per-book values live with the tile.
  // Plan 4.1 Task 6: an ebook's says what it is, and nothing of listening; where it can be read, also how far.
  let {
    book,
    shape = 'own',
    note = undefined,
    chosen = null,
    onOpen,
    onMenu,
    onPressStart,
    onPressEnd,
  }: {
    book: Book;
    shape?: 'own' | 'tall';
    /** Shown in place of its status. */
    note?: string;
    /** Whether it is among the chosen ones; null while none are being chosen. */
    chosen?: boolean | null;
    onOpen: (book: Book) => void;
    onMenu: (book: Book, el?: HTMLElement, byTouch?: boolean) => void;
    onPressStart: (book: Book) => void;
    onPressEnd: () => void;
  } = $props();

  let tileEl = $state<HTMLElement | null>(null);

  const ebook = $derived(isEbook(book));
  const rec = $derived($countedProgress[book.id]);
  const progress = $derived(rec && progressOf($indexEntries[book.id], rec));
  const pct = $derived(progress && progress.totalMs > 0 ? Math.min(1, Math.max(0, progress.ms / progress.totalMs)) : 0);
  const caption = $derived(bookStatusText({ index: $indexEntries, progress: $countedProgress }, book));
  const downloaded = $derived($downloadedIds.has(book.id));
  const dl = $derived($downloadStates[book.id]);

  // Plan 1.2 Task 10 (H2): ✓ finished first, then ⬇ downloaded, and nothing for one that is
  // only streamed (plan 10: most are, so it says little);
  // a download in progress shows its percentage, a failed one shows !.
  const badge = $derived.by(() => {
    if (rec?.finished) return { icon: 'check' as const, cls: 'finished' };
    if (!$platformHas.downloads) return null; // every book is streamed: that says nothing
    if (downloaded) return { icon: 'download' as const, cls: 'downloaded' };
    if (dl?.state === 'downloading') {
      const p = dl.bytesTotal > 0 ? Math.floor((dl.bytesDone / dl.bytesTotal) * 100) : 0;
      return { text: `${p}%`, cls: 'downloading', pct: p };
    }
    if (dl?.state === 'error') return { text: '!', cls: 'error' };
    return null;
  });
</script>

<div class={['tile-cell', chosen !== null && 'choosing', chosen && 'chosen']} style:--shape={ownShape($coverLooks[book.id], ebook).toFixed(4)}>
<button
  class="tile"
  bind:this={tileEl}
  onclick={(e) => {
    if (chosen === null) growFrom(e.currentTarget.querySelector('.cover'));
    onOpen(book);
  }}
  oncontextmenu={(e) => {
    e.preventDefault();
    onMenu(book, tileEl ?? undefined, 'pointerType' in e && e.pointerType === 'touch');
  }}
  onmousedown={() => onPressStart(book)}
  onmouseup={onPressEnd}
  onmouseleave={onPressEnd}
  ontouchstart={() => onPressStart(book)}
  ontouchend={onPressEnd}
  ontouchmove={onPressEnd}
  aria-pressed={chosen ?? undefined}
  aria-label={`${book.title}, ${note ? `${note}, ` : ''}${caption}${!$platformHas.downloads ? '' : downloaded ? ', downloaded' : ebook ? '' : ', streaming'}${$syncSigns[book.id] ? `, ${$syncSigns[book.id]!.text}` : ''}`}
>
  <CoverArt bookId={book.id} title={book.title} {shape} {ebook} class="cover">
    {#if ebook}
      <span class="ebook-kind" aria-hidden="true">
        <Icon name="book" size={15} />
        {#if $indexEntries[book.id]?.ebook?.narrated}<Icon name="headphones" size={15} />{/if}
      </span>
    {/if}
    {#if rec && progress && progress.totalMs > 0 && !rec.finished && isBegun(rec)}
      <span class="tile-line" aria-hidden="true"><span style:width={`${(pct * 100).toFixed(1)}%`}></span></span>
    {/if}
    <HardcoverMark bookId={book.id} silent class="tile-mark" />
    {#if chosen !== null}<span class="tile-check" aria-hidden="true">{#if chosen}<Icon name="check" size={16} />{/if}</span>{/if}
    {#if badge && chosen === null}
      <span
        class={['status', `status-${badge.cls}`]}
        style={badge.pct !== undefined ? `--dl: ${badge.pct * 3.6}deg` : undefined}
        aria-hidden="true">{#if badge.icon}<Icon name={badge.icon} size={15} />{:else}{badge.text}{/if}</span>
    {/if}
  </CoverArt>
  <span class="tile-title">{book.title}</span>
  <span class="tile-sub">{note || caption}</span>
</button>
  <!-- Plan 10: what a right click opens, in sight. -->
  <span class="tile-end"><button class="tile-more" aria-label={`Actions for ${book.title}`} aria-haspopup="dialog" onclick={(e) => onMenu(book, e.currentTarget)}><Icon name="more" size={18} /></button></span>
</div>

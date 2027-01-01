<script lang="ts">
  /** The page of one series: where the listener is in it, one button that goes on, and its books in their order. */
  import { bookBackdrop } from '../../bookBackdrop.svelte';
  import { placeText } from '../../bookFacts';
  import { ownShape } from '../../coverLook';
  import Icon from '../../icons/Icon.svelte';
  import { allSeriesBooks, bookStatusText, formatLength, orderedSeriesBooks, progressOf, seriesProgress, seriesProgressText, seriesSummary } from '../../libraryView';
  import { growFrom } from '../../playerLayer';
  import { isEbook } from '../../../core/types';
  import { coverLooks, downloadedIds, indexEntries, openAndShow, countedProgress, shownLibrary, type Book, type Series } from '../../stores/app';
  import { statistics } from '../../stores/statistics';
  import BookMenu from '../BookMenu.svelte';
  import NotOwned from './NotOwned.svelte';
  import CoverArt from '../CoverArt.svelte';
  import PlayerMenu from '../PlayerMenu.svelte';

  let { series }: { series: Series } = $props();

  const libState = $derived({ library: $shownLibrary, index: $indexEntries, progress: $countedProgress });
  const books = $derived(orderedSeriesBooks($shownLibrary, series.id));
  const children = $derived(
    series.childSeriesIds.flatMap((id) => {
      const child = $shownLibrary.series[id];
      return child ? { child, cover: $shownLibrary.books[seriesSummary($shownLibrary, id).coverBookId ?? ''] } : [];
    }),
  );
  const progress = $derived(seriesProgress(libState, series.id));
  const current = $derived(progress.current && !$indexEntries[progress.current.id]?.ebook?.locked ? progress.current : undefined);
  const back = bookBackdrop(() => (progress.current ?? books[0])?.id ?? seriesSummary($shownLibrary, series.id).coverBookId);

  /** The author most of its books share, if the index knows any. */
  const author = $derived.by(() => {
    const counts = new Map<string, number>();
    for (const b of allSeriesBooks($shownLibrary, series.id)) {
      const a = $indexEntries[b.id]?.meta?.author;
      if (a) counts.set(a, (counts.get(a) ?? 0) + 1);
    }
    return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0];
  });

  const TEN_HOURS = 36_000_000;
  const where = $derived.by(() => {
    const { total, finished, leftMs } = progress;
    if (total === 0 || finished === total) return seriesProgressText(progress);
    // Of many hours the minutes say nothing.
    const length = leftMs === null ? '' : leftMs >= TEN_HOURS ? `${Math.round(leftMs / 3_600_000)} hours` : formatLength(leftMs);
    if (!progress.begun) return [`${total} ${total === 1 ? 'book' : 'books'}`, length].filter(Boolean).join(', ');
    return `${finished} of ${total} finished${length && `, ${length} left`}`;
  });
  const goText = $derived.by(() => {
    if (!current) return '';
    // Of a series in this one, the number alone says little.
    const what = current.seriesIndex !== null && current.seriesId === series.id ? `book ${current.seriesIndex}` : current.title;
    return progress.begun ? `Go on with ${what}` : `Start ${what}`;
  });

  const finishedAt = $derived(new Map(($statistics?.lists.finished ?? []).map((f) => [f.book, f.at])));
  /** 0 to 1; null unless it is under way. */
  function partOf(book: Book): number | null {
    const rec = $countedProgress[book.id];
    if (!rec || rec.finished || rec.bookPositionMs <= 0) return null;
    const { ms, totalMs } = progressOf($indexEntries[book.id], rec);
    return totalMs > 0 ? Math.min(1, ms / totalMs) : null;
  }
  function textOf(book: Book): string {
    // An ebook that isn't begun says what it is, as in the library.
    const done = $countedProgress[book.id]?.finished;
    const isNew = isEbook(book) && !done && partOf(book) === null;
    const place = placeText(book, $indexEntries[book.id], $countedProgress[book.id], finishedAt.get(book.id));
    return [isNew ? bookStatusText(libState, book) : place.left || (done ? place.text.split(' · ')[0] : place.text), $downloadedIds.has(book.id) && 'downloaded'].filter(Boolean).join(' · ');
  }

  let menu = $state<Book | 'series' | null>(null);
  let anchor = $state<HTMLElement | null>(null);
  const menuBook = $derived(menu && menu !== 'series' ? menu : undefined);

  function open(book: Book, from: HTMLElement): void {
    growFrom(from.querySelector('.stop-cover'));
    void openAndShow(book);
  }
</script>

<div class={['series-top', back.picture && 'pictured']} style:--shade={back.picture?.shade}>
  {#if back.picture}
    <span class="book-glow book-picture" aria-hidden="true" style:background-image={`url("${back.picture.url}")`}></span>
  {:else if back.glow}
    <span class="book-glow" aria-hidden="true" style:--glow-1={back.glow[0]} style:--glow-2={back.glow[1] ?? back.glow[0]} style:--glow-3={back.glow[2] ?? back.glow[0]}></span>
  {/if}
  <div class="book-names">
    <h1 class="book-title">{series.title}</h1>
    {#if author}<p>{author}</p>{/if}
    <p>{where}</p>
  </div>
  <div class="series-go">
    {#if current}<button class="primary" onclick={() => void openAndShow(current)}><Icon name={isEbook(current) ? 'book' : 'play'} size={18} /> <span>{goText}</span></button>{/if}
    <button class="series-more" aria-label={`Actions for ${series.title}`} aria-haspopup="dialog" onclick={(e) => ([menu, anchor] = ['series', e.currentTarget])}><Icon name="more" size={22} /></button>
  </div>
</div>

{#if children.length > 0}
  <ul class="stops" aria-label="Series in it">
    {#each children as { child, cover } (child.id)}
      <li class="stop">
        <a class="stop-open" href={`#/series/${child.id}`}>
          {#if cover}<CoverArt bookId={cover.id} title={child.title} ebook={isEbook(cover)} class="stop-cover" />{:else}<span class="stop-cover" aria-hidden="true"></span>{/if}
          <span class="stop-text"><b>{child.title}</b><span>{seriesProgressText(seriesProgress(libState, child.id))}</span></span>
          <Icon name="chevron-right" size={18} />
        </a>
      </li>
    {/each}
  </ul>
{/if}
{#if books.length > 0}
  <ol class="stops in-order" aria-label="Books">
    {#each books.map((b) => ({ book: b, part: partOf(b) })) as { book, part } (book.id)}
      <li class={['stop', $countedProgress[book.id]?.finished && 'done', current?.id === book.id && 'now']} style:--shape={ownShape($coverLooks[book.id], isEbook(book)).toFixed(4)}>
        <span class="stop-number" aria-hidden="true">{#if $countedProgress[book.id]?.finished}<Icon name="check" size={15} />{:else}{book.seriesIndex ?? ''}{/if}</span>
        <button class="stop-open" aria-label={[book.seriesIndex !== null && `Book ${book.seriesIndex}`, book.title, textOf(book)].filter(Boolean).join(', ')} onclick={(e) => open(book, e.currentTarget)}>
          <CoverArt bookId={book.id} title={book.title} ebook={isEbook(book)} class="stop-cover" />
          <span class="stop-text">
            <b>{book.title}</b><span>{textOf(book)}</span>
            {#if part !== null}<span class="hero-line" aria-hidden="true"><span style:width={`${(part * 100).toFixed(1)}%`}></span></span>{/if}
          </span>
        </button>
        <button class="stop-more" aria-label={`Actions for ${book.title}`} aria-haspopup="dialog" onclick={(e) => ([menu, anchor] = [book, e.currentTarget])}><Icon name="more" size={18} /></button>
      </li>
    {/each}
  </ol>
{/if}

<NotOwned {series} />

<PlayerMenu open={menu !== null} {anchor} title={menuBook?.title ?? series.title} onClose={() => (menu = null)}>
  {#if menuBook}
    <BookMenu book={menuBook} {series} downloaded={$downloadedIds.has(menuBook.id)} finished={$countedProgress[menuBook.id]?.finished ?? false} onClose={() => (menu = null)} />
  {:else if menu}
    <BookMenu {series} onClose={() => (menu = null)} />
  {/if}
</PlayerMenu>

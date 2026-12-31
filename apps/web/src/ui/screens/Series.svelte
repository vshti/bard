<script lang="ts">
import {
  downloadedIds,
  indexEntries,
  shownLibrary,
  openAndShow,
  progressByBook,
  type Book,
} from '../stores/app';
import CoverArt from '../components/CoverArt.svelte';
import { isEbook } from '../../core/types';
import CoverGrid from '../components/CoverGrid.svelte';
import LibraryHead from '../components/LibraryHead.svelte';
import { goBack, isWide } from '../stores/layout';
import { allSeriesBooks, bookStatusText, filterSeries, orderedSeriesBooks, seriesCountText, seriesSummary } from '../libraryView';
import Icon from '../icons/Icon.svelte';

// #/series lists all series as tiles; #/series/<id> shows one series
// (plan 1.2 Task 10, M11): its child series as rows with ›, then its books
// as rows "{title} · {status} · #{index}" in reading order.
let { seriesId = undefined }: { seriesId?: string } = $props();

const libState = $derived({ library: $shownLibrary, index: $indexEntries, progress: $progressByBook, downloaded: $downloadedIds });
const allSeries = $derived(filterSeries(libState, ''));
const series = $derived(seriesId ? $shownLibrary.series[seriesId] : undefined);
const books = $derived(seriesId ? orderedSeriesBooks($shownLibrary, seriesId) : []);
const children = $derived(
  series
    ? series.childSeriesIds
        .filter((id) => $shownLibrary.series[id])
        .map((id) => ({ id, title: $shownLibrary.series[id]!.title, summary: seriesSummary($shownLibrary, id) }))
    : [],
);

/** The author most of the series' books share, if the index knows any. */
const author = $derived.by(() => {
  if (!seriesId) return undefined;
  const counts = new Map<string, number>();
  for (const b of allSeriesBooks($shownLibrary, seriesId)) {
    const a = $indexEntries[b.id]?.meta?.author;
    if (a) counts.set(a, (counts.get(a) ?? 0) + 1);
  }
  let best: string | undefined;
  for (const [a, n] of counts) if (!best || n > (counts.get(best) ?? 0)) best = a;
  return best;
});

const header = $derived.by(() => {
  if (!series || !seriesId) return '';
  const count = seriesSummary($shownLibrary, seriesId).bookCount;
  return [author, `${count} ${count === 1 ? 'book' : 'books'}`].filter(Boolean).join(' · ');
});

function rowText(book: Book): string {
  const parts = [book.title, bookStatusText(libState, book)];
  if (book.seriesIndex !== null) parts.push(`#${book.seriesIndex}`);
  return parts.join(' · ');
}

function back(): void {
  goBack(series?.parentSeriesId ? `#/series/${series.parentSeriesId}` : '#/library');
}
</script>

<main class="series-screen">
  {#if seriesId}
    <button class="back" onclick={back}><Icon name="chevron-left" size={16} /> Back</button>
    {#if series}
      <h1>{series.title}<span class="h1-note">{` · ${header}`}</span></h1>
      <ul class="series-rows">
        {#each children as child (child.id)}
          <li>
            <a class="series-row" href={`#/series/${child.id}`}>
              {#if child.summary.coverBookId}
                <CoverArt bookId={child.summary.coverBookId} title={child.title} ebook={isEbook($shownLibrary.books[child.summary.coverBookId]!)} class="row-cover" />
              {:else}
                <span class="row-cover" style="background: var(--glass)" aria-hidden="true"></span>
              {/if}
              <span class="row-text">{child.title} · {seriesCountText(child.summary)}</span>
              <span class="row-chev" ><Icon name="chevron-right" size={18} /></span>
            </a>
          </li>
        {/each}
        {#each books as book (book.id)}
          <li>
            <button class="series-row" onclick={() => void openAndShow(book)}>
              <CoverArt bookId={book.id} title={book.title} ebook={isEbook(book)} class="row-cover" />
              <span class="row-text">{rowText(book)}</span>
            </button>
          </li>
        {/each}
      </ul>
    {:else}
      <p class="notice">That series isn't in your library.</p>
    {/if}
  {:else}
    <LibraryHead current="series" title="Series" />
    {#if allSeries.length === 0}
      <p class="notice">No series found — books grouped by series name appear here.</p>
    {/if}
    <CoverGrid seriesIds={allSeries} rows={!$isWide} />
  {/if}
</main>

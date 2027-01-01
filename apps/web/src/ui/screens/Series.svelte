<script lang="ts">
import {
  downloadedIds,
  indexEntries,
  shownLibrary,
  countedProgress,
} from '../stores/app';
import SeriesView from '../components/book/SeriesView.svelte';
import CoverGrid from '../components/CoverGrid.svelte';
import LibraryHead from '../components/LibraryHead.svelte';
import { goBack, isWide } from '../stores/layout';
import { filterSeries } from '../libraryView';
import Icon from '../icons/Icon.svelte';

// #/series lists all series as tiles; #/series/<id> shows one series
// (`SeriesView`).
let { seriesId = undefined }: { seriesId?: string } = $props();

const libState = $derived({ library: $shownLibrary, index: $indexEntries, progress: $countedProgress, downloaded: $downloadedIds });
const allSeries = $derived(filterSeries(libState, ''));
const series = $derived(seriesId ? $shownLibrary.series[seriesId] : undefined);

function back(): void {
  goBack(series?.parentSeriesId ? `#/series/${series.parentSeriesId}` : '#/library');
}
</script>

<main class={['series-screen', seriesId && 'book-screen']}>
  {#if seriesId}
    <button class="back" onclick={back}><Icon name="chevron-left" size={16} /> Back</button>
    {#if series}
      {#key series.id}<SeriesView {series} />{/key}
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

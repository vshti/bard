<script lang="ts">
import { onMount } from 'svelte';
import type { LibraryState } from '../stores/app';
import {
  authState,
  continueBook,
  downloadedIds,
  filterBooks,
  getAppContext,
  indexEntries,
  library,
  libraryStatus,
  progressByBook,
  knownTitles,
  unavailableIds,
  type LibraryFilter,
} from '../stores/app';
import { filterSeries, recentBooks } from '../libraryView';
import { APP_NAME } from '../constants';
import Hero from '../components/Hero.svelte';
import CoverGrid from '../components/CoverGrid.svelte';
import Icon from '../icons/Icon.svelte';

// Home / Library / Finished screens (mockup §2). Plan 1.2 Task 10 (L9): Home
// is the hero plus recent books (the library when nothing has been played);
// Library is the full grid with filters and no hero. `finished` pins the
// filter.
let { mode = 'home' }: { mode?: 'home' | 'library' | 'finished' } = $props();

const FILTERS: Array<{ id: LibraryFilter; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'notStarted', label: 'Not started' },
  { id: 'downloaded', label: 'Downloaded' },
  { id: 'finished', label: 'Finished' },
  // Plan 1.2 Task 10 (M11): Series is reachable below 900 px.
  { id: 'series', label: 'Series' },
];

let filterOverride = $state<LibraryFilter | null>(null);
let query = $state('');
let offline = $state(typeof navigator !== 'undefined' && !navigator.onLine);
let refreshing = $state(false);

const filter = $derived<LibraryFilter>(filterOverride ?? (mode === 'finished' ? 'finished' : 'all'));
const libState = $derived({
  library: $library,
  index: $indexEntries,
  progress: $progressByBook,
  downloaded: $downloadedIds,
} satisfies LibraryState);
const isHome = $derived(mode === 'home');
const showHero = $derived(isHome);
const cont = $derived(showHero ? continueBook(libState) : undefined);
const contEntry = $derived(cont ? $indexEntries[cont.id] : undefined);
const contRecord = $derived(cont ? $progressByBook[cont.id] : undefined);
const visible = $derived(filterBooks(libState, filter, query));
const unavailable = $derived($library.rootId ? unavailableIds(libState) : []);
const recent = $derived(isHome ? recentBooks(libState, cont?.id) : []);
const seriesIds = $derived(filter === 'series' ? filterSeries(libState, query) : undefined);
const isOffline = $derived(offline || $libraryStatus === 'offline');
/** M7: a scanned folder with no books at all (not a filter with no match). */
const emptyLibrary = $derived(
  !!$library.rootId && Object.keys($library.books).length === 0 && !isOffline && $libraryStatus !== 'error' && $libraryStatus !== 'refreshing',
);
const nothingMatches = $derived(
  !emptyLibrary && (seriesIds ? seriesIds.length === 0 : visible.length === 0) && unavailable.length === 0,
);

// Plan 1.2 Task 11: the tint is TintHost's (the open book, else the hero).

function updateOnline(): void {
  offline = !navigator.onLine;
}
onMount(() => {
  window.addEventListener('online', updateOnline);
  window.addEventListener('offline', updateOnline);
  return () => {
    window.removeEventListener('online', updateOnline);
    window.removeEventListener('offline', updateOnline);
  };
});

// ------------------------------------------------------------------ pull to refresh

let touchStartY = 0;
let pullY = 0;
function onTouchStart(e: TouchEvent): void {
  if (window.scrollY <= 0) touchStartY = e.touches[0]?.clientY ?? 0;
}
function onTouchMove(e: TouchEvent): void {
  // Its menus lie in it, and are dragged down to close (Plan 1.7 Task 4).
  if ((e.target as Element).closest('.sheet, .sheet-backdrop')) return;
  pullY = Math.max(0, (e.touches[0]?.clientY ?? 0) - touchStartY);
}
async function onTouchEnd(): Promise<void> {
  const dist = pullY;
  pullY = 0;
  if (dist > 80) await refresh();
}

async function refresh(): Promise<void> {
  const ctx = getAppContext();
  if (!ctx || refreshing) return;
  refreshing = true;
  try {
    await ctx.refreshLibrary();
  } catch {
    // Offline or auth failure: the cached library stays on screen.
  } finally {
    refreshing = false;
  }
}

// ------------------------------------------------------------------ forget (A8 Unavailable)

let holdTimer: ReturnType<typeof setTimeout> | null = null;
function onHoldStart(id: string): void {
  holdTimer = setTimeout(() => void forget(id), 600);
}
function onHoldEnd(): void {
  if (holdTimer) {
    clearTimeout(holdTimer);
    holdTimer = null;
  }
}

let forgetError = $state('');

async function forget(id: string): Promise<void> {
  // Plan 1.2 Task 4 (m16): name the book, never its raw id (Task 5 adds lastTitle).
  const title = $knownTitles[id]?.title ?? $library.books[id]?.title ?? 'this book';
  if (!window.confirm(`Forget progress for "${title}"? This deletes it on all devices.`)) return;
  const ctx = getAppContext();
  if (!ctx) return;
  forgetError = '';
  try {
    await ctx.services.forget(id);
  } catch (err) {
    forgetError =
      err instanceof Error && err.name === 'ForgetOfflineError'
        ? err.message
        : "Couldn't forget this book. Try again.";
  }
}
</script>

<main
  class="library-screen"
  ontouchstart={onTouchStart}
  ontouchmove={onTouchMove}
  ontouchend={onTouchEnd}
  ontouchcancel={onTouchEnd}
>
  {#if isOffline}
    <p class="notice" role="status">You're offline — showing your cached library.</p>
  {:else if $libraryStatus === 'error'}
    <div class="banner" role="alert">
      Couldn't reach Google Drive.
      <button class="primary" onclick={refresh} disabled={refreshing}>Retry</button>
    </div>
  {/if}
  {#if refreshing || $libraryStatus === 'refreshing'}
    <!-- Plan 1.2 Task 8: out of the flow, so the refresh finishing never shifts the page. -->
    <p class="refresh-pill" role="status">Refreshing…</p>
  {/if}

  {#if showHero && cont}
    <Hero book={cont} entry={contEntry} record={contRecord} />
  {/if}

  {#if !$library.rootId}
    <p class="notice">
      Your library is empty. <a href="#/setup/folder">Choose a library folder</a> in Setup.
    </p>
  {:else if emptyLibrary}
    <section class="welcome" aria-label="Welcome">
      <h2>Welcome</h2>
      <p>
        No tales found in <strong>{$library.rootName ?? 'your library folder'}</strong> yet. {APP_NAME} looks for
        .m4b, .m4a and .mp3 files, one book per file or per folder, with series as folders of books.
      </p>
      <div class="welcome-actions">
        <a class="button" href="#/setup/folder">Choose a different folder</a>
        <button class="primary" onclick={refresh} disabled={refreshing}>Scan again</button>
      </div>
    </section>
  {:else if isHome && recent.length > 0}
    <h2 class="section-head">Recent</h2>
    <CoverGrid books={recent} />
    <p class="notice"><a href="#/library">All books <Icon name="chevron-right" size={14} /></a></p>
  {:else}
    <div class="search-row">
      <label class="visually-hidden" for="library-search">Search books</label>
      <input id="library-search" class="search" type="search" placeholder="Search title, author, series" bind:value={query} />
      <button class="chip refresh" onclick={refresh} disabled={refreshing} aria-label="Refresh library"><Icon name="refresh" size={18} /></button>
    </div>
    <div class="chips">
      {#each FILTERS as f (f.id)}
        <button
          class={['chip', filter === f.id ? 'active' : '']}
          aria-pressed={filter === f.id}
          onclick={() => (filterOverride = f.id)}
        >{f.label}</button>
      {/each}
    </div>

    {#if nothingMatches}
      <p class="notice">
        {isOffline ? 'No cached books yet — connect and pull down to refresh.' : 'No books match. Try a different filter or search.'}
      </p>
    {/if}

    {#if seriesIds}
      <CoverGrid {seriesIds} />
    {:else}
      <CoverGrid books={visible} grouped={filter === 'all' && query.trim() === ''} />
    {/if}
  {/if}

  {#if unavailable.length > 0}
    <h2 class="unavailable-head">Unavailable</h2>
    {#if forgetError}<p class="forget-error" role="alert">{forgetError}</p>{/if}
    <p class="notice">These books have progress but are no longer in your library.</p>
    <ul class="unavailable">
      {#each unavailable as id (id)}
        <li
          oncontextmenu={(e) => {
            e.preventDefault();
            void forget(id);
          }}
          ontouchstart={() => onHoldStart(id)}
          ontouchend={onHoldEnd}
          ontouchcancel={onHoldEnd}
        >
          <span class="unavailable-id">{$knownTitles[id]?.title ?? 'Unknown book'} · Files moved or deleted in Drive</span>
          <button class="forget" onclick={() => void forget(id)}>Forget</button>
        </li>
      {/each}
    </ul>
  {/if}
</main>
<script lang="ts">
import { onMount } from 'svelte';
import type { LibraryState } from '../stores/app';
import {
  authState,
  continueBook,
  downloadedIds,
  filterBooks,
  getAppContext,
  folderProblems,
  hasLibraryFolder,
  indexEntries,
  isReset,
  hiddenBooks,
  library,
  shownLibrary,
  libraryFolders,
  libraryStatus,
  platformHas,
  progressByBook,
  knownTitles,
  unavailableIds,
  type LibraryFilter,
} from '../stores/app';
import { isEbook } from '../../core/types';
import { filterSeries } from '../libraryView';
import { homeShelves } from '../homeShelves';
import { APP_NAME } from '../constants';
import Hero from '../components/Hero.svelte';
import CoverGrid from '../components/CoverGrid.svelte';
import HomeShelf from '../components/HomeShelf.svelte';
import PullToRefresh from '../components/PullToRefresh.svelte';
import Icon from '../icons/Icon.svelte';

// Home / Library / Finished screens (mockup §2). Plan 1.2 Task 10 (L9): Home
// is the hero plus shelves (plan 7; the library when nothing has been played);
// Library is the full grid with filters and no hero. `finished` pins the
// filter, and `asked` is the one in the address.
let { mode = 'home', asked = undefined }: { mode?: 'home' | 'library' | 'finished'; asked?: LibraryFilter } = $props();

const FILTERS: Array<{ id: LibraryFilter; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'audiobooks', label: 'Audiobooks' },
  { id: 'ebooks', label: 'Ebooks' },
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

// Home and Library are one component that stays: what was chosen before is not what the address asks for now.
$effect.pre(() => {
  if (!asked) return;
  filterOverride = null;
  query = '';
});

/** Plan 4.1 Task 6: with one kind of book there is nothing to choose, and a choice made before counts as All. */
const bothKinds = $derived.by(() => {
  const books = Object.values($shownLibrary.books);
  return books.some(isEbook) && !books.every(isEbook);
});
const isOffered = (id: LibraryFilter): boolean =>
  id === 'audiobooks' || id === 'ebooks' ? bothKinds : id !== 'downloaded' || $platformHas.downloads;
const chosen = $derived<LibraryFilter>(filterOverride ?? (mode === 'finished' ? 'finished' : (asked ?? 'all')));
const filter = $derived<LibraryFilter>(isOffered(chosen) ? chosen : 'all');
const libState = $derived({
  library: $shownLibrary,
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
const unavailable = $derived($library.rootId ? unavailableIds({ ...libState, library: $library }).filter((id) => !$hiddenBooks.has(id)) : []);
/** Of the day Bard came to this screen: books don't change places while it shows. */
const today = new Date().toDateString();
const played = $derived(isHome && Object.keys($progressByBook).some((id) => $shownLibrary.books[id] && !isReset($progressByBook[id])));
const shelves = $derived(played ? homeShelves(libState, cont?.id, today, $library) : []);
const seriesIds = $derived(filter === 'series' ? filterSeries(libState, query) : undefined);
const isOffline = $derived(offline || $libraryStatus === 'offline');
const busy = $derived(refreshing || $libraryStatus === 'refreshing');
const hasBooks = $derived(Object.keys($library.books).length > 0);
/** Plan 4.1 Task 7: how many library folders can't be read. Offline has a message of its own. */
const unread = $derived(isOffline ? 0 : Object.keys($folderProblems).length);
/** M7: a scanned folder with no books at all (not a filter with no match). */
const emptyLibrary = $derived(
  $hasLibraryFolder && !hasBooks && !isOffline && $libraryStatus !== 'error' && $libraryStatus !== 'refreshing',
);
const nothingMatches = $derived(
  (hasBooks || isOffline) && (seriesIds ? seriesIds.length === 0 : visible.length === 0) && unavailable.length === 0,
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

// ------------------------------------------------------------------ refresh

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
  if (!window.confirm(`Forget your place in “${title}”? It is deleted on all your devices.`)) return;
  const ctx = getAppContext();
  if (!ctx) return;
  forgetError = '';
  try {
    await ctx.services.forget(id);
  } catch (err) {
    forgetError =
      err instanceof Error && ['ForgetOfflineError', 'PlaceAwayError'].includes(err.name)
        ? err.message
        : "Couldn't forget this book. Try again.";
  }
}
</script>

<main class="library-screen">
  <PullToRefresh onRefresh={refresh} {busy}>
    {#if isOffline}
      <p class="notice" role="status">You're offline — showing your cached library.</p>
    {:else if $libraryStatus === 'error'}
      <div class="banner" role="alert">
        Couldn't reach Google Drive.
        <button class="primary" onclick={refresh} disabled={refreshing}>Retry</button>
      </div>
    {/if}
    {#if unread > 0}
      <p class="notice" role="status">
        Bard can't read {unread > 1 ? `${unread} of your library folders` : $libraryFolders.length > 1 ? 'one of your library folders' : 'your library folder'}.
        <a href="#/settings/folders">See library folders</a>
      </p>
    {/if}
    {#if busy}
      <!-- Plan 1.2 Task 8: out of the flow, so the refresh finishing never shifts the page. -->
      <p class="refresh-pill" role="status">Refreshing…</p>
    {/if}

    {#if showHero && cont}
      <Hero book={cont} entry={contEntry} record={contRecord} />
    {/if}

    {#if !$hasLibraryFolder}
      <p class="notice">
        Your library is empty. <a href="#/setup/folder">Choose a library folder</a> in Setup.
      </p>
    {:else if unread > 0 && !hasBooks}
      <button class="primary" onclick={refresh} disabled={refreshing}>Scan again</button>
    {:else if emptyLibrary}
      <section class="welcome" aria-label="Welcome">
        <h2>Welcome</h2>
        <p>
          No tales found in <strong>{$libraryFolders.length > 1 ? 'your library folders' : ($library.rootName ?? 'your library folder')}</strong> yet. {APP_NAME} looks for
          .m4b, .m4a, .mp3 and .epub files, one book per file or per folder, with series as folders of books.
        </p>
        <div class="welcome-actions">
          <a class="button" href="#/settings/folders">Library folders</a>
          <button class="primary" onclick={refresh} disabled={refreshing}>Scan again</button>
        </div>
      </section>
    {:else if played}
      {#each shelves as shelf (shelf.id)}<HomeShelf {shelf} />{/each}
      <p class="notice"><a href="#/library">All books <Icon name="chevron-right" size={14} /></a></p>
    {:else}
      <div class="search-row">
        <label class="visually-hidden" for="library-search">Search books</label>
        <input id="library-search" class="search" type="search" placeholder="Search title, author, series" bind:value={query} />
        <button class="chip refresh" onclick={refresh} disabled={refreshing} aria-label="Refresh library"><Icon name="refresh" size={18} /></button>
      </div>
      <div class="chips">
        {#each FILTERS.filter((f) => isOffered(f.id)) as f (f.id)}
          <button
            class={['chip', filter === f.id ? 'active' : '']}
            aria-pressed={filter === f.id}
            onclick={() => (filterOverride = f.id)}
          >{f.label}</button>
        {/each}
      </div>

      {#if nothingMatches}
        <p class="notice">
          {#if hasBooks && Object.keys($shownLibrary.books).length === 0}
            All your books are hidden. <a href="#/settings/hidden">Hidden books</a> in Settings brings them back.
          {:else}{isOffline ? 'No cached books yet — connect and pull down to refresh.' : 'No books match. Try a different filter or search.'}{/if}
        </p>
      {/if}

      {#if seriesIds}
        <CoverGrid {seriesIds} />
      {:else}
        <CoverGrid books={visible} shape={filter === 'ebooks' ? 'tall' : 'own'} grouped={filter === 'all' && query.trim() === ''} />
      {/if}
    {/if}

    {#if unavailable.length > 0}
      <h2 class="unavailable-head">Unavailable</h2>
      {#if forgetError}<p class="forget-error" role="alert">{forgetError}</p>{/if}
      <p class="notice">These books have a saved place but aren't in your library folders now. Their places are kept.</p>
      <ul class="unavailable">
        {#each unavailable as id (id)}
          <li
            oncontextmenu={(e) => {
              e.preventDefault();
              void forget(id);
            }}
            ontouchstart={() => onHoldStart(id)}
            ontouchmove={onHoldEnd}
            ontouchend={onHoldEnd}
            ontouchcancel={onHoldEnd}
          >
            <span class="unavailable-id">{$knownTitles[id]?.title ?? 'Unknown book'}</span>
            <button class="forget" onclick={() => void forget(id)}>Forget</button>
          </li>
        {/each}
      </ul>
    {/if}
  </PullToRefresh>
</main>
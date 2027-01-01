<script lang="ts">
import { onMount } from 'svelte';
import {
  authState,
  continueBook,
  downloadedIds,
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
  countedProgress,
  progressByBook,
  triedBooks,
  knownTitles,
  unavailableIds,
  upNextBooks,
} from '../stores/app';
import {
  chosenBooks,
  chosenSeries,
  EVERYTHING,
  isFiltered,
  LIBRARY_ORDER,
  offered,
  SORTS,
  TAG_GROUPS,
  toggleTag,
  type ChoiceState,
  type LibraryChoice,
  type ReadingStatus,
} from '../libraryChoice';
import { canSearchInside, searchInside } from '../finder.svelte';
import { libraryChoice, librarySearch, librarySort } from '../stores/libraryChoice';
import { isWide, searchOpen } from '../stores/layout';
import { bookTags } from '../stores/bookTags';
import { booksOnTrial, homeShelves } from '../homeShelves';
import { APP_NAME } from '../constants';
import Hero from '../components/Hero.svelte';
import CoverGrid from '../components/CoverGrid.svelte';
import HomeShelf from '../components/HomeShelf.svelte';
import PullToRefresh from '../components/PullToRefresh.svelte';
import LibraryHead from '../components/LibraryHead.svelte';
import LibrarySheet from '../components/LibrarySheet.svelte';
import Icon from '../icons/Icon.svelte';
import { addOpen } from '../addBooks';

// Home / Library / Finished screens (mockup §2). Plan 1.2 Task 10 (L9): Home
// is the hero plus shelves (plan 7; the library when nothing has been played);
// Library is the full grid with filters and no hero. `finished` begins with
// that filter, and `asked` is the one in the address.
let { mode = 'home', asked = undefined }: { mode?: 'home' | 'library' | 'finished'; asked?: ReadingStatus } = $props();

const KINDS = { audiobooks: 'Audiobooks', ebooks: 'Ebooks', narrated: 'Ebooks with narration' };
const STATUSES: Record<ReadingStatus, string> = {
  notStarted: 'Not started',
  inProgress: 'In progress',
  finished: 'Finished',
  want: 'Want to read',
  paused: 'Paused',
  stopped: 'Did not finish',
};

let offline = $state(typeof navigator !== 'undefined' && !navigator.onLine);
let refreshing = $state(false);

let sheetOpen = $state(false);
/** Takes the focus from a button that goes when it is pressed. */
let filterButton = $state<HTMLElement | null>(null);
const linked = $derived(mode === 'finished' ? 'finished' : asked);
/** Null: the Library's own choice, which stays. A link that asks for some books begins anew each time. */
let ofLink = $state<LibraryChoice | null>(null);
$effect.pre(() => {
  const status = linked;
  ofLink = status ? { ...EVERYTHING, status } : null;
  if (status) librarySearch.set('');
});
// Home and Library are one component that stays: what was open there isn't here.
$effect.pre(() => {
  void mode;
  sheetOpen = false;
});
const chosen = $derived(ofLink ?? $libraryChoice);
function choose(c: LibraryChoice): void {
  if (ofLink) ofLink = c;
  else libraryChoice.set(c);
}

const tags = bookTags();
const libState = $derived({
  library: $shownLibrary,
  index: $indexEntries,
  progress: $countedProgress,
  downloaded: $downloadedIds,
  tags: $tags,
} satisfies ChoiceState);
const offers = $derived(offered(libState, chosen));
/** On a phone the series have a tab of their own, right above. */
const seriesApart = $derived(mode !== 'home' && !$isWide);
/** What there is no button for doesn't count: with one kind of book there is nothing to choose. */
const choice = $derived<LibraryChoice>({
  ...chosen,
  kind: chosen.kind && offers.kinds.includes(chosen.kind) ? chosen.kind : null,
  downloaded: chosen.downloaded && $platformHas.downloads,
  series: chosen.series && !seriesApart,
});
const filtered = $derived(isFiltered(choice));
const isHome = $derived(mode === 'home');
const showHero = $derived(isHome);
const cont = $derived(showHero ? continueBook(libState) : undefined);
const contEntry = $derived(cont ? $indexEntries[cont.id] : undefined);
const contRecord = $derived(cont ? $progressByBook[cont.id] : undefined);
const visible = $derived(chosenBooks(libState, choice, $librarySearch, $librarySort));
const unavailable = $derived($library.rootId ? unavailableIds({ ...libState, library: $library, progress: $progressByBook }).filter((id) => !$hiddenBooks.has(id)) : []);
/** Of the day Bard came to this screen: books don't change places while it shows. */
const today = new Date().toDateString();
/** Only tried so far, the last one first. */
const trying = $derived(isHome ? booksOnTrial($shownLibrary, $progressByBook, $triedBooks) : []);
/** There is something for its shelves. */
const played = $derived(isHome && ($upNextBooks.length > 0 || trying.length > 0 || Object.keys($progressByBook).some((id) => $shownLibrary.books[id] && !isReset($progressByBook[id]))));
const shelves = $derived(played ? homeShelves(libState, cont?.id, today, $library, $upNextBooks, trying) : []);
const seriesIds = $derived(choice.series ? chosenSeries(libState, choice, $librarySearch) : undefined);
const counted = (n: number, what: string): string => `${n} ${what}`;
const result = $derived(seriesIds ? counted(seriesIds.length, 'series') : counted(visible.length, visible.length === 1 ? 'book' : 'books'));
const sortName = $derived.by(() => {
  const s = SORTS.find(({ by }) => by === $librarySort.by);
  return choice.series || !s?.ways ? '' : `${s.name}, ${s.ways[$librarySort.turned ? 1 : 0]}`;
});
/** Chosen in the sheet, where no button of the row shows it. */
const picked = $derived.by(() => {
  const out: Array<{ key: string; label: string; without: LibraryChoice }> = [];
  if (choice.kind === 'narrated') out.push({ key: 'kind', label: KINDS.narrated, without: { ...choice, kind: null } });
  if (choice.status === 'want' || choice.status === 'paused' || choice.status === 'stopped') out.push({ key: 'status', label: STATUSES[choice.status], without: { ...choice, status: null } });
  for (const group of TAG_GROUPS) for (const tag of choice[group]) out.push({ key: `${group} ${tag}`, label: tag, without: toggleTag(choice, group, tag) });
  return out;
});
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
  (hasBooks || isOffline) && (seriesIds ? seriesIds.length === 0 : visible.length === 0) && (mode !== 'library' || unavailable.length === 0),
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
    librarySearch.set('');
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

{#snippet chip(label: string, on: boolean, act: () => void)}
  <button class={['chip', on ? 'active' : '']} aria-pressed={on} onclick={act}>{label}</button>
{/snippet}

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
      <p class={['refresh-pill', (played || !isHome) && !$isWide && 'beside']} role="status">Refreshing…</p>
    {/if}

    {#if played && !$isWide}
      <!-- A wide window has it in the menu, and the rest of the Library its own field. -->
      <button class="home-search" aria-label="Search" aria-haspopup="dialog" onclick={() => searchOpen.set(true)}><Icon name="search" size={20} /></button>
    {/if}

    {#if showHero && cont}
      <!-- On a very wide window the first shelf stands beside it. -->
      <div class={{ 'home-top': played && shelves.length > 0 }}>
        <Hero book={cont} entry={contEntry} record={contRecord} />
        {#if played && shelves[0]}<HomeShelf shelf={shelves[0]} />{/if}
      </div>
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
          <button onclick={refresh} disabled={refreshing}>Scan again</button>
          <button class="primary" aria-haspopup="dialog" onclick={() => addOpen.set(true)}>Add books</button>
        </div>
      </section>
    {:else if played}
      {#each cont ? shelves.slice(1) : shelves as shelf (shelf.id)}<HomeShelf {shelf} />{/each}
      <p class="notice home-links"><a href="#/what-next">What next? <Icon name="chevron-right" size={14} /></a>{#if $upNextBooks.length === 0}<a href="#/up-next">Up next <Icon name="chevron-right" size={14} /></a>{/if}<a href="#/library">All books <Icon name="chevron-right" size={14} /></a></p>
    {:else}
      {#if !isHome}<LibraryHead current="books" title={mode === 'finished' ? 'Finished' : 'Library'} />{/if}
      <div class="search-row">
        <label class="visually-hidden" for="library-search">Search books</label>
        <input id="library-search" class="search" type="search" placeholder="Search title, author, series" bind:value={$librarySearch} />
        <button class="chip" bind:this={filterButton} onclick={() => (sheetOpen = true)} aria-haspopup="dialog" aria-label="Sort and filter"><Icon name="sliders" size={18} /></button>
        <button class="chip refresh" onclick={refresh} disabled={refreshing} aria-label="Refresh library"><Icon name="refresh" size={18} /></button>
      </div>
      <div class="chips">
        {@render chip('All', !filtered && !choice.series, () => choose(EVERYTHING))}
        {#each ['audiobooks', 'ebooks'] as const as kind (kind)}
          {#if offers.kinds.includes(kind)}{@render chip(KINDS[kind], choice.kind === kind, () => choose({ ...choice, kind: choice.kind === kind ? null : kind }))}{/if}
        {/each}
        {#each ['notStarted', 'inProgress', 'finished'] as const as status (status)}
          {@render chip(STATUSES[status], choice.status === status, () => choose({ ...choice, status: choice.status === status ? null : status }))}
        {/each}
        {#if $platformHas.downloads}{@render chip('Downloaded', choice.downloaded, () => choose({ ...choice, downloaded: !choice.downloaded }))}{/if}
        {#if !seriesApart}{@render chip('Series', choice.series, () => choose({ ...choice, series: !choice.series }))}{/if}
      </div>
      {#if canSearchInside($librarySearch)}
        <button class="chip inside-too" onclick={() => searchInside($librarySearch)}><Icon name="search" size={16} /><span>Search inside your books for “{$librarySearch.trim()}”</span></button>
      {/if}
      {#if filtered || sortName}
        <div class="library-chosen">
          <span role="status">{[result, sortName].filter(Boolean).join(' · ')}</span>
          {#each picked as p (p.key)}
            <button class="pick" aria-label={`Remove ${p.label}`} onclick={() => (choose(p.without), filterButton?.focus())}>{p.label} <Icon name="close" size={12} /></button>
          {/each}
        </div>
      {/if}
      <LibrarySheet
        open={sheetOpen}
        {libState}
        {choice}
        sort={$librarySort}
        kinds={offers.kinds.map((id) => ({ id, label: KINDS[id] }))}
        statuses={offers.statuses.map((id) => ({ id, label: STATUSES[id] }))}
        downloads={$platformHas.downloads}
        {result}
        onChoice={choose}
        onSort={(s) => librarySort.set(s)}
        onReset={() => {
          // A link's page begins with what it asks for, and the order is the Library's.
          choose(linked ? { ...EVERYTHING, status: linked } : EVERYTHING);
          if (!linked) librarySort.set(LIBRARY_ORDER);
        }}
        onClose={() => (sheetOpen = false)}
      />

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
        <CoverGrid books={visible} shape={choice.kind === 'ebooks' || choice.kind === 'narrated' ? 'tall' : 'own'} grouped={!filtered && $librarySort.by === 'library' && $librarySearch.trim() === ''} />
      {/if}
    {/if}

    {#if mode === 'library' && unavailable.length > 0}
      <h2 class="section-head unavailable-head">Unavailable</h2>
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
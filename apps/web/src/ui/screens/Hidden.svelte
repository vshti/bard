<script lang="ts">
  /** Settings › Hidden books: what was put away, the way back, and a list to put several away at once. */
  import { onMount, tick } from 'svelte';
  import { detailsOf, downloadedIds, getAppContext, hiddenBooks, indexEntries, justHidden, knownTitles, library, progressByBook, shownLibrary } from '../stores/app';
  import { isEbook, type Book } from '../../core/types';
  import { naturalCompare } from '../../core/library/naturalSort';
  import { dropLeftStep, historyStep } from '../historyStep';
  import { filterBooks } from '../libraryView';
  import { openLayer } from '../openLayers';
  import { goBack } from '../stores/layout';
  import CoverArt from '../components/CoverArt.svelte';
  import Icon from '../icons/Icon.svelte';

  let choosing = $state(false);
  let query = $state('');
  let chosen = $state<string[]>([]);
  let busy = $state(false);
  let error = $state('');
  let said = $state('');
  let heading = $state<HTMLElement>();

  /** Author and series: "Book 1" alone doesn't say which. */
  const about = (id: string): string => {
    const seriesId = $library.books[id]?.seriesId;
    const author = $indexEntries[id]?.meta.author ?? $knownTitles[id]?.author;
    return [author, seriesId ? $library.series[seriesId]?.title : undefined].filter(Boolean).join(' · ');
  };
  /** Also one that is in no library folder now, if it has a place: else nothing could be done about it. */
  const rows = $derived(
    [...$hiddenBooks]
      .filter((id) => $library.books[id] || $progressByBook[id])
      .map((id) => ({
        id,
        book: $library.books[id] as Book | undefined,
        title: $library.books[id]?.title ?? $knownTitles[id]?.title ?? 'Unknown book',
        about: about(id),
      }))
      .sort((a, b) => naturalCompare(a.title, b.title)),
  );
  const toChoose = $derived(
    choosing ? filterBooks({ library: $shownLibrary, index: $indexEntries, progress: $progressByBook, downloaded: $downloadedIds }, 'all', query) : [],
  );
  /** Another device may have hidden one meanwhile. */
  const picked = $derived(chosen.filter((id) => $shownLibrary.books[id]));

  async function show(on: boolean): Promise<void> {
    choosing = on;
    if (on) justHidden.set(null); // its bar would lie on the button here
    query = '';
    chosen = [];
    error = '';
    await tick();
    window.scrollTo(0, 0);
    heading?.focus({ preventScroll: true });
  }
  const stop = (): void => void show(false);
  // Like a page of its own: Back, also Android's, leads to the list.
  onMount(() => dropLeftStep('hidingBooks'));
  $effect(() => {
    if (!choosing) return;
    const leave = historyStep('hidingBooks', stop);
    const close = openLayer(stop);
    return () => {
      close();
      leave();
    };
  });

  async function set(ids: string[], hidden: boolean): Promise<boolean> {
    if (busy) return false;
    busy = true;
    error = '';
    try {
      await getAppContext()?.services.setHidden(ids, hidden);
      return true;
    } catch {
      error = "Bard couldn't store that on this device. Try again.";
      return false;
    } finally {
      busy = false;
    }
  }
  async function bringBack(id: string, title: string): Promise<void> {
    if (!(await set([id], false))) return;
    said = `${title} is back in Bard`;
    await tick();
    heading?.focus({ preventScroll: true }); // its button went with it
  }
  async function hide(): Promise<void> {
    if (await set($state.snapshot(picked), true)) await show(false);
  }
</script>

<main class="hidden-screen">
  <button class="back" onclick={() => (choosing ? stop() : goBack('#/settings'))}><Icon name="chevron-left" size={16} /> Back</button>
  <h1 bind:this={heading} tabindex="-1">{choosing ? 'Choose books to hide' : 'Hidden books'}</h1>
  <p class="visually-hidden" role="status">{said}</p>
  {#if error}<p class="notice error" role="alert">{error}</p>{/if}

  {#if choosing}
    <label class="visually-hidden" for="hide-search">Search books</label>
    <input id="hide-search" class="search" type="search" placeholder="Search title, author, series" bind:value={query} />
    <ul class="series-rows">
      {#each toChoose as book (book.id)}
        <li>
          <label class="series-row">
            <!-- Not `bind:group`: that forgets what a search has taken off the screen. -->
            <input
              type="checkbox"
              checked={chosen.includes(book.id)}
              onchange={(e) => (chosen = e.currentTarget.checked ? [...chosen, book.id] : chosen.filter((id) => id !== book.id))}
            />
            <CoverArt bookId={book.id} title={book.title} ebook={isEbook(book)} class="row-cover" />
            <span class="row-text">{book.title}{#if about(book.id)}<small>{about(book.id)}</small>{/if}</span>
          </label>
        </li>
      {:else}
        <li class="notice">No books match.</li>
      {/each}
    </ul>
    <div class="hide-bar">
      <button class="primary" disabled={picked.length === 0 || busy} onclick={() => void hide()}>
        {picked.length === 0 ? 'Hide' : `Hide ${picked.length} ${picked.length === 1 ? 'book' : 'books'}`}
      </button>
    </div>
  {:else}
    <p class="dim">Hidden books don't show in Home, Library, Series, search or suggestions, on any of your devices. Their files stay in Google Drive, and Bard keeps your place, bookmarks and edits.</p>
    {#if rows.length === 0}<p class="notice">No books are hidden.</p>{/if}
    <ul class="series-rows">
      {#each rows as { id, book, title, about } (id)}
        <li class="series-row">
          {#if book}
            <button class="to-details" aria-label={`Details of ${title}`} onclick={() => detailsOf.set(id)}>
              <CoverArt bookId={id} {title} ebook={isEbook(book)} class="row-cover" />
              <span class="row-text">{title}{#if about}<small>{about}</small>{/if}</span>
            </button>
          {:else}
            <span class="row-text">{title}<small>Not in your library folders now</small></span>
          {/if}
          <button class="bring-back" disabled={busy} aria-label={`Bring back ${title}`} onclick={() => void bringBack(id, title)}>Bring back</button>
        </li>
      {/each}
    </ul>
    {#if Object.keys($shownLibrary.books).length > 0}
      <button class="choose" onclick={() => void show(true)}><Icon name="eye-off" size={18} /> Choose books to hide</button>
    {/if}
  {/if}
</main>

<style>
  .hidden-screen {
    max-width: 640px;
  }
  .back {
    margin-left: -12px;
    background: none;
  }
  h1 {
    margin: 0 0 8px;
  }
  h1:focus {
    outline: none;
    box-shadow: none;
  }
  .dim {
    margin: 0 0 16px;
    font-size: 15px;
    line-height: 1.5;
    color: var(--text-dim);
  }
  .search {
    width: 100%;
    max-width: none;
    margin-bottom: 12px;
  }
  label.series-row {
    cursor: pointer;
  }
  label input {
    flex: none;
    width: 20px;
    height: 20px;
    accent-color: var(--accent);
  }
  .row-text {
    overflow-wrap: anywhere;
  }
  small {
    display: block;
    font-size: 13px;
    color: var(--text-dim);
  }
  .to-details {
    flex: 1;
    min-width: 0;
    min-height: 44px;
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 0;
    background: none;
    color: inherit;
    font: inherit;
    text-align: left;
  }
  .bring-back {
    flex: none;
    min-height: 44px;
  }
  .choose {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    min-height: 44px;
    margin-top: 16px;
  }
  /* In reach however long the list is, above the bars of the app. */
  .hide-bar {
    position: sticky;
    bottom: calc(env(safe-area-inset-bottom, 0px) + 140px);
    display: flex;
    justify-content: center;
    margin-top: 16px;
    pointer-events: none;
  }
  .hide-bar button {
    min-width: 200px;
    min-height: 48px;
    border-radius: 24px;
    pointer-events: auto;
  }
  .hide-bar button:disabled {
    opacity: 1;
    background: var(--surface-solid);
    color: var(--text-dim);
  }
</style>

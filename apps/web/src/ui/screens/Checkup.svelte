<script lang="ts">
  /** Settings › Library check-up: what isn't right in the library, and the way to put it right. */
  import { onMount, tick } from 'svelte';
  import { readable } from 'svelte/store';
  import { numbersText, type Hole, type Problems } from '../../core/library/checkup';
  import { needsReading } from '../../core/library/index';
  import { isEbook, type Book } from '../../core/types';
  import { lengthText } from '../bookFacts';
  import { findPath } from '../drivePath';
  import { whyOf } from '../hardcoverText';
  import Icon from '../icons/Icon.svelte';
  import { formatBytes } from '../libraryView';
  import { editingBookId, getAppContext, indexEntries, showDetails, shownLibrary } from '../stores/app';
  import { countOf, watchProblems } from '../stores/checkup';
  import { goBack } from '../stores/layout';
  import CoverArt from '../components/CoverArt.svelte';

  const ctx = getAppContext();
  const problems = watchProblems(ctx);
  const account = ctx?.hardcover?.account ?? readable(null);

  let asking = $state(false);
  let failed = $state('');
  async function ask(anew: boolean): Promise<void> {
    if (asking) return;
    asking = true;
    failed = '';
    await ctx?.seriesBooks?.learn(undefined, anew).catch((e: unknown) => (failed = whyOf(e)));
    asking = false;
  }
  let hasAsked = false;
  $effect(() => {
    if (!$account || hasAsked) return;
    hasAsked = true;
    void ask(false);
  });

  let fine = $state(false);
  let error = $state('');
  let said = $state('');
  let heading = $state<HTMLElement>();
  const shown = $derived(fine ? $problems.settled : $problems.open);
  const settledCount = $derived(countOf($problems.settled));
  const books = $derived(Object.values($shownLibrary.books));
  const unread = $derived(books.filter((b) => !$indexEntries[b.id] || needsReading($indexEntries[b.id]!)).length);
  onMount(() => window.scrollTo(0, 0));

  async function settle(key: string, name: string): Promise<void> {
    error = '';
    const isFine = !fine;
    try {
      await ctx?.settled.change(key, isFine);
    } catch {
      error = "Bard couldn't store that on this device. Try again.";
      return;
    }
    void ctx?.syncEdits();
    said = isFine ? `${name} is ignored from now on` : `${name} is on the list again`;
    if (fine && countOf($problems.settled) === 0) fine = false;
    await tick();
    heading?.focus({ preventScroll: true }); // its button went with it
  }

  const about = (book: Book): string => {
    const files = book.epub ? [book.epub] : book.parts;
    const size = files.reduce((sum, f) => sum + f.size, 0);
    const entry = $indexEntries[book.id];
    return [entry?.meta.author, isEbook(book) ? 'Ebook' : lengthText(entry), files.length > 1 && `${files.length} files`, size > 0 && formatBytes(size)].filter(Boolean).join(' · ');
  };
  /** Copies look the same: where each is in Drive tells them apart. */
  let paths = $state.raw<Record<string, string>>({});
  $effect(() => {
    const ids = shown.doubles.flatMap((d) => d.books.map((b) => b.id));
    void Promise.all(ids.map(async (id) => [id, await findPath(id)] as const)).then((found) => (paths = Object.fromEntries(found)));
  });
  function holesText(holes: Hole[]): string {
    const numbers = numbersText(holes.map((h) => h.number));
    const titles = holes.flatMap((h) => (h.title ? [h.title] : []));
    const named = titles.length > 0 && titles.length <= 3 ? `: ${titles.join(', ')}` : '';
    return `${holes.length === 1 ? 'Book' : 'Books'} ${numbers} ${holes.length === 1 ? 'is' : 'are'} missing${named}`;
  }
</script>

{#snippet ignore(key: string, name: string)}
  <button class="ignore" aria-label={fine ? `Look at ${name} again` : `Ignore ${name}`} onclick={() => void settle(key, name)}>{fine ? 'Bring back' : 'Ignore'}</button>
{/snippet}
{#snippet names(book: Book, text: string, where = '')}
  <CoverArt bookId={book.id} title={book.title} ebook={isEbook(book)} class="row-cover" />
  <span class="row-text">{book.title}{#if text}<small>{text}</small>{/if}{#if where}<small>{where}</small>{/if}</span>
{/snippet}

{#snippet lists(p: Problems)}
  {#if p.broken.length > 0}
    <section>
      <h2 class="section-head">May not play</h2>
      <ul class="series-rows">
        {#each p.broken as { key, book, why } (key)}
          <li class="series-row">
            <button class="look" onclick={() => showDetails(book.id)}>{@render names(book, why)}</button>
            {@render ignore(key, book.title)}
          </li>
        {/each}
      </ul>
    </section>
  {/if}
  {#if p.doubles.length > 0}
    <section>
      <h2 class="section-head">There more than once</h2>
      <p class="dim">To remove a copy, delete it in Google Drive, or hide it in Bard.</p>
      <ul class="series-rows">
        {#each p.doubles as { key, books } (key)}
          <li class="series-row">
            <div class="copies">
              {#each books as book (book.id)}<button class="look" onclick={() => showDetails(book.id)}>{@render names(book, about(book), paths[book.id])}</button>{/each}
            </div>
            {@render ignore(key, books[0]!.title)}
          </li>
        {/each}
      </ul>
    </section>
  {/if}
  {#if p.holes.length > 0}
    <section>
      <h2 class="section-head">Gaps in a series</h2>
      <ul class="series-rows">
        {#each p.holes as { key, series, holes } (key)}
          <li class="series-row">
            <a class="look" href={`#/series/${series.id}`}><span class="row-text">{series.title}<small>{holesText(holes)}</small></span></a>
            {@render ignore(key, series.title)}
          </li>
        {/each}
      </ul>
    </section>
  {/if}
  {#if p.coverless.length > 0}
    <section>
      <h2 class="section-head">Without a cover</h2>
      <p class="dim">Choose a book to give it one.</p>
      <ul class="series-rows">
        {#each p.coverless as { key, book } (key)}
          <li class="series-row">
            <button class="look" aria-label={`Add a cover to ${book.title}`} onclick={() => editingBookId.set(book.id)}>{@render names(book, $indexEntries[book.id]?.meta.author ?? '')}</button>
            {@render ignore(key, book.title)}
          </li>
        {/each}
      </ul>
    </section>
  {/if}
{/snippet}

<main class="checkup-screen">
  <button class="back" onclick={() => (fine ? (fine = false) : goBack('#/settings'))}><Icon name="chevron-left" size={16} /> Back</button>
  <h1 bind:this={heading} tabindex="-1">{fine ? 'Ignored' : 'Library check-up'}</h1>
  <p class="visually-hidden" role="status">{said}</p>
  {#if error}<p class="notice error" role="alert">{error}</p>{/if}

  {#if !fine}
    <p class="dim">Bard only looks here. It never changes your files.</p>
    {#if unread > 0}<p class="dim">{unread === 1 ? "One book hasn't been read yet, so it may be missing here." : `${unread} books haven't been read yet, so they may be missing here.`}</p>{/if}
    {#if $account}
      <div class="asking" role="status">
        {#if asking}<span>Asking Hardcover about your series…</span>
        {:else if failed}<span>{failed}</span><button onclick={() => void ask(true)}>Try again</button>{/if}
      </div>
    {:else}
      <p class="dim">Gaps go by the numbers in your library. Connect Hardcover in Settings to go by the real list of books.</p>
    {/if}
    {#if countOf(shown) === 0}<p class="notice">Nothing to put right.</p>{/if}
  {/if}
  <div class="lists">{@render lists(shown)}</div>
  {#if !fine && settledCount > 0}
    <button class="ignored" onclick={() => { fine = true; window.scrollTo(0, 0); }}>Show ignored ({settledCount})</button>
  {/if}
</main>

<style>
  .checkup-screen > :global(*) {
    max-width: 640px;
  }
  .checkup-screen > .lists {
    max-width: 1320px;
    columns: 2 480px;
    column-gap: 40px;
  }
  .series-row {
    break-inside: avoid;
  }
  h1 {
    margin: 0 0 8px;
  }
  h1:focus {
    outline: none;
    box-shadow: none;
  }
  section {
    padding-top: 26px;
  }
  h2 {
    margin: 0 0 10px;
  }
  .dim,
  .asking {
    margin: 0 0 12px;
    font-size: 15px;
    line-height: 1.5;
    color: var(--text-dim);
  }
  .asking {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 12px;
  }
  .row-text {
    overflow-wrap: anywhere;
  }
  small {
    display: block;
    font-size: 13px;
    color: var(--text-dim);
  }
  .copies {
    flex: 1;
    display: grid;
    gap: 8px;
    min-width: 0;
  }
  .look {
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
    text-decoration: none;
  }
  .ignore {
    flex: none;
    min-height: 44px;
  }
  .ignored {
    min-height: 44px;
    margin-top: 24px;
  }
</style>

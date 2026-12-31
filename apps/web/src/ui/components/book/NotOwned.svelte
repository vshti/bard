<script lang="ts">
  /** Under the books of a series: those that aren't in the library, and those that are still to come, by Hardcover. */
  import { untrack } from 'svelte';
  import { readable } from 'svelte/store';
  import type { Account, Link } from '../../../app/hardcover';
  import { matchIn, type KnownSeries, type SeriesBook } from '../../../app/seriesBooks';
  import { notOwned } from '../../../core/library/checkup';
  import { comesText, dayText } from '../../hardcoverText';
  import Icon from '../../icons/Icon.svelte';
  import { getAppContext, indexEntries, library, type Series } from '../../stores/app';
  import CoverArt from '../CoverArt.svelte';

  let { series }: { series: Series } = $props();

  const ctx = getAppContext();
  const { links, account } = ctx?.hardcover ?? { links: readable<Record<string, Link>>({}), account: readable<Account | null>(null) };
  const known = ctx?.seriesBooks?.known ?? readable<Record<string, KnownSeries>>({});

  const matches = $derived(series.bookIds.map((id) => matchIn($links[id])).filter((id) => id !== undefined).join());
  $effect(() => {
    const { id } = series;
    // What was learned before stays when Hardcover doesn't answer.
    if ($account && matches) untrack(() => void ctx?.seriesBooks?.learn([id]).catch(() => {}));
  });

  const there = $derived(matches ? $known[series.id]?.there : undefined);
  const books = $derived(
    there
      ? notOwned({ library: $library, index: $indexEntries, matchOf: (id) => matchIn($links[id]) }, $library.series[series.id] ?? series, there, dayText())
      : { missing: [], coming: [] },
  );

  const FEW = 6;
  let all = $state(false);
  const missing = $derived(all || books.missing.length <= FEW + 1 ? books.missing : books.missing.slice(0, FEW));
</script>

{#snippet row(book: SeriesBook, text: string)}
  <li class="stop not-owned">
    <span class="stop-number" aria-hidden="true">{book.at ?? ''}</span>
    <svelte:element
      this={book.slug ? 'a' : 'div'}
      class="stop-open"
      href={book.slug ? `https://hardcover.app/books/${book.slug}` : undefined}
      target={book.slug ? '_blank' : undefined}
      rel={book.slug ? 'noopener noreferrer' : undefined}
      aria-label={book.slug ? [book.at !== undefined && `Book ${book.at}`, book.title, text, 'opens Hardcover'].filter(Boolean).join(', ') : undefined}
    >
      <CoverArt bookId={`hardcover-${book.id}`} title={book.title} ebook picture={book.imageUrl ? { url: book.imageUrl, look: null } : null} class="stop-cover" />
      <span class="stop-text"><b>{book.title}</b>{#if text}<span>{text}</span>{/if}</span>
      {#if book.slug}<Icon name="open" size={16} />{/if}
    </svelte:element>
  </li>
{/snippet}

{#if there}
  {#if books.coming.length > 0}
    <section class="series-more-books">
      <h2 class="section-head">Coming</h2>
      <ul class="stops">{#each books.coming as book (book.id)}{@render row(book, comesText(book))}{/each}</ul>
    </section>
  {/if}
  <section class="series-more-books">
    {#if books.missing.length > 0}
      <h2 class="section-head">Not in your library</h2>
      <ul class="stops">{#each missing as book (book.id)}{@render row(book, String(book.date?.slice(0, 4) ?? book.year ?? ''))}{/each}</ul>
      {#if missing.length < books.missing.length}<button class="show-all" onclick={() => (all = true)}>Show all {books.missing.length}</button>{/if}
    {:else}
      <p>{there.isComplete && books.coming.length === 0 ? 'You have every book of this series.' : 'You have every book that is out.'}</p>
    {/if}
    <p>From Hardcover: {#if there.slug}<a href={`https://hardcover.app/series/${there.slug}`} target="_blank" rel="noopener noreferrer">{there.name}</a>{:else}{there.name}{/if}</p>
  </section>
{:else if $account && !matches && series.bookIds.length > 0}
  <p class="series-hint">Match one of these books with Hardcover, under ⋮ and “Reading status”, to see which ones you don't have and what is coming.</p>
{/if}

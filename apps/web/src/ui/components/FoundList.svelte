<script lang="ts">
  /** What the search found, for the title bar and for `SearchPanel`. The field beside it keeps the focus and has the keys. */
  import type { Book } from '../../core/types';
  import type { Finder, Hit } from '../finder.svelte';
  import { bookStatusText, seriesCountText, seriesSummary } from '../libraryView';
  import { indexEntries, countedProgress, shownLibrary } from '../stores/app';
  import Icon from '../icons/Icon.svelte';
  import CoverArt from './CoverArt.svelte';

  let { finder, id, onChoose }: { finder: Finder; id: string; onChoose: (hit: Hit) => void } = $props();

  const GROUPS: Record<Hit['kind'], string> = { series: 'Series', author: 'Authors', book: 'Books', all: 'Books', mark: 'Bookmarks', inside: 'Inside your books' };
  const groupOf = (hit: Hit): string => (hit.kind === 'book' && !finder.query.trim() ? 'Recently played' : GROUPS[hit.kind]);
  const books = (n: number): string => `${n} ${n === 1 ? 'book' : 'books'}`;

  /** Whose it is, and of which series: the title alone can be no more than "Book 1". */
  const byWhom = (book: Book): string => [$indexEntries[book.id]?.meta?.author, $shownLibrary.series[book.seriesId ?? '']?.title].filter(Boolean).join(' · ');

  /** Reached by the arrows, it comes into sight. */
  let list = $state<HTMLElement | null>(null);
  $effect(() => {
    if (finder.active) list?.querySelector('.hit.active')?.scrollIntoView?.({ block: 'nearest' });
  });
</script>

{#snippet line(icon: 'series' | 'edit' | 'library' | 'bookmark' | 'search', name: string, more: string, small = '')}
  <span class="hit-icon"><Icon name={icon} size={20} /></span>
  <span class="hit-name">{name}{#if small}<small>{small}</small>{/if}</span>
  <span class="hit-more">{more}</span>
{/snippet}

<!-- The field keeps the focus while something here is pressed. -->
<div class="found-list" {id} role="listbox" aria-label="Found" tabindex="-1" bind:this={list} onmousedown={(e) => e.preventDefault()}>
  {#each finder.hits as hit, i (hit.key)}
    {#if i === 0 || groupOf(finder.hits[i - 1]!) !== groupOf(hit)}<p class="group" role="presentation">{groupOf(hit)}</p>{/if}
    <!-- svelte-ignore a11y_click_events_have_key_events -->
    <div class={['hit', hit === finder.active && 'active']} id={`${id}-${hit.key}`} role="option" tabindex="-1" aria-selected={hit === finder.active} onmousemove={() => finder.point(i)} onclick={() => onChoose(hit)}>
      {#if hit.kind === 'series'}
        {@render line('series', $shownLibrary.series[hit.id]?.title ?? '', seriesCountText(seriesSummary($shownLibrary, hit.id)))}
      {:else if hit.kind === 'author'}
        {@render line('edit', hit.name, books(hit.count))}
      {:else if hit.kind === 'all'}
        {@render line('library', `Show all ${books(hit.count)}`, '')}
      {:else if hit.kind === 'inside'}
        {@render line('search', `Search their text for “${finder.query.trim()}”`, '')}
      {:else if hit.kind === 'mark'}
        {@render line('bookmark', hit.name, hit.where, hit.book.title)}
      {:else}
        <span class="hit-icon"><CoverArt bookId={hit.book.id} title={hit.book.title} class="hit-cover" /></span>
        <span class="hit-name">{hit.book.title}{#if byWhom(hit.book)}<small>{byWhom(hit.book)}</small>{/if}</span>
        <span class="hit-more">{bookStatusText({ index: $indexEntries, progress: $countedProgress }, hit.book)}</span>
      {/if}
    </div>
  {:else}
    <p class="none">{finder.query.trim() ? 'Nothing found' : 'Type a title, an author, a narrator, a series or a bookmark'}</p>
  {/each}
</div>

<style>
  .group,
  .none {
    margin: 0;
    padding: 8px 8px 4px;
    color: var(--text-dim);
    font-size: 12px;
  }

  .none {
    padding: 14px 8px;
    font-size: 13px;
  }

  .hit {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 44px;
    padding: 4px 8px;
    border-radius: 8px;
    cursor: pointer;
  }

  .hit.active {
    background: var(--glass-strong);
  }

  .hit-icon {
    flex: none;
    display: grid;
    place-items: center;
    width: 36px;
    height: 36px;
  }

  .hit :global(.hit-cover) {
    width: calc(36px * min(1, var(--shape)));
    height: calc(36px * min(1, var(--shape)) / var(--shape));
    border-radius: 4px;
    overflow: hidden;
  }

  .hit-name {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .hit-name small {
    display: block;
    overflow: hidden;
    text-overflow: ellipsis;
    color: var(--text-dim);
    font-size: 12px;
  }

  .hit-more {
    flex: none;
    max-width: 45%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--text-dim);
    font-size: 12px;
  }
</style>

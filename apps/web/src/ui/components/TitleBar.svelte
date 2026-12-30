<script lang="ts">
  // Plan 2.3: the title bar of the Windows app, which the page draws itself: back and forward, the search (Ctrl+K,
  // or Ctrl+F), and the buttons of the window. It lies over everything. Mockup: platforms.html, Windows 1.
  import type { Desktop } from '../../platform/types';
  import { downloadedIds, indexEntries, shownLibrary, openAndShow, progressByBook, type Book } from '../stores/app';
  import { APP_NAME } from '../constants';
  import Icon from '../icons/Icon.svelte';
  import { bookStatusText, quickSearch, seriesCountText, seriesSummary } from '../libraryView';
  import { bookKeys } from '../bookKeys';
  import BardMark from './BardMark.svelte';
  import CoverArt from './CoverArt.svelte';

  let {
    desktop,
    canSearch,
    quiet,
  }: {
    desktop: Desktop;
    /** Setup has nothing to find. */
    canSearch: boolean;
    /** Over the player and an open book only the buttons are there, until the search is asked for. */
    quiet: boolean;
  } = $props();

  type Hit = { key: string; kind: 'series'; id: string } | { key: string; kind: 'book'; book: Book };

  let query = $state('');
  let open = $state(false);
  let at = $state(0);
  let maximized = $state(false);
  let field = $state<HTMLInputElement | null>(null);
  /** What had the focus before: it gets it back. */
  let before: HTMLElement | null = null;

  $effect(() => desktop.onMaximized((is) => (maximized = is)));
  $effect(() => {
    bookKeys.add(onKey);
    return () => void bookKeys.delete(onKey);
  });

  const found = $derived(
    open ? quickSearch({ library: $shownLibrary, index: $indexEntries, progress: $progressByBook, downloaded: $downloadedIds }, query) : { series: [], books: [] },
  );
  const hits = $derived<Hit[]>([
    ...found.series.map((id) => ({ key: `series:${id}`, kind: 'series' as const, id })),
    ...found.books.map((book) => ({ key: book.id, kind: 'book' as const, book })),
  ]);
  const active = $derived(hits[Math.min(at, hits.length - 1)]);
  const searches = $derived(canSearch && (!quiet || open));

  /** The bar moves the window, as Windows' own does; twice makes it fill the screen. Its buttons and the search don't. */
  function onDown(e: MouseEvent): void {
    if (e.button !== 0 || (e.target as Element).closest('button, input, .found')) return;
    e.preventDefault();
    field?.blur();
    desktop.actOnWindow(e.detail === 2 ? 'maximize' : 'drag');
  }

  function start(from: EventTarget | null): void {
    if (!open) before = from instanceof HTMLElement && from !== field ? from : null;
    open = true;
    at = 0;
  }

  function end(): void {
    open = false;
    query = '';
  }

  function choose(hit: Hit): void {
    before = null;
    field?.blur();
    if (hit.kind === 'series') location.hash = `#/series/${encodeURIComponent(hit.id)}`;
    else void openAndShow(hit.book);
  }

  function onFieldKey(e: KeyboardEvent): void {
    if (e.isComposing) return;
    if (e.key === 'Escape') {
      const back = before;
      field?.blur();
      back?.focus({ preventScroll: true });
    } else if (e.key === 'Enter') {
      if (active) choose(active);
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const by = e.key === 'ArrowDown' ? 1 : -1;
      if (hits.length) at = (Math.min(at, hits.length - 1) + by + hits.length) % hits.length;
    } else return;
    e.preventDefault();
    e.stopPropagation();
  }

  function onKey(e: KeyboardEvent): void {
    if (!(e.ctrlKey && !e.shiftKey && !e.altKey && !e.metaKey && (e.key.toLowerCase() === 'k' || e.key.toLowerCase() === 'f'))) return;
    e.preventDefault();
    // A question or a sheet waits for its answer first.
    if (!canSearch || document.querySelector('[aria-modal="true"]')) return;
    start(document.activeElement);
    // Over the player the field is only now drawn.
    queueMicrotask(() => {
      field?.focus();
      field?.select();
    });
  }
</script>

<svelte:window onkeydown={onKey} />

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="title-bar" onmousedown={onDown}>
  <span class="name"><BardMark />{APP_NAME}</span>
  <button class="step" aria-label="Back" onclick={() => history.back()}><Icon name="chevron-left" size={18} /></button>
  <button class="step" aria-label="Forward" onclick={() => history.forward()}><Icon name="chevron-right" size={18} /></button>

  <div class="middle">
    {#if searches}
      <div class="search" role="search">
        <Icon name="search" size={15} />
        <input
          bind:this={field}
          bind:value={query}
          type="text"
          role="combobox"
          aria-label="Search your library"
          aria-expanded={open}
          aria-controls="title-found"
          aria-autocomplete="list"
          aria-activedescendant={open && active ? `found-${active.key}` : undefined}
          placeholder="Search"
          autocomplete="off"
          spellcheck="false"
          onfocus={(e) => start(e.relatedTarget)}
          onblur={end}
          oninput={() => (at = 0)}
          onkeydown={onFieldKey}
        />
        {#if !open}<kbd>Ctrl K</kbd>{/if}
      </div>
      {#if open}
        <!-- The field keeps the focus while something here is pressed. -->
        <div class="found" id="title-found" role="listbox" aria-label="Found" tabindex="-1" onmousedown={(e) => e.preventDefault()}>
          {#each hits as hit, i (hit.key)}
            {#if i === 0 || hits[i - 1]!.kind !== hit.kind}
              <p class="group" role="presentation">{hit.kind === 'series' ? 'Series' : query.trim() ? 'Books' : 'Recently played'}</p>
            {/if}
            <!-- svelte-ignore a11y_click_events_have_key_events -->
            <div class={['hit', hit === active && 'active']} id={`found-${hit.key}`} role="option" tabindex="-1" aria-selected={hit === active} onmousemove={() => (at = i)} onclick={() => choose(hit)}>
              {#if hit.kind === 'series'}
                <span class="hit-icon"><Icon name="series" size={20} /></span>
                <span class="hit-name">{$shownLibrary.series[hit.id]?.title}</span>
                <span class="hit-more">{seriesCountText(seriesSummary($shownLibrary, hit.id))}</span>
              {:else}
                <CoverArt bookId={hit.book.id} title={hit.book.title} class="hit-cover" />
                <span class="hit-name">{hit.book.title}{#if $indexEntries[hit.book.id]?.meta?.author}<small>{$indexEntries[hit.book.id]!.meta!.author}</small>{/if}</span>
                <span class="hit-more">{bookStatusText({ index: $indexEntries, progress: $progressByBook }, hit.book)}</span>
              {/if}
            </div>
          {:else}
            <p class="none">{query.trim() ? 'Nothing found' : 'Type a title, an author, a narrator or a series'}</p>
          {/each}
        </div>
      {/if}
    {/if}
  </div>

  <div class="window">
    <button aria-label="Minimize" onclick={() => desktop.actOnWindow('minimize')}><svg viewBox="0 0 10 10" aria-hidden="true"><path d="M0 5.5 H10" /></svg></button>
    <button aria-label={maximized ? 'Restore' : 'Maximize'} onclick={() => desktop.actOnWindow('maximize')}>
      <svg viewBox="0 0 10 10" aria-hidden="true"><path d={maximized ? 'M0.5 2.5 H7.5 V9.5 H0.5 Z M2.5 2.5 V0.5 H9.5 V7.5 H7.5' : 'M0.5 0.5 H9.5 V9.5 H0.5 Z'} /></svg>
    </button>
    <button class="close" aria-label="Close" onclick={() => desktop.actOnWindow('close')}><svg viewBox="0 0 10 10" aria-hidden="true"><path d="M0 0 L10 10 M10 0 L0 10" /></svg></button>
  </div>
</div>

<style>
  :global(:root) {
    --title-bar: 40px;
  }

  .title-bar {
    --on: 255, 255, 255;
    position: fixed;
    inset: 0 0 auto;
    /* Over sheets and questions too: the window can always be moved and closed. */
    z-index: 300;
    display: flex;
    align-items: center;
    height: var(--title-bar);
    color: rgba(var(--on), 0.72);
    font-size: 13px;
    user-select: none;
    cursor: default;
  }

  /* Over a white page: a light reader, or the e-ink look. */
  :global(.title-on-light) .title-bar {
    --on: 0, 0, 0;
  }

  .name {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 0 12px 0 14px;
  }

  .name :global(svg) {
    width: 18px;
    height: 18px;
    color: #f0d68e;
  }

  /* The same lyre, right above it. */
  :global(.app-shell:has(> .title-bar) .sidebar .logo) {
    display: none;
  }

  :global(.title-on-light) .name :global(svg) {
    color: inherit;
  }

  button {
    display: grid;
    place-items: center;
    padding: 0;
    border: 0;
    border-radius: 0;
    background: none;
    color: inherit;
    box-shadow: none;
    min-height: 0;
    min-width: 0;
  }

  .step {
    width: 32px;
    height: 28px;
    border-radius: 6px;
  }

  button:hover {
    background: rgba(var(--on), 0.1);
    color: rgb(var(--on));
  }

  .middle {
    position: relative;
    flex: 1;
    display: flex;
    justify-content: center;
    min-width: 0;
    padding: 0 12px;
  }

  .search {
    display: flex;
    align-items: center;
    gap: 8px;
    width: min(420px, 100%);
    height: 28px;
    padding: 0 8px 0 10px;
    border: 1px solid rgba(var(--on), 0.12);
    border-radius: 7px;
    background: rgba(var(--on), 0.06);
  }

  .search:focus-within {
    border-color: var(--accent);
    background: var(--surface-solid);
    color: var(--text);
  }

  .search input {
    flex: 1;
    min-width: 0;
    height: 100%;
    min-height: 0;
    padding: 0;
    border: 0;
    outline: none;
    box-shadow: none;
    background: none;
    color: inherit;
    font: inherit;
  }

  .search input::placeholder {
    color: inherit;
  }

  kbd {
    font: 11px/1 inherit;
    opacity: 0.7;
    white-space: nowrap;
  }

  .found {
    position: absolute;
    top: 34px;
    width: min(460px, calc(100% - 24px));
    max-height: min(560px, calc(100dvh - 60px));
    overflow-y: auto;
    padding: 6px;
    border: 1px solid var(--glass-border);
    border-radius: 12px;
    background: var(--surface-solid);
    box-shadow: 0 16px 40px rgba(0, 0, 0, 0.5);
    color: var(--text);
  }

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
  }

  .hit.active {
    background: var(--glass-strong);
  }

  .hit :global(.hit-cover),
  .hit-icon {
    flex: none;
    display: grid;
    place-items: center;
    width: 36px;
    height: 36px;
  }

  .hit :global(.hit-cover) {
    width: calc(36px * var(--shape));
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
    color: var(--text-dim);
    font-size: 12px;
  }

  .window {
    display: flex;
    align-self: stretch;
  }

  .window button {
    width: 46px;
    height: 100%;
  }

  .window svg {
    width: 10px;
    height: 10px;
    fill: none;
    stroke: currentColor;
    stroke-width: 1;
  }

  .window .close:hover {
    background: #c42b1c;
    color: #fff;
  }

  @media (max-width: 620px) {
    .name {
      font-size: 0;
      gap: 0;
      padding-right: 6px;
    }
    kbd {
      display: none;
    }
  }
</style>

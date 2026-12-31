<script lang="ts">
  /**
   * The search from anywhere: by its button, or Ctrl+K (⌘K on a Mac). It fills a phone, and lies over the middle of a
   * wide window. The Windows app has its search in the title bar instead.
   */
  import { tick, untrack } from 'svelte';
  import { bookKeys } from '../bookKeys';
  import { Finder, type Hit } from '../finder.svelte';
  import { openLayer } from '../openLayers';
  import { searchOpen } from '../stores/layout';
  import Icon from '../icons/Icon.svelte';
  import FoundList from './FoundList.svelte';

  let { canSearch }: { /** Setup has nothing to find. */ canSearch: boolean } = $props();

  const finder = new Finder();
  let panel = $state<HTMLElement | null>(null);
  let field = $state<HTMLInputElement | null>(null);

  $effect(() => {
    bookKeys.add(onKey);
    return () => {
      bookKeys.delete(onKey);
      searchOpen.set(false);
    };
  });
  $effect(() => {
    if (!canSearch) searchOpen.set(false);
  });

  const close = (): void => searchOpen.set(false);
  $effect(() => {
    if (!$searchOpen) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const page = location.hash;
    untrack(() => finder.start());
    document.documentElement.classList.add('sheet-open');
    const closed = openLayer(close);
    window.addEventListener('hashchange', close);
    void tick().then(() => field?.focus());
    return () => {
      window.removeEventListener('hashchange', close);
      closed();
      document.documentElement.classList.remove('sheet-open');
      finder.end();
      if (opener?.isConnected && location.hash === page) opener.focus({ preventScroll: true });
    };
  });

  async function choose(hit: Hit): Promise<void> {
    const { query } = finder;
    close();
    await tick();
    finder.choose(hit, query);
  }

  function onKey(e: KeyboardEvent): void {
    if (e.key.toLowerCase() !== 'k' || e.ctrlKey === e.metaKey || e.shiftKey || e.altKey || !canSearch) return;
    e.preventDefault(); // or the browser's own search takes it
    // A question or a sheet waits for its answer first.
    if (!document.querySelector('[aria-modal="true"]')) searchOpen.set(true);
  }

  function onPanelKey(e: KeyboardEvent): void {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Escape') close();
    else if (e.key === 'Enter' && e.target === field) {
      if (finder.active) void choose(finder.active);
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') finder.step(e.key === 'ArrowDown' ? 1 : -1);
    else if (e.key === 'Tab') {
      // Two places take the focus: the field and Close.
      const items = [...(panel?.querySelectorAll<HTMLElement>('input, button') ?? [])];
      items[(items.indexOf(document.activeElement as HTMLElement) + 1) % items.length]?.focus();
    } else return;
    e.preventDefault();
    e.stopPropagation();
  }
</script>

<svelte:window onkeydown={onKey} />

{#if $searchOpen}
  <div class="search-over" onclick={close} aria-hidden="true"></div>
  <!-- svelte-ignore a11y_interactive_supports_focus -->
  <div class="search-panel" role="dialog" aria-modal="true" aria-label="Search" bind:this={panel} onkeydown={onPanelKey}>
    <div class="search-head" role="search">
      <Icon name="search" size={20} />
      <input
        bind:this={field}
        bind:value={finder.query}
        type="text"
        role="combobox"
        aria-label="Search your library"
        aria-expanded="true"
        aria-controls="found"
        aria-autocomplete="list"
        aria-activedescendant={finder.active ? `found-${finder.active.key}` : undefined}
        placeholder="Search books and bookmarks"
        autocomplete="off"
        autocapitalize="off"
        enterkeyhint="go"
        spellcheck="false"
        oninput={() => finder.typed()}
      />
      <button class="search-close" aria-label="Close" onclick={close}><Icon name="close" size={18} /></button>
    </div>
    <div class="search-found"><FoundList {finder} id="found" onChoose={(hit) => void choose(hit)} /></div>
  </div>
{/if}

<style>
  .search-over {
    position: fixed;
    inset: 0;
    z-index: 46;
    background: rgba(0, 0, 0, 0.55);
  }

  .search-panel {
    position: fixed;
    inset: 0;
    z-index: 47;
    display: flex;
    flex-direction: column;
    padding: env(safe-area-inset-top, 0px) env(safe-area-inset-right, 0px) env(safe-area-inset-bottom, 0px) env(safe-area-inset-left, 0px);
    background: var(--surface-solid);
    color: var(--text);
  }

  .search-head {
    display: flex;
    flex: none;
    align-items: center;
    gap: 10px;
    padding: 6px 6px 6px 16px;
    border-bottom: 1px solid var(--glass-border);
    color: var(--text-dim);
  }

  .search-head input {
    flex: 1;
    min-width: 0;
    min-height: 48px;
    padding: 0;
    border: 0;
    outline: none;
    box-shadow: none;
    background: none;
    color: var(--text);
    font-size: 17px; /* under 16 an iPhone zooms in */
  }

  .search-close {
    display: grid;
    flex: none;
    place-items: center;
    width: 44px;
    height: 44px;
    padding: 0;
    border: none;
    background: none;
    color: var(--text-dim);
  }

  .search-found {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    overscroll-behavior: contain;
    padding: 6px 8px 12px;
  }

  @media (min-width: 900px) {
    .search-panel {
      inset: 12vh auto auto 50%;
      width: 600px;
      max-height: 70vh;
      transform: translateX(-50%);
      padding: 0;
      overflow: hidden;
      border: 1px solid var(--glass-border);
      border-radius: 18px;
      box-shadow: 0 24px 60px rgba(0, 0, 0, 0.5);
    }
  }
</style>

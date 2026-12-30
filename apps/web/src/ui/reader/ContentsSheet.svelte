<script lang="ts">
  /** Plan 4.2 Task 6: the book's contents, with the page of each entry, and its pictures. */
  import { tick, type Snippet } from 'svelte';
  import type { TocItem } from '../../app/reading';
  import SheetOrPanel from './SheetOrPanel.svelte';

  let {
    open,
    docked = false,
    items,
    current,
    pageOfItem,
    part,
    onPart,
    pictures,
    onPick,
    onClose,
  }: {
    open: boolean;
    /** In the side panel. */
    docked?: boolean;
    items: TocItem[];
    /** Where the reader is, as a number of `items`; -1 before the first. */
    current: number;
    pageOfItem: (item: TocItem) => number;
    part: 'chapters' | 'pictures';
    onPart: (part: 'chapters' | 'pictures') => void;
    pictures: Snippet;
    onPick: (item: TocItem) => void;
    onClose: () => void;
  } = $props();

  function inView(node: HTMLElement): void {
    if (node.getAttribute('aria-current')) requestAnimationFrame(() => node.scrollIntoView?.({ block: 'center' }));
  }
  const PARTS = [['chapters', 'Chapters'], ['pictures', 'Pictures']] as const;
  let tabs = $state<HTMLElement>();
  /** The other list begins at its top; the chapters may have been scrolled far down. */
  async function turnTo(to: 'chapters' | 'pictures'): Promise<void> {
    onPart(to);
    await tick();
    if (to === 'pictures') tabs?.closest('.sheet, .reader-side-body')?.scrollTo?.(0, 0);
  }
  async function onTabKey(e: KeyboardEvent): Promise<void> {
    if ((e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') || e.altKey || e.ctrlKey || e.metaKey) return;
    e.preventDefault(); // beside the page an arrow would turn it
    await turnTo(part === 'chapters' ? 'pictures' : 'chapters');
    tabs?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus();
  }
  /** In the panel it stays open, and goes along as one reads. */
  let rows = $state<HTMLElement>();
  $effect(() => {
    if (docked && current >= 0) rows?.children[current]?.scrollIntoView?.({ block: 'nearest' });
  });
</script>

<SheetOrPanel {docked} {open} title="Contents" {onClose}>
  <div class="sheet-tabs reader-contents-tabs" bind:this={tabs} role="tablist" tabindex="-1" aria-label="Contents" onkeydown={onTabKey}>
    {#each PARTS as [id, name] (id)}
      <button role="tab" id={`contents-tab-${id}`} aria-selected={part === id} aria-controls="contents-part" tabindex={part === id ? 0 : -1} onclick={() => void turnTo(id)}>{name}</button>
    {/each}
  </div>
  <div role="tabpanel" id="contents-part" aria-labelledby={`contents-tab-${part}`}>
    {#if part === 'pictures'}
      {@render pictures()}
    {:else}
      <ul class="reader-rows" bind:this={rows}>
        {#each items as item, i (i)}
          <li>
            <button
              class={['reader-row', i === current ? 'current' : '']}
              style:padding-left={`${Math.min(item.level, 5) * 16}px`}
              aria-current={i === current ? 'location' : undefined}
              onclick={() => onPick(item)}
              {@attach inView}
            >
              <span class="reader-row-name">{item.title}</span>
              <span class="reader-row-page">{pageOfItem(item)}</span>
            </button>
          </li>
        {/each}
      </ul>
    {/if}
  </div>
</SheetOrPanel>

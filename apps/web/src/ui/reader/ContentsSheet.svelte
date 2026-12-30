<script lang="ts">
  /** Plan 4.2 Task 6: the book's contents, with the page of each entry. */
  import type { TocItem } from '../../app/reading';
  import SheetOrPanel from './SheetOrPanel.svelte';

  let {
    open,
    docked = false,
    items,
    current,
    pageOfItem,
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
    onPick: (item: TocItem) => void;
    onClose: () => void;
  } = $props();

  function inView(node: HTMLElement): void {
    if (node.getAttribute('aria-current')) requestAnimationFrame(() => node.scrollIntoView?.({ block: 'center' }));
  }
  /** In the panel it stays open, and goes along as one reads. */
  let rows = $state<HTMLElement>();
  $effect(() => {
    if (docked && current >= 0) rows?.children[current]?.scrollIntoView?.({ block: 'nearest' });
  });
</script>

<SheetOrPanel {docked} {open} title="Contents" {onClose}>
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
</SheetOrPanel>

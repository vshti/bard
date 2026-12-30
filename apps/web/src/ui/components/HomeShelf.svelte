<script lang="ts">
  /** Plan 7: a shelf of Home, one row that scrolls sideways. With a mouse, or where nothing glides (e-ink), two arrows do it. */
  import type { Shelf } from '../homeShelves';
  import { reducedMotion } from '../playerLayer';
  import { eInk } from '../stores/eInk';
  import Icon from '../icons/Icon.svelte';
  import CoverGrid from './CoverGrid.svelte';

  let { shelf }: { shelf: Shelf } = $props();

  let row = $state<HTMLElement | null>(null);
  let before = $state(false);
  let after = $state(false);

  function look(): void {
    if (!row) return;
    before = row.scrollLeft > 1;
    after = row.scrollLeft + row.clientWidth < row.scrollWidth - 1;
  }

  /** The shelf is made anew with every place that is saved, mostly with the same books. */
  const ids = $derived(shelf.books.map((b) => b.book.id).join());
  $effect(() => {
    if (!row) return;
    void ids;
    look();
    if (typeof ResizeObserver === 'undefined') return;
    // Covers change the width of what is in the row.
    const observer = new ResizeObserver(look);
    for (const el of [row, ...row.children]) observer.observe(el);
    return () => observer.disconnect();
  });

  /** On by what is seen whole; the first that wasn't comes to the start. */
  function turn(way: 1 | -1): void {
    if (!row) return;
    const tiles = [...row.children] as HTMLElement[];
    const start = tiles[0]?.offsetLeft ?? 0;
    const { scrollLeft } = row;
    const clientWidth = row.clientWidth - start; // the first tile stands that far in
    const lefts = tiles.map((t) => t.offsetLeft - start);
    const to =
      way === 1
        ? lefts.find((left, i) => left > scrollLeft + 1 && left + tiles[i]!.offsetWidth > scrollLeft + clientWidth + 1)
        : lefts.find((left) => left >= scrollLeft - clientWidth);
    row.scrollTo({ left: to ?? (way === 1 ? row.scrollWidth : 0), behavior: $eInk || reducedMotion() ? 'instant' : 'smooth' });
  }

  const notes = $derived(Object.fromEntries(shelf.books.map((b) => [b.book.id, b.note])));
</script>

<section class="shelf" aria-labelledby={`shelf-${shelf.id}`}>
  <header class="shelf-head">
    <h2 class="section-head" id={`shelf-${shelf.id}`}>{shelf.title}</h2>
    {#if shelf.all}<a class="shelf-all" href={shelf.all} aria-label={`See all: ${shelf.title}`}>See all</a>{/if}
    {#if before || after}
      <span class={['shelf-turn', $eInk && 'always']}>
        <button aria-label={`Back: ${shelf.title}`} aria-disabled={!before} onclick={() => turn(-1)}><Icon name="chevron-left" size={18} /></button>
        <button aria-label={`More: ${shelf.title}`} aria-disabled={!after} onclick={() => turn(1)}><Icon name="chevron-right" size={18} /></button>
      </span>
    {/if}
  </header>
  <CoverGrid books={shelf.books.map((b) => b.book)} {notes} bind:row onScroll={look} />
</section>

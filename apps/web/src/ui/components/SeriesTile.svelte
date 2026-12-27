<script lang="ts">
  import { coverUrls } from '../stores/app';
  import CoverArt from './CoverArt.svelte';

  // One tile for a whole series (mockup §2): stacked-cover hint, title, book count.
  let {
    id,
    title,
    countText,
    coverBookId = undefined,
    /** Task 16: long-press / right-click opens the series book menu. */
    onMenu = undefined,
  }: {
    id: string;
    title: string;
    /** Plan 1.2 Task 10: "N books", plus " · M series" for a series of series. */
    countText: string;
    /** The book whose cover the series shows. */
    coverBookId?: string;
    onMenu?: (id: string, el?: HTMLElement) => void;
  } = $props();

  let tileEl = $state<HTMLElement | null>(null);

  let suppressClick = false;
  let pressTimer: ReturnType<typeof setTimeout> | null = null;

  function open(): void {
    if (suppressClick) {
      suppressClick = false;
      return;
    }
    location.hash = `#/series/${id}`;
  }

  function pressStart(): void {
    suppressClick = false;
    pressTimer = setTimeout(() => {
      suppressClick = true;
      onMenu?.(id);
    }, 600);
  }

  function pressEnd(): void {
    if (pressTimer !== null) {
      clearTimeout(pressTimer);
      pressTimer = null;
    }
  }

  function menu(): void {
    suppressClick = true;
    onMenu?.(id, tileEl ?? undefined);
  }
</script>

<button
  class="tile series-tile"
  bind:this={tileEl}
  onclick={open}
  oncontextmenu={(e) => {
    e.preventDefault();
    menu();
  }}
  onmousedown={pressStart}
  onmouseup={pressEnd}
  onmouseleave={pressEnd}
  ontouchstart={pressStart}
  ontouchend={pressEnd}
  ontouchmove={pressEnd}
  aria-label={`Open series ${title}`}
>
  <span class="cover stack" aria-hidden="true">
    <span class="stack-back"></span>
    <span class="stack-mid"></span>
    {#if coverBookId && $coverUrls[coverBookId]}
      <CoverArt bookId={coverBookId} {title} class="stack-front" />
    {:else}
      <span class="stack-front"></span>
    {/if}
  </span>
  <span class="tile-title">{title}</span>
  <span class="tile-sub">{countText}</span>
</button>
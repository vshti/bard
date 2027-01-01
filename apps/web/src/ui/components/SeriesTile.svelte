<script lang="ts">
  import { coverLooks, coverUrls, indexEntries, library, countedProgress, shownLibrary } from '../stores/app';
  import { isEbook } from '../../core/types';
  import { ownShape } from '../coverLook';
  import { seriesProgress, seriesProgressText } from '../libraryView';
  import Icon from '../icons/Icon.svelte';
  import CoverArt from './CoverArt.svelte';

  // One tile for a whole series (mockup §2): stacked-cover hint, title, book count.
  let {
    id,
    title,
    countText,
    coverBookId = undefined,
    rows = false,
    chosen = null,
    /** A right click or the ⋮. */
    onMenu = undefined,
    onHold = undefined,
    onChoose = undefined,
  }: {
    id: string;
    title: string;
    /** Plan 1.2 Task 10: "N books", plus " · M series" for a series of series. */
    countText: string;
    /** The book whose cover the series shows. */
    coverBookId?: string;
    /** One line of a list, which says how far the listener is. */
    rows?: boolean;
    /** Whether all its books are among the chosen ones; null while none are being chosen. */
    chosen?: boolean | null;
    onMenu?: (id: string, el?: HTMLElement) => void;
    /** A long press. */
    onHold?: (id: string) => void;
    /** A tap while books are being chosen. */
    onChoose?: (id: string) => void;
  } = $props();

  const coverBook = $derived(coverBookId ? $library.books[coverBookId] : undefined);
  const ebook = $derived(!!coverBook && isEbook(coverBook));
  /** The stack has the shape of the cover on it. */
  const shape = $derived(ownShape(coverBookId ? $coverLooks[coverBookId] : null, ebook));

  const progress = $derived(rows ? seriesProgress({ library: $shownLibrary, index: $indexEntries, progress: $countedProgress }, id) : null);

  let tileEl = $state<HTMLElement | null>(null);

  let suppressClick = false;
  let pressTimer: ReturnType<typeof setTimeout> | null = null;

  function open(): void {
    if (suppressClick) {
      suppressClick = false;
      return;
    }
    if (chosen !== null) onChoose?.(id);
    else location.hash = `#/series/${id}`;
  }

  function pressStart(): void {
    suppressClick = false;
    pressTimer = setTimeout(() => {
      suppressClick = true;
      onHold?.(id);
    }, 600);
  }

  function pressEnd(): void {
    if (pressTimer !== null) {
      clearTimeout(pressTimer);
      pressTimer = null;
    }
  }

  function menu(e: MouseEvent): void {
    pressEnd();
    if ('pointerType' in e && e.pointerType === 'touch') {
      suppressClick = true;
      onHold?.(id);
    } else onMenu?.(id, tileEl ?? undefined);
  }
</script>

{#snippet more()}
  <button class="tile-more" aria-label={`Actions for ${title}`} aria-haspopup="dialog" onclick={(e) => onMenu?.(id, e.currentTarget)}><Icon name="more" size={18} /></button>
{/snippet}

{#snippet stack()}
  <span class="cover stack own" aria-hidden="true">
    <span class="stack-back"></span>
    <span class="stack-mid"></span>
    {#if coverBookId && $coverUrls[coverBookId]}
      <CoverArt bookId={coverBookId} {title} {ebook} class="stack-front" />
    {:else}
      <span class="stack-front"></span>
    {/if}
    {#if chosen !== null}<span class="tile-check">{#if chosen}<Icon name="check" size={16} />{/if}</span>{/if}
  </span>
{/snippet}

<div class={[rows ? 'series-line' : 'tile-cell', chosen !== null && 'choosing', chosen && 'chosen']} style:--shape={shape.toFixed(4)}>
<button
  class={rows ? 'series-line-open' : 'tile series-tile'}
  bind:this={tileEl}
  onclick={open}
  oncontextmenu={(e) => {
    e.preventDefault();
    menu(e);
  }}
  onmousedown={pressStart}
  onmouseup={pressEnd}
  onmouseleave={pressEnd}
  ontouchstart={pressStart}
  ontouchend={pressEnd}
  ontouchmove={pressEnd}
  aria-pressed={chosen ?? undefined}
  aria-label={chosen === null ? `Open series ${title}` : `Series ${title}`}
>
  {#if progress}
    <span class="series-line-cover">{@render stack()}</span>
    <span class="series-line-text">
      <span class="tile-title">{title}</span>
      <span class="tile-sub">{seriesProgressText(progress)}</span>
      {#if progress.begun && progress.current}<span class="hero-line" aria-hidden="true"><span style:width={`${(progress.part * 100).toFixed(1)}%`}></span></span>{/if}
    </span>
  {:else}
    {@render stack()}
    <span class="tile-title">{title}</span>
    <span class="tile-sub">{countText}</span>
  {/if}
</button>
  <!-- Plan 10: what a right click opens, in sight. -->
  {#if rows}{@render more()}{:else}<span class="tile-end">{@render more()}</span>{/if}
</div>
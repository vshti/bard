<script lang="ts">
  /** A book is over: how long it took, the reader's stars, and the next one: of its series, else of the "Up next" list. */
  import { onMount } from 'svelte';
  import { isEbook, type Book } from '../../core/types';
  import { unitsOf } from '../../core/stats/sums';
  import { bookBackdrop } from '../bookBackdrop.svelte';
  import { bookStats, durationText, times } from '../bookStats';
  import { nextInSeries } from '../homeShelves';
  import { bookTotalMs } from '../libraryView';
  import { openLayer } from '../openLayers';
  import { getAppContext, indexEntries, library, openAndShow, progressByBook, shownLibrary, upNextBooks } from '../stores/app';
  import { statistics } from '../stores/statistics';
  import { hasStory, storyOf } from '../stores/storySoFar';
  import Icon from '../icons/Icon.svelte';
  import CoverArt from './CoverArt.svelte';
  import EndingStars from './hardcover/EndingStars.svelte';

  let { book, onClose }: { book: Book; onClose: () => void } = $props();

  const hardcover = getAppContext()?.hardcover;
  const entry = $derived($indexEntries[book.id]);
  const author = $derived(entry?.meta.author ?? '');
  const ebook = $derived(isEbook(book));
  const back = bookBackdrop(() => book.id, { wideWhen: '(min-aspect-ratio: 1/1)' });

  /** Less than this was counted: the rest was before Bard counted, or elsewhere. */
  const MOST = 0.8;
  const took = $derived.by(() => {
    const s = $statistics && bookStats($statistics, book, entry, $progressByBook[book.id]);
    if (!s || s.secs < 60) return '';
    const isAll = s.length > 0 && unitsOf(s.list, 'L') + unitsOf(s.list, 'R') >= s.length * MOST;
    return `${durationText(s.secs)}${isAll ? '' : ' counted'}, ${s.days > 1 ? `over ${times(s.days, 'day')}` : 'in one day'}`;
  });

  const sequel = $derived(nextInSeries({ library: $shownLibrary, progress: $progressByBook, index: $indexEntries }, book.id, $library));
  const next = $derived(sequel ?? $upNextBooks.find((b) => b.id !== book.id));
  const series = $derived(sequel?.seriesId ? $shownLibrary.series[sequel.seriesId]?.title : undefined);
  const nextLine = $derived.by(() => {
    if (!next) return '';
    const ms = isEbook(next) ? 0 : bookTotalMs({ index: $indexEntries }, next.id);
    return [sequel ? `Book ${sequel.seriesIndex}` : $indexEntries[next.id]?.meta.author, ms > 0 ? durationText(ms / 1000) : ''].filter(Boolean).join(' · ');
  });

  let panel = $state<HTMLElement | null>(null);
  onMount(() => {
    const opener = document.activeElement;
    panel?.focus({ preventScroll: true });
    const closed = openLayer(onClose);
    document.documentElement.classList.add('sheet-open');
    return () => {
      closed();
      document.documentElement.classList.remove('sheet-open');
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    };
  });

  /** Before the player and the reader hear of a key. */
  function onKey(e: KeyboardEvent): void {
    e.stopPropagation();
    if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
    }
    if (e.key !== 'Tab' || !panel) return;
    const all = [...panel.querySelectorAll<HTMLElement>('button, a[href], input')];
    const [first, last] = [all[0], all.at(-1)];
    const here = document.activeElement;
    if (e.shiftKey ? here === first || here === panel : here === last) {
      e.preventDefault();
      (e.shiftKey ? last : first)?.focus();
    }
  }

  /** Nothing follows by itself: Bard helps to pick. */
  function choose(): void {
    onClose();
    location.hash = '#/what-next';
  }

  const story = $derived(hasStory(sequel?.id ?? ''));
  /** From there the next book can be begun too. */
  function tell(): void {
    const { id } = sequel!;
    onClose();
    storyOf.set(id);
  }

  function goOn(): void {
    const book = next!;
    onClose();
    void openAndShow(book);
  }
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div class="ending" role="dialog" aria-modal="true" aria-label={`You finished ${book.title}`} tabindex="-1" bind:this={panel} onkeydown={onKey} style:--shade={back.picture?.shade}>
  {#if back.picture}
    <span class="ending-back ending-picture" aria-hidden="true" style:background-image={`url("${back.picture.url}")`}></span>
  {:else if back.glow}
    <span class="ending-back" aria-hidden="true" style:--glow-1={back.glow[0]} style:--glow-2={back.glow[1] ?? back.glow[0]} style:--glow-3={back.glow[2] ?? back.glow[0]}></span>
  {/if}
  <button class="ending-close" aria-label="Close" onclick={onClose}><Icon name="close" size={22} /></button>
  <div class="ending-main">
    <CoverArt bookId={book.id} title={book.title} {ebook} class="ending-cover" />
    <p class="ending-label">The end</p>
    <h1>{book.title}</h1>
    {#if author}<p class="ending-author">{author}</p>{/if}
    {#if took}<p class="ending-took">{took}</p>{/if}
    {#if hardcover}<EndingStars {hardcover} bookId={book.id} />{/if}
    {#if next}
      <section class="ending-next" aria-label={sequel ? 'Next in the series' : 'Up next'}>
        <CoverArt bookId={next.id} title={next.title} ebook={isEbook(next)} class="ending-next-cover" />
        <span class="ending-next-text">
          <small>{sequel ? `Next in ${series ?? 'the series'}` : 'Up next'}</small>
          <strong>{next.title}</strong>
          <small>{nextLine}</small>
        </span>
        <button class="primary" onclick={goOn}><Icon name={isEbook(next) ? 'book' : 'play'} size={16} /> {isEbook(next) ? 'Read' : 'Play'}</button>
      </section>
      {#if $story}<button class="ending-story" onclick={tell}>The story so far</button>{/if}
      <button class="ending-done" onclick={onClose}>Not now</button>
    {:else}
      <button class="primary ending-done" onclick={choose}>What next?</button>
      <button class="ending-done" onclick={onClose}>Done</button>
    {/if}
  </div>
</div>

<style>
  /* The room of the page's scrollbar would stay empty beside it. */
  :global(html:has(.ending)) {
    scrollbar-gutter: auto;
  }

  .ending {
    /* As the player: it stays dark whatever the page is. */
    --text: #f2f0fa;
    --text-dim: rgba(242, 240, 250, 0.72);
    position: fixed;
    inset: 0;
    z-index: 58;
    display: flex;
    overflow-y: auto;
    overscroll-behavior: contain;
    padding: calc(var(--title-bar, 0px) + env(safe-area-inset-top, 0px) + 56px) calc(env(safe-area-inset-right, 0px) + 22px) calc(env(safe-area-inset-bottom, 0px) + 28px) calc(env(safe-area-inset-left, 0px) + 22px);
    background: #0b0b0d;
    color: var(--text);
    outline: none;
    animation: ending-in 0.5s ease-out;
  }

  .ending-back {
    position: fixed;
    inset: 0;
    pointer-events: none;
    background:
      radial-gradient(70% 60% at 100% 0%, var(--glow-2), transparent),
      radial-gradient(60% 50% at 0% 45%, var(--glow-3), transparent),
      var(--glow-1);
  }

  .ending-back::after {
    content: '';
    position: absolute;
    inset: 0;
    background: linear-gradient(rgb(10 10 12 / 0.25), rgb(10 10 12 / 0.45) 34%, rgb(10 10 12 / 0.86) 58%, rgb(10 10 12 / 0.96));
  }

  .ending-picture {
    background: center / cover no-repeat;
  }

  .ending-picture::after {
    background: linear-gradient(rgb(10 10 12 / calc(var(--shade) * 0.6)), rgb(10 10 12 / calc(var(--shade) * 0.5)) 26%, rgb(10 10 12 / 0.82) 50%, rgb(10 10 12 / 0.94));
  }

  .ending-close {
    position: fixed;
    z-index: 1;
    top: calc(var(--title-bar, 0px) + env(safe-area-inset-top, 0px) + 10px);
    right: calc(env(safe-area-inset-right, 0px) + 12px);
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    padding: 0;
    border-radius: 50%;
    background: rgb(10 10 12 / 0.4);
  }

  .ending-main {
    position: relative;
    display: flex;
    flex-direction: column;
    align-items: center;
    width: min(100%, 460px);
    margin: auto;
    text-align: center;
  }

  .ending :global(.ending-cover) {
    height: clamp(120px, 30vh, 380px);
    width: auto;
    aspect-ratio: var(--shape);
    max-width: 80%;
    margin-bottom: 26px;
    border-radius: 10px;
    box-shadow: 0 18px 50px rgb(0 0 0 / 0.5);
  }

  p {
    margin: 0;
  }

  .ending-label {
    color: var(--accent);
    font-size: 14px;
    font-weight: 600;
  }

  h1 {
    margin: 4px 0 6px;
    font-family: var(--serif);
    font-size: clamp(30px, 4.4vh, 46px);
    font-weight: 500;
    line-height: 1.12;
    text-wrap: balance;
  }

  .ending-author {
    color: var(--text-dim);
  }

  .ending-took {
    margin-top: 16px;
    font-size: 18px;
  }

  .ending-next {
    display: flex;
    align-items: center;
    gap: 14px;
    width: 100%;
    margin-top: 28px;
    padding: 12px;
    border-radius: 16px;
    background: rgb(255 255 255 / 0.08);
    text-align: left;
  }

  .ending :global(.ending-next-cover) {
    flex: none;
    height: 72px;
    width: auto;
    aspect-ratio: var(--shape);
    border-radius: 6px;
  }

  .ending-next-text {
    display: flex;
    flex: 1;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }

  .ending-next-text strong {
    font-family: var(--serif);
    font-size: 18px;
    font-weight: 500;
    line-height: 1.2;
    overflow-wrap: anywhere;
  }

  .ending-next-text small {
    color: var(--text-dim);
    font-size: 13px;
  }

  .ending-next button {
    display: inline-flex;
    flex: none;
    align-items: center;
    gap: 8px;
  }

  .ending-story {
    min-height: 44px;
    margin-top: 14px;
    padding: 8px 20px;
  }

  .ending-done {
    min-height: 44px;
    margin-top: 18px;
    padding: 8px 24px;
  }

  .ending-done:not(.primary) {
    background: none;
    color: var(--text-dim);
  }

  @media (max-height: 700px) {
    .ending {
      padding-top: calc(var(--title-bar, 0px) + env(safe-area-inset-top, 0px) + 20px);
      padding-bottom: calc(env(safe-area-inset-bottom, 0px) + 12px);
    }

    .ending :global(.ending-cover) {
      height: clamp(84px, 22vh, 150px);
      margin-bottom: 14px;
    }

    .ending-took,
    .ending-next {
      margin-top: 14px;
    }

    .ending-done {
      margin-top: 8px;
    }
  }

  /* A phone on its side: the cover beside the words. */
  @media (max-height: 500px) and (min-width: 640px) {
    .ending-main {
      display: grid;
      grid-template-columns: auto minmax(0, 1fr);
      column-gap: 32px;
      width: min(100%, 700px);
      padding-right: 40px;
    }

    .ending :global(.ending-cover) {
      grid-row: 1 / span 8;
      height: min(52vh, 220px);
      max-width: none;
      margin: 0;
      align-self: center;
    }

    .ending-main > :global(*) {
      grid-column: 2;
      justify-self: center;
    }

    .ending-main > :global(.ending-cover) {
      grid-column: 1;
    }
  }

  /* A big screen is looked at from further away. */
  @media (min-width: 2000px) and (min-height: 1200px) {
    .ending-main {
      zoom: 1.3;
    }
  }

  @keyframes ending-in {
    from {
      opacity: 0;
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .ending {
      animation: none;
    }
  }

  :global(html.e-ink) .ending {
    --text: inherit;
    --text-dim: inherit;
    background: var(--bg);
    color: inherit;
    animation: none;
  }

  :global(html.e-ink) .ending-back {
    display: none;
  }

  :global(html.e-ink) .ending :is(.ending-close, .ending-next, .ending-done:not(.primary)) {
    border: 1px solid currentColor;
    background: none;
  }

  :global(html.e-ink) .ending-label {
    color: inherit;
  }

  :global(html.e-ink) .ending :global(.ending-cover) {
    box-shadow: none;
  }
</style>
